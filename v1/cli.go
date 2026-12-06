package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

const usage = `usage: buildrobots v1 <action> [flags]

Self-Contained Pure-Go Platform & Live Delivery (Zero Node / npm / Vite / Wrangler):
  install   Bootstrap Go esbuild, Go tsgo, and pure-ESM frontend libs into .tools/
  lint      Type-check TypeScript (Go tsgo) and Go sources (go vet)
  build     Build frontend via Go esbuild + pure-Go HTML renderer (or --all for full native build)
  dev       Start pure-Go live-reloading local dev server (http://127.0.0.1:5173)
  auth      PKCE one-click CLI sign-in: login <email>, whoami, logout
  admin     Superuser & account RBAC: accounts, create-account, users, grant, revoke, devices
  code      Self-hosted R2 git code portal: info, push, clone, pull (zero GitHub)
  pull      Pull latest linear trunk directly from buildrobots.us/buildrobots/code
  push      Delta-push changed blobs to isolated TEST preview lane (--test "msg", ~1s, MAIN untouched)
  watch     Watch edits and live-update TEST preview lane (~1s, MAIN untouched)
  promote   Run live test gate on test.buildrobots.us and atomically flip MAIN (or --discard)
  rollback  Instant <50ms rollback or roll-forward of MAIN (--rev <N>)
  deploy    Pure-Go Cloudflare Workers REST API deploy (--dry-run | --live, zero Wrangler)
  secret    Set Worker secrets via pure-Go Cloudflare REST API (secret put <NAME>)
  video     Compose cached multi-aspect Assembler videos (--aspects, --publish, --promote, --no-cache)

Testing & Build Robots Studio:
  test      Run test.json rows (--filter <title>) or live workbench suite (--live | --cloudflare)
  format    Format Go and Rust sources
  clean     Remove generated local state
  tour      Run the live chromedp/CDP interactive teaching tour of buildrobots.us
  render-test Start a live shareable webpage and run automated tests for /render/
  render-worker Run an isolated Claude/Codex + Vast.ai pull-worker against buildrobots.us
  help      Show this help

Examples:
  ./buildrobots.sh install
  ./buildrobots.sh auth login timcash@gmail.com
  ./buildrobots.sh watch
  ./buildrobots.sh push --test "WIP layout tweak"
  ./buildrobots.sh test --live
  ./buildrobots.sh promote "Ship verified update"
  ./buildrobots.sh rollback --rev 1
  ./buildrobots.sh deploy --dry-run
`

var runExternalCommand = runExternal

type testlistDocument struct {
	Path  string
	Root  any
	Tests []any
	Rows  []map[string]any
}

type testlistRunRow struct {
	Title   string
	Command string
	TestID  string
}

type commandOutput struct {
	mu sync.Mutex
	bytes.Buffer
}

func (output *commandOutput) Write(data []byte) (int, error) {
	output.mu.Lock()
	defer output.mu.Unlock()
	return output.Buffer.Write(data)
}

func Run(args []string, stdout, stderr io.Writer) int {
	if err := prepareToolPath(); err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	if len(args) > 0 && args[0] == "v1" {
		args = args[1:]
	}
	if len(args) == 0 || isHelp(args[0]) {
		fmt.Fprint(stdout, usage)
		return 0
	}

	var err error
	switch args[0] {
	case "auth":
		err = runAuthCmd(args[1:], stdout, stderr)
	case "admin":
		err = runAdminCmd(args[1:], stdout, stderr)
	case "code":
		err = runCodeCmd(args[1:], stdout, stderr)
	case "pull":
		err = runCodePull(args[1:], stdout, stderr)
	case "push":
		err = runPushCmd(args[1:], stdout, stderr)
	case "watch":
		err = runWatchCmd(args[1:], stdout, stderr)
	case "promote":
		err = runPromoteCmd(args[1:], stdout, stderr)
	case "rollback":
		err = runRollbackCmd(args[1:], stdout, stderr)
	case "install":
		err = runInstall(stdout, stderr)
	case "lint":
		err = runLint(stdout, stderr)
	case "format":
		err = runFormat(stdout, stderr)
	case "build":
		err = runBuild(stdout, stderr)
	case "test":
		if hasLiveTestFlag(args[1:]) {
			err = runLiveTestCmd(stripLiveFlag(args[1:]), stdout, stderr)
		} else {
			err = runTest(args[1:], stdout, stderr)
		}
	case "clean":
		err = runClean(stdout)
	case "deploy":
		err = runWorkerCloudflareDeploy(args[1:], stdout, stderr)
	case "video":
		err = runAssemblerVideoCmd(args[1:], stdout, stderr)
	case "secret":
		err = runSecretCmd(args[1:], stdout, stderr)
	case "dev":
		err = runDevPureGoOrDashboard(args[1:], stdout, stderr)
	case "tour":
		err = runTour(args[1:], stdout, stderr)
	case "render-test":
		err = runRenderTest(args[1:], stdout, stderr)
	case "render-worker":
		err = runRenderWorker(args[1:], stdout, stderr)
	default:
		fmt.Fprintf(stderr, "unknown action %q\n\n%s", args[0], usage)
		return 2
	}
	if err != nil {
		fmt.Fprintf(stderr, "buildrobots v1 %s failed: %v\n", args[0], err)
		return 1
	}
	return 0
}

func runAssemblerVideoCmd(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("video", flag.ContinueOnError)
	fs.SetOutput(stderr)
	aspects := fs.String("aspects", "landscape,square,portrait", "Comma-separated aspect ratios to compose")
	fps := fs.Int("fps", 24, "Frames per second")
	publish := fs.Bool("publish", false, "Automatically upload new videos to TEST preview lane after composing")
	promote := fs.Bool("promote", false, "Automatically upload to TEST, run 10/10 live gate, and promote to MAIN")
	noCache := fs.Bool("no-cache", false, "Bypass persistent per-clip H.264 cache and re-encode all clips")
	message := fs.String("message", "Update multi-aspect Assembler background videos", "Release message for --publish / --promote")
	if err := fs.Parse(args); err != nil {
		return err
	}
	repoRoot, err := repoRootDir()
	if err != nil {
		return err
	}
	// 1. Ensure assembler-video bundle is freshly built in dist/
	if err := buildSitePureGo(repoRoot, stdout, stderr); err != nil {
		return err
	}
	// 2. Run cached multi-aspect Assembler video composer
	v1Dir := filepath.Join(repoRoot, "v1")
	scriptArgs := []string{
		"scripts/build-assembler-videos.mjs",
		"--aspects", *aspects,
		"--fps", strconv.Itoa(*fps),
	}
	if *noCache {
		scriptArgs = append(scriptArgs, "--no-cache")
	}
	if err := runExternalCommand(v1Dir, stdout, stderr, "node", scriptArgs...); err != nil {
		return fmt.Errorf("assembler video compose: %w", err)
	}
	// 3. Rebuild dist/ so newly generated public/media/buildrobots-reel-*.{mp4,jpg} are copied into dist/
	if err := buildSitePureGo(repoRoot, stdout, stderr); err != nil {
		return err
	}
	// 4. Optional automatic upload to TEST or full TEST -> MAIN promotion
	if *publish || *promote {
		if err := runPushCmd([]string{"--test", *message}, stdout, stderr); err != nil {
			return err
		}
	}
	if *promote {
		if err := runPromoteCmd([]string{*message}, stdout, stderr); err != nil {
			return err
		}
	}
	return nil
}

func runInstall(stdout, stderr io.Writer) error {
	repoRoot, err := repoRootDir()
	if err != nil {
		return err
	}
	return installLocalToolchain(repoRoot, stdout, stderr)
}

func runLint(stdout, stderr io.Writer) error {
	root, err := projectRoot()
	if err != nil {
		return err
	}
	repoRoot, err := repoRootDir()
	if err != nil {
		return err
	}
	fmt.Fprintln(stdout, "lint: Go vet")
	if err := runExternal(root, stdout, stderr, "go", "vet", "./..."); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "lint: TypeScript (pure-Go tsgo)")
	return typecheckTypeScriptPureGo(repoRoot, stdout, stderr)
}

func runFormat(stdout, stderr io.Writer) error {
	root, err := projectRoot()
	if err != nil {
		return err
	}
	fmt.Fprintln(stdout, "format: Go")
	if err := runExternal(root, stdout, stderr, "gofmt", "-w", "cli.go", "cli_test.go", "platform_cli.go", "platform_cli_test.go", "toolchain.go", "test_runs.go"); err != nil {
		return err
	}
	return nil
}

func runBuild(stdout, stderr io.Writer) error {
	root, err := projectRoot()
	if err != nil {
		return err
	}
	repoRoot, err := repoRootDir()
	if err != nil {
		return err
	}
	binDir := filepath.Join(root, "bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "build: Go CLI binary")
	if err := runExternal(root, stdout, stderr, "go", "build", "-o", filepath.Join(binDir, binaryName()), "."); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "build: TypeScript typecheck (pure-Go tsgo)")
	if err := typecheckTypeScriptPureGo(repoRoot, stdout, stderr); err != nil {
		return err
	}
	return buildSitePureGo(repoRoot, stdout, stderr)
}

func runDevPureGoOrDashboard(args []string, stdout, stderr io.Writer) error {
	for _, a := range args {
		if a == "--dashboard" {
			return runDev(stripFlag(args, "--dashboard"), stdout, stderr)
		}
	}
	fs := flag.NewFlagSet("dev", flag.ContinueOnError)
	fs.SetOutput(stderr)
	host := fs.String("host", "127.0.0.1", "Bind host")
	port := fs.Int("port", 5173, "Bind port")
	if err := fs.Parse(args); err != nil {
		return err
	}
	repoRoot, err := repoRootDir()
	if err != nil {
		return err
	}
	return runPureGoSiteDevServer(repoRoot, *host, *port, stdout, stderr)
}

func stripFlag(args []string, name string) []string {
	var out []string
	for _, a := range args {
		if a != name {
			out = append(out, a)
		}
	}
	return out
}

func runTest(args []string, stdout, stderr io.Writer) error {
	flags := flag.NewFlagSet("test", flag.ContinueOnError)
	flags.SetOutput(stderr)
	filter := flags.String("filter", "", "Run only the exact testlist title")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("test accepts no positional arguments; use --filter <title>")
	}

	root, err := projectRoot()
	if err != nil {
		return err
	}
	document, err := readTestlistDocument(root)
	if err != nil {
		return err
	}
	if err := validateTestlist(document); err != nil {
		return err
	}

	rows := make([]testlistRunRow, 0, len(document.Rows))
	for _, row := range document.Rows {
		title, _ := stringField(row, "title")
		command, _ := stringField(row, "command")
		if *filter == "" || title == *filter {
			rows = append(rows, testlistRunRow{Title: title, Command: command})
		}
	}
	if *filter != "" && len(rows) == 0 {
		return fmt.Errorf("test.json has no test titled %q", *filter)
	}
	if err := markTestsPending(root, rows); err != nil {
		return err
	}
	return runTestlistRows(root, rows, stdout, stderr)
}

func runTestlistRows(root string, rows []testlistRunRow, stdout, stderr io.Writer) error {
	var failures []string
	for _, row := range rows {
		started := time.Now().UTC()
		run, log, err := beginTestRun(root, row, started)
		if err != nil {
			return err
		}
		defer log.Close()
		row.TestID = run.TestID
		rowOutput := io.MultiWriter(stdout, log)
		fmt.Fprintf(rowOutput, "test: %s\ntest-id: %s\n", row.Title, run.TestID)
		if err := appendTestLog(root, row, "running", started, 0, nil, rowOutput); err != nil {
			return err
		}
		var output commandOutput
		name, args, runErr := testCommand(row.Command)
		if runErr == nil {
			runErr = runExternalCommand(root, io.MultiWriter(rowOutput, &output), io.MultiWriter(rowOutput, &output), name, args...)
		}
		if runErr == nil && strings.HasPrefix(row.Command, "go test ") && strings.Contains(output.String(), "[no tests to run]") {
			runErr = errors.New("Go test selector matched no tests")
		}
		if runErr != nil {
			fmt.Fprintln(io.MultiWriter(rowOutput, &output), runErr)
		}
		elapsed := time.Since(started).Seconds()
		status := "pass"
		if runErr != nil {
			status = "fail"
			failures = append(failures, fmt.Sprintf("%s: %v", row.Title, runErr))
		}
		if err := updateTestResult(root, row.Title, status, started, elapsed, output.String()); err != nil {
			return err
		}
		if err := appendTestLog(root, row, status, started, elapsed, runErr, rowOutput); err != nil {
			return err
		}
		if err := log.Close(); err != nil {
			return err
		}
		run.Status, run.Elapsed = status, fmt.Sprintf("%.3f", elapsed)
		run.CompletedAt = time.Now().UTC().Format(time.RFC3339Nano)
		if err := writeTestRun(root, run); err != nil {
			return err
		}
	}
	if len(failures) > 0 {
		return fmt.Errorf("%d test(s) failed:\n%s", len(failures), strings.Join(failures, "\n"))
	}
	return nil
}

func runClean(stdout io.Writer) error {
	root, err := projectRoot()
	if err != nil {
		return err
	}
	document, err := readTestlistDocument(root)
	if err != nil {
		return err
	}
	rows := make([]testlistRunRow, 0, len(document.Rows))
	for _, row := range document.Rows {
		title, _ := stringField(row, "title")
		command, _ := stringField(row, "command")
		rows = append(rows, testlistRunRow{Title: title, Command: command})
	}
	paths := []string{
		filepath.Join(root, "bin"),
		filepath.Join(root, "deploy"),
		filepath.Join(root, "rust", "target"),
		filepath.Join(root, "ui", "dist"),
		filepath.Join(root, "ui", "node_modules"),
		filepath.Join(root, "test.log"),
	}
	for _, path := range paths {
		if err := removeGeneratedPath(root, path, stdout); err != nil {
			return err
		}
	}
	if err := filepath.WalkDir(filepath.Join(root, "python"), func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() && entry.Name() == "__pycache__" {
			fmt.Fprintf(stdout, "clean: removed %s\n", path)
			if err := os.RemoveAll(path); err != nil {
				return err
			}
			return filepath.SkipDir
		}
		return nil
	}); err != nil {
		return err
	}
	if err := markTestsPending(root, rows); err != nil {
		return err
	}
	fmt.Fprintln(stdout, "clean: reset testlist lifecycle to pending")
	return nil
}

func runDeploy(stdout, stderr io.Writer) error {
	root, err := projectRoot()
	if err != nil {
		return err
	}
	if err := runBuild(stdout, stderr); err != nil {
		return err
	}
	target := filepath.Join(root, "deploy", "local")
	if err := os.RemoveAll(target); err != nil {
		return err
	}
	copies := [][2]string{
		{filepath.Join(root, "bin", binaryName()), filepath.Join(target, "bin", binaryName())},
		{filepath.Join(root, "rust", "target", "release", rustBinaryName()), filepath.Join(target, "bin", rustBinaryName())},
		{filepath.Join(root, "python", "client.py"), filepath.Join(target, "python", "client.py")},
	}
	for _, pair := range copies {
		if err := copyFile(pair[0], pair[1]); err != nil {
			return err
		}
	}
	if err := copyDir(filepath.Join(root, "ui", "dist"), filepath.Join(target, "ui")); err != nil {
		return err
	}
	for _, name := range []string{"dist", "blender"} {
		if err := copyDir(filepath.Join(root, name), filepath.Join(target, name)); err != nil {
			return err
		}
	}
	manifest := map[string]string{
		"name":         "buildrobots-v1",
		"built_at_utc": time.Now().UTC().Format(time.RFC3339),
		"go_binary":    filepath.ToSlash(filepath.Join("bin", binaryName())),
		"rust_binary":  filepath.ToSlash(filepath.Join("bin", rustBinaryName())),
		"ui":           filepath.ToSlash(filepath.Join("ui", "index.html")),
		"website":      "dist/index.html",
		"blender":      "blender/war-machine.blend",
	}
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(target, "manifest.json"), append(raw, '\n'), 0o644); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "deploy: safe local bundle ready at %s\n", target)
	return nil
}

func runDev(args []string, stdout, stderr io.Writer) error {
	flags := flag.NewFlagSet("dev", flag.ContinueOnError)
	flags.SetOutput(stderr)
	host := flags.String("listen-host", "127.0.0.1", "Vite listen host")
	port := flags.Int("port", 5192, "Vite listen port")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("dev accepts no positional arguments")
	}
	root, err := projectRoot()
	if err != nil {
		return err
	}
	if !dirExists(filepath.Join(root, "ui", "node_modules")) {
		fmt.Fprintln(stdout, "dev: installing UI dependencies")
		if err := runExternal(root, stdout, stderr, "npm", "--prefix", "ui", "install"); err != nil {
			return err
		}
	}
	url := fmt.Sprintf("http://%s:%d/buildrobots/v1/", *host, *port)
	fmt.Fprintf(stdout, "dev: %s\n", url)
	fmt.Fprintln(stdout, "dev: tests are pending; use the Start tests button to run them")
	return runExternal(root, stdout, stderr, "npm", "--prefix", "ui", "run", "dev", "--", "--host", *host, "--port", strconv.Itoa(*port))
}

func validateTestlist(document testlistDocument) error {
	var problems []string
	seen := map[string]int{}
	timestampFields := []string{"timestamp", "test_first", "code_to_pass", "refactor", "end_to_end_test", "update_docs"}
	for index, row := range document.Rows {
		number := index + 1
		title, titleOK := stringField(row, "title")
		if !titleOK || title == "" {
			problems = append(problems, fmt.Sprintf("row %d title must be a non-empty string", number))
		} else if first, exists := seen[title]; exists {
			problems = append(problems, fmt.Sprintf("row %d title %q duplicates row %d", number, title, first))
		} else {
			seen[title] = number
		}
		for _, field := range []string{"group", "command"} {
			if value, ok := stringField(row, field); !ok || value == "" {
				problems = append(problems, fmt.Sprintf("row %d %s must be a non-empty string", number, field))
			}
		}
		for _, field := range timestampFields {
			value, ok := stringField(row, field)
			if !ok || !noneOrISOTimestamp(value) {
				problems = append(problems, fmt.Sprintf("row %d %s must be \"none\" or an ISO timestamp", number, field))
			}
		}
		elapsed, ok := secondsField(row, "elapsed")
		if !ok || elapsed < 0 || math.IsInf(elapsed, 0) || math.IsNaN(elapsed) {
			problems = append(problems, fmt.Sprintf("row %d elapsed must be non-negative seconds", number))
		}
	}
	if len(problems) > 0 {
		return fmt.Errorf("test.json validation failed:\n%s", strings.Join(problems, "\n"))
	}
	return nil
}

func readTestlistDocument(root string) (testlistDocument, error) {
	path := filepath.Join(root, "test.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		return testlistDocument{}, err
	}
	var rootValue any
	if err := json.Unmarshal(raw, &rootValue); err != nil {
		return testlistDocument{}, fmt.Errorf("parse test.json: %w", err)
	}
	document := testlistDocument{Path: path, Root: rootValue}
	switch value := rootValue.(type) {
	case []any:
		document.Tests = value
	case map[string]any:
		tests, ok := value["tests"].([]any)
		if !ok {
			return testlistDocument{}, errors.New("test.json object must contain a tests array")
		}
		document.Tests = tests
	default:
		return testlistDocument{}, errors.New("test.json must be an array or an object with a tests array")
	}
	for index, value := range document.Tests {
		row, ok := value.(map[string]any)
		if !ok {
			return testlistDocument{}, fmt.Errorf("test.json row %d must be an object", index+1)
		}
		document.Rows = append(document.Rows, row)
	}
	return document, nil
}

func markTestsPending(root string, selected []testlistRunRow) error {
	titles := map[string]bool{}
	for _, row := range selected {
		titles[row.Title] = true
	}
	document, err := readTestlistDocument(root)
	if err != nil {
		return err
	}
	for _, row := range document.Rows {
		title, _ := stringField(row, "title")
		if titles[title] {
			row["timestamp"] = "none"
			row["status"] = "pending"
			row["elapsed"] = "0"
			row["output"] = ""
			row["test-id"] = ""
		}
	}
	return writeTestlistDocument(document)
}

func updateTestLifecycle(root, title, status string, started time.Time, elapsed float64) error {
	return updateTestResult(root, title, status, started, elapsed, "")
}

func updateTestResult(root, title, status string, started time.Time, elapsed float64, output string) error {
	document, err := readTestlistDocument(root)
	if err != nil {
		return err
	}
	for _, row := range document.Rows {
		rowTitle, _ := stringField(row, "title")
		if rowTitle == title {
			row["timestamp"] = started.Format(time.RFC3339Nano)
			row["status"] = status
			row["elapsed"] = fmt.Sprintf("%.3f", elapsed)
			row["output"] = output
			return writeTestlistDocument(document)
		}
	}
	return fmt.Errorf("testlist row %q disappeared", title)
}

func writeTestlistDocument(document testlistDocument) error {
	raw, err := json.MarshalIndent(document.Root, "", "  ")
	if err != nil {
		return err
	}
	temp := document.Path + ".tmp"
	if err := os.WriteFile(temp, append(raw, '\n'), 0o644); err != nil {
		return err
	}
	// Windows readers and antivirus scanners can briefly deny replacement of
	// an open file. Keep the update atomic and retry only that transient error.
	for attempt := 0; ; attempt++ {
		err := os.Rename(temp, document.Path)
		if runtime.GOOS != "windows" || !errors.Is(err, os.ErrPermission) || attempt >= 19 {
			return err
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func appendTestLog(root string, row testlistRunRow, status string, started time.Time, elapsed float64, runErr error, output io.Writer) error {
	notes := "passed"
	if status == "running" {
		notes = "started"
	}
	if runErr != nil {
		notes = runErr.Error()
	}
	record := map[string]any{
		"test-id":           row.TestID,
		"iso_timestamp":     time.Now().UTC().Format(time.RFC3339Nano),
		"type":              status,
		"title":             row.Title,
		"timestamp":         started.Format(time.RFC3339Nano),
		"status":            status,
		"elapsed":           fmt.Sprintf("%.3f", elapsed),
		"command":           row.Command,
		"artifact":          "logs/" + row.TestID + ".log",
		"regression_metric": "testlist_command",
		"notes":             notes,
	}
	raw, err := json.Marshal(record)
	if err != nil {
		return err
	}
	line := append(raw, '\n')
	file, err := os.OpenFile(filepath.Join(root, "test.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	if _, err := file.Write(line); err != nil {
		_ = file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	_, err = output.Write(line)
	return err
}

func stringField(row map[string]any, field string) (string, bool) {
	value, ok := row[field].(string)
	return strings.TrimSpace(value), ok
}

func secondsField(row map[string]any, field string) (float64, bool) {
	switch value := row[field].(type) {
	case string:
		seconds, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
		return seconds, err == nil
	case float64:
		return value, true
	default:
		return 0, false
	}
}

func noneOrISOTimestamp(value string) bool {
	if value == "none" {
		return true
	}
	_, err := time.Parse(time.RFC3339Nano, value)
	return err == nil
}

func runTour(args []string, stdout, stderr io.Writer) error {
	root, err := projectRoot()
	if err != nil {
		return err
	}
	scriptArgs := append([]string{filepath.Join("scripts", "live-tour.mjs")}, args...)
	return runExternalCommand(root, stdout, stderr, "node", scriptArgs...)
}

func runRenderTest(args []string, stdout, stderr io.Writer) error {
	root, err := projectRoot()
	if err != nil {
		return err
	}
	scriptArgs := append([]string{filepath.Join("scripts", "render-live-test.mjs")}, args...)
	return runExternalCommand(root, stdout, stderr, "node", scriptArgs...)
}

func runRenderWorker(args []string, stdout, stderr io.Writer) error {
	root, err := projectRoot()
	if err != nil {
		return err
	}
	scriptArgs := append([]string{filepath.Join("scripts", "render-worker.mjs")}, args...)
	return runExternalCommand(root, stdout, stderr, "node", scriptArgs...)
}

func runExternal(dir string, stdout, stderr io.Writer, name string, args ...string) error {
	if filepath.Base(name) == name {
		if _, err := exec.LookPath(name); err != nil {
			return fmt.Errorf("%s not found on PATH", name)
		}
	}
	command := exec.Command(name, args...)
	command.Dir = dir
	command.Stdout = stdout
	command.Stderr = stderr
	command.Stdin = os.Stdin
	if err := command.Run(); err != nil {
		return fmt.Errorf("%s %s: %w", name, strings.Join(args, " "), err)
	}
	return nil
}

func shellCommand(command string) (string, []string) {
	if runtime.GOOS == "windows" {
		return "cmd", []string{"/C", command}
	}
	return "sh", []string{"-c", command}
}

func testCommand(command string) (string, []string, error) {
	// Exact Go test selectors in the inventory contain no spaces. Execute them
	// directly: cmd.exe and Go's Windows argument escaping disagree on quotes.
	if strings.HasPrefix(command, "go test . ") {
		args := strings.Fields(strings.TrimPrefix(command, "go "))
		for index := range args {
			args[index] = strings.Trim(args[index], "\"'")
		}
		return "go", args, nil
	}
	// These inventory rows need the same verified Python used by lint, rather
	// than a python3 alias that may open the Microsoft Store on Windows.
	if strings.HasPrefix(command, "python3 -m unittest ") {
		python, err := pythonExecutable()
		return python, strings.Fields(strings.TrimPrefix(command, "python3 ")), err
	}
	name, args := shellCommand(command)
	return name, args, nil
}

func pythonExecutable() (string, error) {
	candidates := []string{"python3", "python"}
	if runtime.GOOS == "windows" {
		if local := os.Getenv("LOCALAPPDATA"); local != "" {
			installed, _ := filepath.Glob(filepath.Join(local, "Programs", "Python", "Python*", "python.exe"))
			candidates = append(candidates, installed...)
		}
	}
	for _, candidate := range candidates {
		path, err := exec.LookPath(candidate)
		if err != nil {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		err = exec.CommandContext(ctx, path, "-c", "import sys; sys.exit(0 if sys.version_info.major == 3 else 1)").Run()
		cancel()
		if err == nil {
			return path, nil
		}
	}
	return "", errors.New("working Python 3 not found on PATH (Windows Store shortcuts are not interpreters)")
}

func prepareToolPath() error {
	if _, err := exec.LookPath("cargo"); err == nil {
		return nil
	}
	cargoHome := os.Getenv("CARGO_HOME")
	if cargoHome == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil
		}
		cargoHome = filepath.Join(home, ".cargo")
	}
	bin := filepath.Join(cargoHome, "bin")
	name := "cargo"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	if fileExists(filepath.Join(bin, name)) {
		return os.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	}
	return nil
}

func projectRoot() (string, error) {
	wd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	for dir := wd; ; dir = filepath.Dir(dir) {
		if fileExists(filepath.Join(dir, "go.mod")) &&
			fileExists(filepath.Join(dir, "test.json")) &&
			fileExists(filepath.Join(dir, "ui", "package.json")) {
			return dir, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", fmt.Errorf("could not find buildrobots/v1 root from %s", wd)
		}
	}
}

func removeGeneratedPath(root, path string, stdout io.Writer) error {
	relative, err := filepath.Rel(root, path)
	if err != nil || relative == "." || relative == ".." || strings.HasPrefix(relative, ".."+string(os.PathSeparator)) {
		return fmt.Errorf("refusing to remove path outside template root: %s", path)
	}
	if err := os.RemoveAll(path); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "clean: removed %s\n", path)
	return nil
}

func copyDir(source, target string) error {
	return filepath.WalkDir(source, func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		relative, err := filepath.Rel(source, path)
		if err != nil {
			return err
		}
		destination := filepath.Join(target, relative)
		if entry.IsDir() {
			return os.MkdirAll(destination, 0o755)
		}
		return copyFile(path, destination)
	})
}

func copyFile(source, target string) error {
	input, err := os.Open(source)
	if err != nil {
		return err
	}
	defer input.Close()
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	output, err := os.OpenFile(target, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(output, input); err != nil {
		_ = output.Close()
		return err
	}
	return output.Close()
}

func binaryName() string {
	if runtime.GOOS == "windows" {
		return "buildrobots-v1.exe"
	}
	return "buildrobots-v1"
}

func rustBinaryName() string {
	if runtime.GOOS == "windows" {
		return "buildrobots_math.exe"
	}
	return "buildrobots_math"
}

func fileExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func dirExists(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.IsDir()
}

func isHelp(value string) bool {
	return value == "help" || value == "-h" || value == "--help"
}

func main() {
	os.Exit(Run(os.Args[1:], os.Stdout, os.Stderr))
}
