package logs

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLoggerFormatAndLevels(t *testing.T) {
	var buf bytes.Buffer
	l := NewWithLevel(&buf, LevelInfo)
	fixed := time.Date(2026, 11, 29, 13, 50, 0, 123000000, time.UTC)
	l.SetNow(func() time.Time { return fixed })

	l.Debug("hidden debug message")
	l.Info("hello world")
	l.Warn("careful now")
	l.Error("something broke")

	lines := strings.Split(strings.TrimSpace(buf.String()), "\n")
	if len(lines) != 3 {
		t.Fatalf("expected 3 log lines, got %d: %q", len(lines), buf.String())
	}
	for _, line := range lines {
		if !LineRegexp.MatchString(line) {
			t.Fatalf("line did not match required format: %q", line)
		}
	}
	if !strings.Contains(lines[0], " INFO ") || !strings.Contains(lines[1], " WARN ") || !strings.Contains(lines[2], " ERROR ") {
		t.Fatalf("unexpected level ordering: %v", lines)
	}
}

func TestOpenRunLogWritesUnderLogsDir(t *testing.T) {
	tmp := t.TempDir()
	var stdout bytes.Buffer
	rl, err := OpenRunLog(tmp, "test", &stdout)
	if err != nil {
		t.Fatalf("OpenRunLog: %v", err)
	}
	rl.Logger.Info("recorded test line")
	if err := rl.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if !strings.HasPrefix(rl.Path, filepath.Join(tmp, "logs")) {
		t.Fatalf("expected log path under logs/, got %q", rl.Path)
	}
	raw, err := os.ReadFile(rl.Path)
	if err != nil {
		t.Fatalf("ReadFile(%q): %v", rl.Path, err)
	}
	if !strings.Contains(string(raw), "recorded test line") {
		t.Fatalf("log file missing line: %q", string(raw))
	}
	if !strings.Contains(stdout.String(), "recorded test line") {
		t.Fatalf("stdout mirror missing line: %q", stdout.String())
	}
}
