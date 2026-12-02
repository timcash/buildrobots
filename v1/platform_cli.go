package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	defaultSiteOrigin = "https://buildrobots.us"
	defaultTestOrigin = "https://test.buildrobots.us"
)

func repoRootDir() (string, error) {
	v1Root, err := projectRoot()
	if err != nil {
		return "", err
	}
	return filepath.Dir(v1Root), nil
}

func resolveSiteOrigin(explicit string) string {
	if s := strings.TrimSpace(explicit); s != "" {
		return strings.TrimRight(s, "/")
	}
	if s := strings.TrimSpace(os.Getenv("BUILDROBOTS_ORIGIN")); s != "" {
		return strings.TrimRight(s, "/")
	}
	if repoRoot, err := repoRootDir(); err == nil {
		cmd := exec.Command("git", "-C", repoRoot, "config", "--get", "buildrobots.origin")
		if out, err := cmd.Output(); err == nil {
			if s := strings.TrimSpace(string(out)); s != "" {
				return strings.TrimRight(s, "/")
			}
		}
	}
	return defaultSiteOrigin
}

func resolveTestOrigin(siteOrigin string) string {
	if s := strings.TrimSpace(os.Getenv("BUILDROBOTS_TEST_ORIGIN")); s != "" {
		return strings.TrimRight(s, "/")
	}
	if strings.Contains(siteOrigin, "127.0.0.1") || strings.Contains(siteOrigin, "localhost") {
		return siteOrigin
	}
	return defaultTestOrigin
}

func cliTokenCandidatePaths() []string {
	var paths []string
	if repoRoot, err := repoRootDir(); err == nil {
		paths = append(paths, filepath.Join(repoRoot, ".buildrobots", "token"))
	}
	if home, err := os.UserHomeDir(); err == nil && strings.TrimSpace(home) != "" {
		paths = append(paths, filepath.Join(home, ".config-buildrobots", "token"))
	}
	return paths
}

func loadCliToken() (string, error) {
	for _, k := range []string{"BUILDROBOTS_CLI_TOKEN", "BUILDROBOTS_TOKEN", "BUILDROBOTS_LIVE_TOKEN"} {
		if tok := strings.TrimSpace(os.Getenv(k)); tok != "" {
			return tok, nil
		}
	}
	for _, p := range cliTokenCandidatePaths() {
		if raw, err := os.ReadFile(p); err == nil {
			if tok := strings.TrimSpace(string(raw)); tok != "" {
				return tok, nil
			}
		}
	}
	return "", errors.New("not signed in; run `./buildrobots.sh auth login <email>` first")
}

func saveCliToken(token string) ([]string, error) {
	var saved []string
	for _, p := range cliTokenCandidatePaths() {
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			continue
		}
		if err := os.WriteFile(p, []byte(strings.TrimSpace(token)+"\n"), 0o600); err != nil {
			continue
		}
		saved = append(saved, p)
	}
	if len(saved) == 0 {
		return nil, errors.New("failed to save CLI token")
	}
	return saved, nil
}

func deleteLocalCliTokens() {
	for _, p := range cliTokenCandidatePaths() {
		_ = os.Remove(p)
	}
}

func generatePKCEVerifierAndHash() (verifier, challengeHash string, err error) {
	var b [32]byte
	if _, err = rand.Read(b[:]); err != nil {
		return "", "", err
	}
	verifier = hex.EncodeToString(b[:])
	sum := sha256.Sum256([]byte(verifier))
	challengeHash = hex.EncodeToString(sum[:])
	return verifier, challengeHash, nil
}

func doJSONRequest(client *http.Client, method, targetURL, bearer string, body any) (int, []byte, error) {
	if client == nil {
		client = &http.Client{Timeout: 45 * time.Second}
	}
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, targetURL, reader)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	return resp.StatusCode, data, err
}

// --- auth login | whoami | logout ---

func runAuthCmd(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 || isHelp(args[0]) {
		fmt.Fprint(stdout, `usage: buildrobots auth <subcommand> [flags]

Subcommands:
  login <email> [--account buildrobots] [--origin https://buildrobots.us]
  whoami        [--origin https://buildrobots.us]
  logout        [--origin https://buildrobots.us]
`)
		return nil
	}
	switch args[0] {
	case "login":
		return runAuthLogin(args[1:], stdout, stderr)
	case "whoami":
		return runAuthWhoami(args[1:], stdout, stderr)
	case "logout":
		return runAuthLogout(args[1:], stdout, stderr)
	default:
		return fmt.Errorf("unknown auth subcommand %q (expected login, whoami, logout)", args[0])
	}
}

func runAuthLogin(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("auth login", flag.ContinueOnError)
	fs.SetOutput(stderr)
	account := fs.String("account", "buildrobots", "Account slug to sign in under")
	originFlag := fs.String("origin", "", "Site origin (default https://buildrobots.us)")
	var emailPos string
	var flagArgs []string
	for i := 0; i < len(args); i++ {
		if strings.HasPrefix(args[i], "-") {
			flagArgs = append(flagArgs, args[i])
			if i+1 < len(args) && !strings.Contains(args[i], "=") && !strings.HasPrefix(args[i+1], "-") {
				i++
				flagArgs = append(flagArgs, args[i])
			}
		} else if emailPos == "" {
			emailPos = args[i]
		}
	}
	if err := fs.Parse(flagArgs); err != nil {
		return err
	}
	email := strings.TrimSpace(emailPos)
	if email == "" {
		email = strings.TrimSpace(os.Getenv("BUILDROBOTS_EMAIL"))
	}
	if email == "" {
		return errors.New("usage: buildrobots auth login <email> [--account buildrobots]")
	}
	origin := resolveSiteOrigin(*originFlag)
	verifier, challengeHash, err := generatePKCEVerifierAndHash()
	if err != nil {
		return err
	}
	hostname, _ := os.Hostname()
	client := &http.Client{Timeout: 30 * time.Second}
	status, raw, err := doJSONRequest(client, http.MethodPost, origin+"/api/auth/cli/start", "", map[string]any{
		"email":         email,
		"account":       *account,
		"challengeHash": challengeHash,
		"hostname":      hostname,
		"osName":        runtime.GOOS,
	})
	if err != nil {
		return err
	}
	var startResp struct {
		OK         bool   `json:"ok"`
		RequestID  string `json:"requestId"`
		UserCode   string `json:"userCode"`
		ApproveURL string `json:"approveUrl"`
		Error      string `json:"error"`
	}
	_ = json.Unmarshal(raw, &startResp)
	if status >= 300 || !startResp.OK {
		return fmt.Errorf("CLI sign-in start failed (HTTP %d): %s", status, startResp.Error)
	}

	fmt.Fprintf(stdout, "\n  Verification code: %s\n", startResp.UserCode)
	fmt.Fprintf(stdout, "  Check %s for the email link and click 'Confirm & Sign In CLI'.\n", email)
	if startResp.ApproveURL != "" {
		fmt.Fprintf(stdout, "  (Local/test approve URL: %s)\n", startResp.ApproveURL)
	}
	fmt.Fprintln(stdout, "  Waiting for approval...")

	for i := 0; i < 180; i++ {
		stCode, stRaw, err := doJSONRequest(client, http.MethodGet, origin+"/api/auth/cli/status?req="+url.QueryEscape(startResp.RequestID), "", nil)
		if err == nil && stCode == 200 {
			var st struct {
				Status string `json:"status"`
			}
			_ = json.Unmarshal(stRaw, &st)
			if st.Status == "approved" {
				break
			}
			if st.Status == "expired" {
				return errors.New("CLI sign-in request expired")
			}
		}
		time.Sleep(2 * time.Second)
	}

	cCode, cRaw, err := doJSONRequest(client, http.MethodPost, origin+"/api/auth/cli/claim", "", map[string]any{
		"requestId": startResp.RequestID,
		"verifier":  verifier,
	})
	if err != nil {
		return err
	}
	var claimResp struct {
		OK          bool     `json:"ok"`
		Token       string   `json:"token"`
		Email       string   `json:"email"`
		Account     string   `json:"account"`
		Role        string   `json:"role"`
		IsSuperuser bool     `json:"isSuperuser"`
		Scopes      []string `json:"scopes"`
		Error       string   `json:"error"`
	}
	_ = json.Unmarshal(cRaw, &claimResp)
	if cCode >= 300 || !claimResp.OK || claimResp.Token == "" {
		return fmt.Errorf("CLI token claim failed (HTTP %d): %s", cCode, claimResp.Error)
	}
	paths, err := saveCliToken(claimResp.Token)
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "Signed in as %s (account=%s, role=%s, superuser=%v)\n", claimResp.Email, claimResp.Account, claimResp.Role, claimResp.IsSuperuser)
	fmt.Fprintf(stdout, "Saved device token to %s\n", strings.Join(paths, ", "))
	return nil
}

func runAuthWhoami(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("auth whoami", flag.ContinueOnError)
	fs.SetOutput(stderr)
	originFlag := fs.String("origin", "", "Site origin")
	if err := fs.Parse(args); err != nil {
		return err
	}
	tok, err := loadCliToken()
	if err != nil {
		return err
	}
	origin := resolveSiteOrigin(*originFlag)
	code, raw, err := doJSONRequest(nil, http.MethodGet, origin+"/api/auth/cli/whoami", tok, nil)
	if err != nil {
		return err
	}
	if code >= 300 {
		return fmt.Errorf("whoami failed (HTTP %d): %s", code, strings.TrimSpace(string(raw)))
	}
	fmt.Fprintln(stdout, string(raw))
	return nil
}

func runAuthLogout(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("auth logout", flag.ContinueOnError)
	fs.SetOutput(stderr)
	originFlag := fs.String("origin", "", "Site origin")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if tok, err := loadCliToken(); err == nil && tok != "" {
		origin := resolveSiteOrigin(*originFlag)
		_, _, _ = doJSONRequest(nil, http.MethodPost, origin+"/api/auth/cli/logout", tok, nil)
	}
	deleteLocalCliTokens()
	fmt.Fprintln(stdout, "Revoked CLI device token and removed local token files.")
	return nil
}

// --- admin accounts | create-account | users | grant | revoke | devices ---

func runAdminCmd(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 || isHelp(args[0]) {
		fmt.Fprint(stdout, `usage: buildrobots admin <subcommand> [flags]

Subcommands:
  accounts                               List top-level accounts
  create-account <slug> --admin <email>  Create a top-level account (superuser only)
  users          [--account buildrobots] List members & tool permissions
  grant          <email> --account <slug> [--role editor] [--tools render,video] [--test-access]
  revoke         <email> --account <slug>
  devices        [--account buildrobots] List active CLI devices
`)
		return nil
	}
	tok, err := loadCliToken()
	if err != nil {
		return err
	}
	switch args[0] {
	case "accounts":
		fs := flag.NewFlagSet("admin accounts", flag.ContinueOnError)
		originFlag := fs.String("origin", "", "Site origin")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		code, raw, err := doJSONRequest(nil, http.MethodGet, resolveSiteOrigin(*originFlag)+"/api/accounts", tok, nil)
		if err != nil {
			return err
		}
		if code >= 300 {
			return fmt.Errorf("HTTP %d: %s", code, string(raw))
		}
		fmt.Fprintln(stdout, string(raw))
		return nil

	case "create-account":
		fs := flag.NewFlagSet("admin create-account", flag.ContinueOnError)
		adminEmail := fs.String("admin", "", "Initial account admin email")
		label := fs.String("label", "", "Account display name")
		tools := fs.String("tools", "", "Comma-separated initial tools (default all)")
		originFlag := fs.String("origin", "", "Site origin")
		noEmail := fs.Bool("no-email", false, "Do not send welcome sign-in email")
		var slugPos string
		var flagArgs []string
		for i := 1; i < len(args); i++ {
			if strings.HasPrefix(args[i], "-") {
				flagArgs = append(flagArgs, args[i])
				if i+1 < len(args) && !strings.Contains(args[i], "=") && args[i] != "--no-email" {
					i++
					flagArgs = append(flagArgs, args[i])
				}
			} else if slugPos == "" {
				slugPos = args[i]
			}
		}
		if err := fs.Parse(flagArgs); err != nil {
			return err
		}
		if slugPos == "" || *adminEmail == "" {
			return errors.New("usage: buildrobots admin create-account <slug> --admin <email> [--label ...] [--tools render,video]")
		}
		payload := map[string]any{
			"slug":        slugPos,
			"label":       *label,
			"admin_email": *adminEmail,
			"send_email":  !*noEmail,
		}
		if strings.TrimSpace(*tools) != "" {
			payload["default_tools"] = strings.Split(*tools, ",")
		}
		code, raw, err := doJSONRequest(nil, http.MethodPost, resolveSiteOrigin(*originFlag)+"/api/accounts", tok, payload)
		if err != nil {
			return err
		}
		if code >= 300 {
			return fmt.Errorf("HTTP %d: %s", code, string(raw))
		}
		fmt.Fprintln(stdout, string(raw))
		return nil

	case "users":
		fs := flag.NewFlagSet("admin users", flag.ContinueOnError)
		account := fs.String("account", "buildrobots", "Account slug")
		originFlag := fs.String("origin", "", "Site origin")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		code, raw, err := doJSONRequest(nil, http.MethodGet, resolveSiteOrigin(*originFlag)+"/api/accounts/"+url.PathEscape(*account), tok, nil)
		if err != nil {
			return err
		}
		if code >= 300 {
			return fmt.Errorf("HTTP %d: %s", code, string(raw))
		}
		fmt.Fprintln(stdout, string(raw))
		return nil

	case "grant":
		fs := flag.NewFlagSet("admin grant", flag.ContinueOnError)
		account := fs.String("account", "buildrobots", "Account slug")
		role := fs.String("role", "editor", "Role: admin|editor|tester|viewer")
		tools := fs.String("tools", "", "Comma-separated tools to grant")
		testAccess := fs.Bool("test-access", false, "Grant test.buildrobots.us workbench access (superuser account)")
		originFlag := fs.String("origin", "", "Site origin")
		var emailPos string
		var flagArgs []string
		for i := 1; i < len(args); i++ {
			if strings.HasPrefix(args[i], "-") {
				flagArgs = append(flagArgs, args[i])
				if i+1 < len(args) && !strings.Contains(args[i], "=") && args[i] != "--test-access" {
					i++
					flagArgs = append(flagArgs, args[i])
				}
			} else if emailPos == "" {
				emailPos = args[i]
			}
		}
		if err := fs.Parse(flagArgs); err != nil {
			return err
		}
		if emailPos == "" {
			return errors.New("usage: buildrobots admin grant <email> --account <slug> [--role editor] [--tools render,video]")
		}
		payload := map[string]any{
			"email":       emailPos,
			"role":        *role,
			"test_access": *testAccess,
		}
		if strings.TrimSpace(*tools) != "" {
			payload["tools"] = strings.Split(*tools, ",")
		}
		code, raw, err := doJSONRequest(nil, http.MethodPost, resolveSiteOrigin(*originFlag)+"/api/accounts/"+url.PathEscape(*account)+"/members", tok, payload)
		if err != nil {
			return err
		}
		if code >= 300 {
			return fmt.Errorf("HTTP %d: %s", code, string(raw))
		}
		fmt.Fprintln(stdout, string(raw))
		return nil

	case "revoke":
		fs := flag.NewFlagSet("admin revoke", flag.ContinueOnError)
		account := fs.String("account", "buildrobots", "Account slug")
		originFlag := fs.String("origin", "", "Site origin")
		var emailPos string
		var flagArgs []string
		for i := 1; i < len(args); i++ {
			if strings.HasPrefix(args[i], "-") {
				flagArgs = append(flagArgs, args[i])
				if i+1 < len(args) && !strings.Contains(args[i], "=") {
					i++
					flagArgs = append(flagArgs, args[i])
				}
			} else if emailPos == "" {
				emailPos = args[i]
			}
		}
		if err := fs.Parse(flagArgs); err != nil {
			return err
		}
		if emailPos == "" {
			return errors.New("usage: buildrobots admin revoke <email> --account <slug>")
		}
		code, raw, err := doJSONRequest(nil, http.MethodPost, resolveSiteOrigin(*originFlag)+"/api/accounts/"+url.PathEscape(*account)+"/members/remove", tok, map[string]any{"email": emailPos})
		if err != nil {
			return err
		}
		if code >= 300 {
			return fmt.Errorf("HTTP %d: %s", code, string(raw))
		}
		fmt.Fprintln(stdout, string(raw))
		return nil

	case "devices":
		fs := flag.NewFlagSet("admin devices", flag.ContinueOnError)
		account := fs.String("account", "buildrobots", "Account slug")
		originFlag := fs.String("origin", "", "Site origin")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		code, raw, err := doJSONRequest(nil, http.MethodGet, resolveSiteOrigin(*originFlag)+"/api/accounts/"+url.PathEscape(*account)+"/devices", tok, nil)
		if err != nil {
			return err
		}
		if code >= 300 {
			return fmt.Errorf("HTTP %d: %s", code, string(raw))
		}
		fmt.Fprintln(stdout, string(raw))
		return nil

	default:
		return fmt.Errorf("unknown admin subcommand %q", args[0])
	}
}

// --- code info | push | clone | pull ---

func runCodeCmd(args []string, stdout, stderr io.Writer) error {
	if len(args) == 0 || isHelp(args[0]) {
		fmt.Fprint(stdout, `usage: buildrobots code <subcommand> [flags]

Subcommands:
  info  [--origin https://buildrobots.us]        Inspect latest R2 revision & bundle URL
  push  [--message "..."] [--origin ...]         Pack git bundle and upload to R2 (zero GitHub)
  clone [dir] [--origin ...]                     Clone directly from R2 git bundle (zero GitHub)
  pull  [--origin ...]                           Pull latest trunk directly from R2 git bundle
`)
		return nil
	}
	switch args[0] {
	case "info":
		fs := flag.NewFlagSet("code info", flag.ContinueOnError)
		originFlag := fs.String("origin", "", "Site origin")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		tok, err := loadCliToken()
		if err != nil {
			return err
		}
		code, raw, err := doJSONRequest(nil, http.MethodGet, resolveSiteOrigin(*originFlag)+"/buildrobots/code/manifest.json", tok, nil)
		if err != nil {
			return err
		}
		if code >= 300 {
			return fmt.Errorf("HTTP %d: %s", code, string(raw))
		}
		fmt.Fprintln(stdout, string(raw))
		return nil
	case "push":
		return runCodePushBundle(args[1:], stdout, stderr)
	case "clone":
		return runCodeClone(args[1:], stdout, stderr)
	case "pull":
		return runCodePull(args[1:], stdout, stderr)
	default:
		return fmt.Errorf("unknown code subcommand %q", args[0])
	}
}

func uploadGitBundle(origin, token, message string, record bool) (sha, bundleKey string, err error) {
	repoRoot, err := repoRootDir()
	if err != nil {
		return "", "", err
	}
	shaBytes, err := exec.Command("git", "-C", repoRoot, "rev-parse", "HEAD").Output()
	if err != nil {
		return "", "", fmt.Errorf("git rev-parse HEAD: %w", err)
	}
	sha = strings.TrimSpace(string(shaBytes))
	tmpBundle := filepath.Join(os.TempDir(), fmt.Sprintf("buildrobots-%s.bundle", sha[:min(12, len(sha))]))
	defer os.Remove(tmpBundle)
	out, err := exec.Command("git", "-C", repoRoot, "bundle", "create", tmpBundle, "HEAD").CombinedOutput()
	if err != nil {
		return "", "", fmt.Errorf("git bundle create failed: %v\n%s", err, string(out))
	}
	data, err := os.ReadFile(tmpBundle)
	if err != nil {
		return "", "", err
	}
	recFlag := "1"
	if !record {
		recFlag = "0"
	}
	target := fmt.Sprintf("%s/api/code/bundle?sha=%s&message=%s&record=%s",
		origin, url.QueryEscape(sha), url.QueryEscape(message), recFlag)
	req, err := http.NewRequest(http.MethodPut, target, bytes.NewReader(data))
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/octet-stream")
	resp, err := (&http.Client{Timeout: 2 * time.Minute}).Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode >= 300 {
		return "", "", fmt.Errorf("bundle upload failed (HTTP %d): %s", resp.StatusCode, string(raw))
	}
	var parsed struct {
		BundleKey string `json:"bundleKey"`
	}
	_ = json.Unmarshal(raw, &parsed)
	return sha, parsed.BundleKey, nil
}

func runCodePushBundle(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("code push", flag.ContinueOnError)
	fs.SetOutput(stderr)
	msg := fs.String("message", "Code bundle push", "Commit/bundle message")
	originFlag := fs.String("origin", "", "Site origin")
	if err := fs.Parse(args); err != nil {
		return err
	}
	tok, err := loadCliToken()
	if err != nil {
		return err
	}
	origin := resolveSiteOrigin(*originFlag)
	sha, key, err := uploadGitBundle(origin, tok, *msg, true)
	if err != nil {
		return err
	}
	fmt.Fprintf(stdout, "Uploaded git bundle %s -> %s (%s/buildrobots/code)\n", sha[:min(12, len(sha))], key, origin)
	return nil
}

func runCodeClone(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("code clone", flag.ContinueOnError)
	fs.SetOutput(stderr)
	originFlag := fs.String("origin", "", "Site origin")
	var dirPos string
	var flagArgs []string
	for i := 0; i < len(args); i++ {
		if strings.HasPrefix(args[i], "-") {
			flagArgs = append(flagArgs, args[i])
			if i+1 < len(args) && !strings.Contains(args[i], "=") {
				i++
				flagArgs = append(flagArgs, args[i])
			}
		} else if dirPos == "" {
			dirPos = args[i]
		}
	}
	if err := fs.Parse(flagArgs); err != nil {
		return err
	}
	if dirPos == "" {
		dirPos = "buildrobots"
	}
	tok, err := loadCliToken()
	if err != nil {
		return err
	}
	origin := resolveSiteOrigin(*originFlag)
	req, err := http.NewRequest(http.MethodGet, origin+"/buildrobots/code/bundle", nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := (&http.Client{Timeout: 2 * time.Minute}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("download bundle failed (HTTP %d): %s", resp.StatusCode, string(raw))
	}
	tmpBundle := filepath.Join(os.TempDir(), fmt.Sprintf("buildrobots-clone-%d.bundle", time.Now().UnixNano()))
	defer os.Remove(tmpBundle)
	f, err := os.Create(tmpBundle)
	if err != nil {
		return err
	}
	if _, err := io.Copy(f, resp.Body); err != nil {
		f.Close()
		return err
	}
	f.Close()

	if err := runExternal(".", stdout, stderr, "git", "clone", tmpBundle, dirPos); err != nil {
		return err
	}
	_ = exec.Command("git", "-C", dirPos, "remote", "remove", "origin").Run()
	_ = exec.Command("git", "-C", dirPos, "config", "buildrobots.origin", origin).Run()
	_ = exec.Command("git", "-C", dirPos, "config", "buildrobots.repo", "buildrobots").Run()
	fmt.Fprintf(stdout, "Cloned buildrobots into %s from %s/buildrobots/code (zero GitHub)\n", dirPos, origin)
	return nil
}

func runCodePull(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("pull", flag.ContinueOnError)
	fs.SetOutput(stderr)
	originFlag := fs.String("origin", "", "Site origin")
	if err := fs.Parse(args); err != nil {
		return err
	}
	repoRoot, err := repoRootDir()
	if err != nil {
		return err
	}
	tok, err := loadCliToken()
	if err != nil {
		return err
	}
	origin := resolveSiteOrigin(*originFlag)
	req, err := http.NewRequest(http.MethodGet, origin+"/buildrobots/code/bundle", nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	resp, err := (&http.Client{Timeout: 2 * time.Minute}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		raw, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("download bundle failed (HTTP %d): %s", resp.StatusCode, string(raw))
	}
	tmpBundle := filepath.Join(os.TempDir(), fmt.Sprintf("buildrobots-pull-%d.bundle", time.Now().UnixNano()))
	defer os.Remove(tmpBundle)
	f, err := os.Create(tmpBundle)
	if err != nil {
		return err
	}
	if _, err := io.Copy(f, resp.Body); err != nil {
		f.Close()
		return err
	}
	f.Close()

	if err := runExternal(repoRoot, stdout, stderr, "git", "pull", "--rebase", tmpBundle, "HEAD"); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "Pulled latest code from %s/buildrobots/code\n", origin)
	return nil
}

// --- push --test / watch / promote / rollback / live test ---

type manifestFileEntry struct {
	SHA256      string `json:"sha256"`
	ContentType string `json:"contentType"`
	Size        int64  `json:"size"`
}

func contentTypeForFile(path string) string {
	ext := strings.ToLower(filepath.Ext(path))
	switch ext {
	case ".html":
		return "text/html; charset=utf-8"
	case ".js", ".mjs":
		return "application/javascript; charset=utf-8"
	case ".css":
		return "text/css; charset=utf-8"
	case ".json":
		return "application/json; charset=utf-8"
	case ".svg":
		return "image/svg+xml"
	case ".png":
		return "image/png"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".woff2":
		return "font/woff2"
	case ".mp4":
		return "video/mp4"
	case ".webm":
		return "video/webm"
	}
	if ct := mime.TypeByExtension(ext); ct != "" {
		return ct
	}
	return "application/octet-stream"
}

func snapshotWatchMtimes(v1Root string) map[string]string {
	out := map[string]string{}
	targets := []string{
		filepath.Join(v1Root, "index.html"),
		filepath.Join(v1Root, "src"),
		filepath.Join(v1Root, "public"),
		filepath.Join(v1Root, "admin"),
		filepath.Join(v1Root, "user"),
		filepath.Join(v1Root, "render"),
		filepath.Join(v1Root, "video"),
		filepath.Join(v1Root, "generate"),
		filepath.Join(v1Root, "tour"),
		filepath.Join(v1Root, "plan"),
		filepath.Join(v1Root, "signup"),
		filepath.Join(v1Root, "components"),
		filepath.Join(v1Root, "utah"),
	}
	for _, root := range targets {
		info, err := os.Stat(root)
		if err != nil {
			continue
		}
		if !info.IsDir() {
			out[root] = fmt.Sprintf("%d:%d", info.Size(), info.ModTime().UnixNano())
			continue
		}
		_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, wErr error) error {
			if wErr != nil {
				return nil
			}
			if d.IsDir() {
				if d.Name() == "node_modules" || d.Name() == "dist" || d.Name() == ".git" || d.Name() == ".tools" {
					return filepath.SkipDir
				}
				return nil
			}
			fi, sErr := d.Info()
			if sErr != nil {
				return nil
			}
			out[p] = fmt.Sprintf("%d:%d", fi.Size(), fi.ModTime().UnixNano())
			return nil
		})
	}
	return out
}

func equalStringMap(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}

func pushDistToTestLane(origin, token, message string, stdout, stderr io.Writer) error {
	v1Root, err := projectRoot()
	if err != nil {
		return err
	}
	repoRoot, err := repoRootDir()
	if err != nil {
		return err
	}
	started := time.Now()
	if err := buildSitePureGo(repoRoot, stdout, stderr); err != nil {
		return err
	}

	distDir := filepath.Join(v1Root, "dist")
	hashed, err := hashDistFilesParallel(distDir)
	if err != nil {
		return err
	}

	files := make(map[string]manifestFileEntry, len(hashed))
	byHash := make(map[string]hashedDistFile, len(hashed))
	uniqueHashes := make([]string, 0, len(hashed))
	for _, f := range hashed {
		files[f.WebPath] = manifestFileEntry{SHA256: f.SHA256, ContentType: f.ContentType, Size: f.Size}
		if _, seen := byHash[f.SHA256]; !seen {
			byHash[f.SHA256] = f
			uniqueHashes = append(uniqueHashes, f.SHA256)
		}
	}

	client := &http.Client{Timeout: 60 * time.Second}
	missingMap, err := findMissingBlobsFast(client, origin, token, uniqueHashes)
	if err != nil {
		return err
	}

	missingList := make([]string, 0, len(missingMap))
	for h := range missingMap {
		missingList = append(missingList, h)
	}
	sort.Strings(missingList)

	// Upload ONLY missing blobs concurrently (8 goroutines).
	var firstErr error
	var errMu sync.Mutex
	jobs := make(chan string, len(missingList))
	for _, h := range missingList {
		jobs <- h
	}
	close(jobs)
	workers := min(8, max(1, len(missingList)))
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for h := range jobs {
				errMu.Lock()
				failed := firstErr != nil
				errMu.Unlock()
				if failed {
					return
				}
				f := byHash[h]
				raw, rErr := os.ReadFile(f.DiskPath)
				if rErr != nil {
					errMu.Lock()
					if firstErr == nil {
						firstErr = rErr
					}
					errMu.Unlock()
					return
				}
				putReq, _ := http.NewRequest(http.MethodPut, origin+"/api/code/blobs/"+h, bytes.NewReader(raw))
				putReq.Header.Set("Authorization", "Bearer "+token)
				putReq.Header.Set("Content-Type", f.ContentType)
				putResp, putErr := client.Do(putReq)
				if putErr != nil {
					errMu.Lock()
					if firstErr == nil {
						firstErr = putErr
					}
					errMu.Unlock()
					return
				}
				putResp.Body.Close()
				if putResp.StatusCode >= 300 {
					errMu.Lock()
					if firstErr == nil {
						firstErr = fmt.Errorf("blob upload failed for %s (HTTP %d)", f.WebPath, putResp.StatusCode)
					}
					errMu.Unlock()
					return
				}
			}
		}()
	}
	wg.Wait()
	if firstErr != nil {
		return firstErr
	}

	uploaded := len(missingList)
	skipped := len(uniqueHashes) - uploaded

	shaBytes, _ := exec.Command("git", "-C", repoRoot, "rev-parse", "--short=12", "HEAD").Output()
	sha := strings.TrimSpace(string(shaBytes))
	if sha == "" {
		sha = "test-live"
	}

	code, raw, err := doJSONRequest(client, http.MethodPost, origin+"/api/code/preview", token, map[string]any{
		"sha":     sha,
		"message": message,
		"files":   files,
	})
	if err != nil {
		return err
	}
	if code >= 300 {
		return fmt.Errorf("TEST preview publish failed (HTTP %d): %s", code, string(raw))
	}
	fmt.Fprintf(stdout, "Published to TEST preview lane in %s (%d uploaded, %d cached, MAIN untouched): %s\n",
		time.Since(started).Round(time.Millisecond), uploaded, skipped, resolveTestOrigin(origin))
	return nil
}

func runPushCmd(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("push", flag.ContinueOnError)
	fs.SetOutput(stderr)
	testMode := fs.Bool("test", false, "Push changed blobs to isolated TEST preview lane (MAIN untouched)")
	originFlag := fs.String("origin", "", "Site origin")
	var msgParts []string
	var flagArgs []string
	for i := 0; i < len(args); i++ {
		if strings.HasPrefix(args[i], "-") {
			flagArgs = append(flagArgs, args[i])
			if args[i] == "--origin" && i+1 < len(args) {
				i++
				flagArgs = append(flagArgs, args[i])
			}
		} else {
			msgParts = append(msgParts, args[i])
		}
	}
	if err := fs.Parse(flagArgs); err != nil {
		return err
	}
	if !*testMode {
		return errors.New("refusing direct push to MAIN; use `buildrobots push --test \"msg\"` to deploy to TEST mode, then `buildrobots promote \"msg\"` after tests pass")
	}
	tok, err := loadCliToken()
	if err != nil {
		return err
	}
	msg := strings.TrimSpace(strings.Join(msgParts, " "))
	if msg == "" {
		msg = "TEST preview push"
	}
	return pushDistToTestLane(resolveSiteOrigin(*originFlag), tok, msg, stdout, stderr)
}

func treeFingerprint(paths []string) string {
	h := sha256.New()
	var entries []string
	for _, root := range paths {
		_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				if d != nil && (d.Name() == "node_modules" || d.Name() == "dist" || d.Name() == ".git" || d.Name() == ".tools") {
					return filepath.SkipDir
				}
				return nil
			}
			info, statErr := d.Info()
			if statErr != nil {
				return nil
			}
			entries = append(entries, fmt.Sprintf("%s:%d:%d", p, info.Size(), info.ModTime().UnixNano()))
			return nil
		})
	}
	sort.Strings(entries)
	for _, e := range entries {
		_, _ = io.WriteString(h, e+"\n")
	}
	return hex.EncodeToString(h.Sum(nil))
}

func runWatchCmd(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("watch", flag.ContinueOnError)
	fs.SetOutput(stderr)
	originFlag := fs.String("origin", "", "Site origin")
	interval := fs.Duration("interval", 900*time.Millisecond, "File poll interval")
	if err := fs.Parse(args); err != nil {
		return err
	}
	tok, err := loadCliToken()
	if err != nil {
		return err
	}
	v1Root, err := projectRoot()
	if err != nil {
		return err
	}
	origin := resolveSiteOrigin(*originFlag)
	fmt.Fprintf(stdout, "Watching %s -> TEST preview lane (%s). MAIN is untouched. Ctrl+C to stop.\n", v1Root, resolveTestOrigin(origin))
	lastSnap := snapshotWatchMtimes(v1Root)
	if err := pushDistToTestLane(origin, tok, "watch initial sync", stdout, stderr); err != nil {
		fmt.Fprintf(stderr, "watch initial push error: %v\n", err)
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	ticker := time.NewTicker(*interval)
	defer ticker.Stop()

	for {
		select {
		case <-sigCh:
			fmt.Fprintln(stdout, "\nStopped watch.")
			return nil
		case <-ticker.C:
			curSnap := snapshotWatchMtimes(v1Root)
			if equalStringMap(curSnap, lastSnap) {
				continue
			}
			lastSnap = curSnap
			fmt.Fprintln(stdout, "Change detected -> syncing TEST preview lane...")
			if err := pushDistToTestLane(origin, tok, "watch live edit", stdout, stderr); err != nil {
				fmt.Fprintf(stderr, "watch push error: %v\n", err)
			}
		}
	}
}

func runLiveTestCmd(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("test --live", flag.ContinueOnError)
	fs.SetOutput(stderr)
	originFlag := fs.String("origin", "", "Site origin")
	cloudflare := fs.Bool("cloudflare", false, "Run with Cloudflare Browser Rendering")
	filter := fs.String("filter", "", "Filter test case ID or title")
	if err := fs.Parse(args); err != nil {
		return err
	}
	tok, err := loadCliToken()
	if err != nil {
		return err
	}
	testOrigin := resolveTestOrigin(resolveSiteOrigin(*originFlag))
	runner := "http"
	if *cloudflare {
		runner = "cloudflare"
	}
	code, raw, err := doJSONRequest(nil, http.MethodPost, testOrigin+"/api/test-control/run", tok, map[string]any{
		"runner": runner,
		"filter": *filter,
	})
	if err != nil {
		return err
	}
	var resp struct {
		OK       bool   `json:"ok"`
		Error    string `json:"error"`
		Snapshot struct {
			RunID    string `json:"runId"`
			Pipeline struct {
				Total        int    `json:"total"`
				Passed       int    `json:"passed"`
				Failed       int    `json:"failed"`
				GateUnlocked bool   `json:"gateUnlocked"`
				Message      string `json:"message"`
			} `json:"pipeline"`
			Rows []struct {
				Title     string `json:"title"`
				Status    string `json:"status"`
				ElapsedMs int    `json:"elapsedMs"`
				Detail    string `json:"detail"`
			} `json:"rows"`
		} `json:"snapshot"`
	}
	_ = json.Unmarshal(raw, &resp)
	if code >= 300 || !resp.OK {
		return fmt.Errorf("live test failed (HTTP %d): %s", code, resp.Error)
	}
	for _, r := range resp.Snapshot.Rows {
		fmt.Fprintf(stdout, "[%s] %s (%dms) — %s\n", strings.ToUpper(r.Status), r.Title, r.ElapsedMs, r.Detail)
	}
	fmt.Fprintf(stdout, "\nSummary (%s): %d/%d PASS — %s\n",
		resp.Snapshot.RunID, resp.Snapshot.Pipeline.Passed, resp.Snapshot.Pipeline.Total, resp.Snapshot.Pipeline.Message)
	if !resp.Snapshot.Pipeline.GateUnlocked {
		return errors.New("live TEST suite did not pass 100%; MAIN deploy remains locked")
	}
	return nil
}

func runPromoteCmd(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("promote", flag.ContinueOnError)
	fs.SetOutput(stderr)
	discard := fs.Bool("discard", false, "Discard unpromoted TEST preview so TEST matches MAIN")
	force := fs.Bool("force", false, "Superuser override (normally blocked until tests pass)")
	originFlag := fs.String("origin", "", "Site origin")
	var msgParts []string
	var flagArgs []string
	for i := 0; i < len(args); i++ {
		if strings.HasPrefix(args[i], "-") {
			flagArgs = append(flagArgs, args[i])
			if args[i] == "--origin" && i+1 < len(args) {
				i++
				flagArgs = append(flagArgs, args[i])
			}
		} else {
			msgParts = append(msgParts, args[i])
		}
	}
	if err := fs.Parse(flagArgs); err != nil {
		return err
	}
	tok, err := loadCliToken()
	if err != nil {
		return err
	}
	origin := resolveSiteOrigin(*originFlag)
	if *discard {
		code, raw, err := doJSONRequest(nil, http.MethodDelete, origin+"/api/code/preview", tok, nil)
		if err != nil {
			return err
		}
		if code >= 300 {
			return fmt.Errorf("discard failed (HTTP %d): %s", code, string(raw))
		}
		fmt.Fprintln(stdout, "Discarded unpromoted TEST preview; TEST now matches MAIN.")
		return nil
	}

	msg := strings.TrimSpace(strings.Join(msgParts, " "))
	if msg == "" {
		msg = "Promote tested TEST preview to MAIN"
	}
	if !*force {
		fmt.Fprintln(stdout, "==> Running live TEST gate on test.buildrobots.us before deploying to MAIN...")
		if err := runLiveTestCmd([]string{"--origin", origin}, stdout, stderr); err != nil {
			return err
		}
	}
	sha, bundleKey, err := uploadGitBundle(origin, tok, msg, false)
	if err != nil {
		return err
	}
	code, raw, err := doJSONRequest(nil, http.MethodPost, origin+"/api/code/promote", tok, map[string]any{
		"sha":       sha,
		"bundleKey": bundleKey,
		"message":   msg,
		"force":     *force,
	})
	if err != nil {
		return err
	}
	if code >= 300 {
		return fmt.Errorf("promote to MAIN blocked (HTTP %d): %s", code, string(raw))
	}
	fmt.Fprintf(stdout, "Promoted TEST -> MAIN live on %s: %s\n", origin, strings.TrimSpace(string(raw)))
	return nil
}

func runRollbackCmd(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("rollback", flag.ContinueOnError)
	fs.SetOutput(stderr)
	rev := fs.Int("rev", 0, "Target revision number to activate on MAIN")
	originFlag := fs.String("origin", "", "Site origin")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *rev <= 0 {
		return errors.New("usage: buildrobots rollback --rev <N>")
	}
	tok, err := loadCliToken()
	if err != nil {
		return err
	}
	origin := resolveSiteOrigin(*originFlag)
	code, raw, err := doJSONRequest(nil, http.MethodPost, origin+"/api/code/rollback", tok, map[string]any{"rev": *rev})
	if err != nil {
		return err
	}
	if code >= 300 {
		return fmt.Errorf("rollback failed (HTTP %d): %s", code, string(raw))
	}
	fmt.Fprintf(stdout, "Switched MAIN to REV %d (<50ms): %s\n", *rev, strings.TrimSpace(string(raw)))
	return nil
}

func hasLiveTestFlag(args []string) bool {
	for _, a := range args {
		if a == "--live" || a == "--cloudflare" {
			return true
		}
	}
	return false
}

func stripLiveFlag(args []string) []string {
	var out []string
	for _, a := range args {
		if a == "--live" {
			continue
		}
		out = append(out, a)
	}
	return out
}

func runWorkerCloudflareDeploy(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("deploy", flag.ContinueOnError)
	fs.SetOutput(stderr)
	dryRun := fs.Bool("dry-run", false, "Preview pure-Go Cloudflare Worker deploy without modifying live")
	live := fs.Bool("live", false, "Deploy Worker live to Cloudflare via pure-Go REST API (zero Wrangler, preserves secrets)")
	script := fs.String("script", defaultBuildRobotsWorker, "Cloudflare Worker script name")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if !*dryRun && !*live {
		return runDeploy(stdout, stderr)
	}
	repoRoot, err := repoRootDir()
	if err != nil {
		return err
	}
	return deployWorkerPureGo(repoRoot, *script, *dryRun, stdout, stderr)
}

func runSecretCmd(args []string, stdout, stderr io.Writer) error {
	if len(args) < 2 || args[0] != "put" {
		return errors.New("usage: buildrobots secret put <NAME> [--value <VAL>] [--script buildrobots-v1] (reads stdin if --value omitted)")
	}
	fs := flag.NewFlagSet("secret put", flag.ContinueOnError)
	fs.SetOutput(stderr)
	valFlag := fs.String("value", "", "Secret value (reads stdin when empty)")
	script := fs.String("script", defaultBuildRobotsWorker, "Cloudflare Worker script name")
	secretName := strings.TrimSpace(args[1])
	if err := fs.Parse(args[2:]); err != nil {
		return err
	}
	if secretName == "" {
		return errors.New("secret name is required")
	}
	val := *valFlag
	if val == "" {
		raw, err := io.ReadAll(os.Stdin)
		if err != nil {
			return err
		}
		val = strings.TrimRight(string(raw), "\r\n")
	}
	if val == "" {
		return errors.New("empty secret value")
	}
	repoRoot, err := repoRootDir()
	if err != nil {
		return err
	}
	return putCloudflareSecretPureGo(repoRoot, *script, secretName, val, stdout)
}
