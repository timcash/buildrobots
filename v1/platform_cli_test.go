package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPlatformCLIHelpAndDirectMainPushBlocked(t *testing.T) {
	var out, errBuf bytes.Buffer
	if code := Run([]string{"--help"}, &out, &errBuf); code != 0 {
		t.Fatalf("expected help exit 0, got %d (%s)", code, errBuf.String())
	}
	for _, verb := range []string{"auth", "admin", "code", "watch", "push", "promote", "rollback", "pull"} {
		if !strings.Contains(out.String(), verb) {
			t.Fatalf("help output missing verb %q", verb)
		}
	}

	out.Reset()
	errBuf.Reset()
	if code := Run([]string{"push", "direct-to-main"}, &out, &errBuf); code == 0 {
		t.Fatalf("expected push without --test to be rejected")
	}
	if !strings.Contains(errBuf.String(), "refusing direct push to MAIN") {
		t.Fatalf("unexpected error: %s", errBuf.String())
	}
}

func TestPlatformCLIAuthWhoamiAndPromote409(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-cli-token" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/api/auth/cli/whoami":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok": true, "email": "timcash@gmail.com", "isSuperuser": true,
			})
		case "/api/code/preview":
			if r.Method == http.MethodDelete {
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "discarded": true})
			}
		case "/api/code/rollback":
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "rev": 2})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	t.Setenv("BUILDROBOTS_CLI_TOKEN", "test-cli-token")

	var out, errBuf bytes.Buffer
	if code := Run([]string{"auth", "whoami", "--origin", srv.URL}, &out, &errBuf); code != 0 {
		t.Fatalf("auth whoami failed: %s", errBuf.String())
	}
	if !strings.Contains(out.String(), "timcash@gmail.com") {
		t.Fatalf("unexpected whoami output: %s", out.String())
	}

	out.Reset()
	errBuf.Reset()
	if code := Run([]string{"promote", "--discard", "--origin", srv.URL}, &out, &errBuf); code != 0 {
		t.Fatalf("promote --discard failed: %s", errBuf.String())
	}

	out.Reset()
	errBuf.Reset()
	if code := Run([]string{"rollback", "--rev", "2", "--origin", srv.URL}, &out, &errBuf); code != 0 {
		t.Fatalf("rollback failed: %s", errBuf.String())
	}
}
