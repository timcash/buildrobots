package logs

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

// TimestampLayout formats timestamps with millisecond precision and timezone offset.
const TimestampLayout = "2006-01-02T15:04:05.000Z07:00"

// LineRegexp validates the template3 CLI log line format:
// timestamp level file:line message
var LineRegexp = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:Z|[+-]\d{2}:\d{2}) (DEBUG|INFO|WARN|ERROR) [A-Za-z0-9_.-]+:\d+ .+$`)

// Level represents a log severity level.
type Level int

const (
	LevelDebug Level = iota
	LevelInfo
	LevelWarn
	LevelError
)

// String returns the uppercase level name.
func (l Level) String() string {
	switch l {
	case LevelDebug:
		return "DEBUG"
	case LevelInfo:
		return "INFO"
	case LevelWarn:
		return "WARN"
	case LevelError:
		return "ERROR"
	default:
		return "INFO"
	}
}

// ParseLevel parses a case-insensitive level string.
func ParseLevel(raw string) Level {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "DEBUG":
		return LevelDebug
	case "WARN", "WARNING":
		return LevelWarn
	case "ERROR":
		return LevelError
	default:
		return LevelInfo
	}
}

// Logger writes formatted lines to an io.Writer in the exact template3 format.
type Logger struct {
	mu       sync.Mutex
	out      io.Writer
	minLevel Level
	now      func() time.Time
}

// New creates a Logger writing to out at INFO level by default.
func New(out io.Writer) *Logger {
	if out == nil {
		out = io.Discard
	}
	return &Logger{
		out:      out,
		minLevel: LevelInfo,
		now:      time.Now,
	}
}

// NewWithLevel creates a Logger with the specified minimum level.
func NewWithLevel(out io.Writer, minLevel Level) *Logger {
	l := New(out)
	l.minLevel = minLevel
	return l
}

// SetNow overrides the clock function for deterministic tests.
func (l *Logger) SetNow(fn func() time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if fn == nil {
		l.now = time.Now
		return
	}
	l.now = fn
}

// SetLevel updates the minimum emitted level.
func (l *Logger) SetLevel(minLevel Level) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.minLevel = minLevel
}

// Debug emits a DEBUG line.
func (l *Logger) Debug(format string, args ...any) {
	l.logf(2, LevelDebug, format, args...)
}

// Info emits an INFO line.
func (l *Logger) Info(format string, args ...any) {
	l.logf(2, LevelInfo, format, args...)
}

// Warn emits a WARN line.
func (l *Logger) Warn(format string, args ...any) {
	l.logf(2, LevelWarn, format, args...)
}

// Error emits an ERROR line.
func (l *Logger) Error(format string, args ...any) {
	l.logf(2, LevelError, format, args...)
}

// LogLines emits each non-empty line of text as an individual formatted log line.
func (l *Logger) LogLines(level Level, text string) {
	for _, line := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		l.logf(2, level, "%s", trimmed)
	}
}

func (l *Logger) logf(skip int, level Level, format string, args ...any) {
	if l == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if level < l.minLevel {
		return
	}
	file := "unknown.go"
	line := 0
	if _, f, ln, ok := runtime.Caller(skip); ok {
		file = filepath.Base(f)
		line = ln
	}
	msg := fmt.Sprintf(format, args...)
	msg = strings.ReplaceAll(msg, "\r\n", " ")
	msg = strings.ReplaceAll(msg, "\n", " ")
	msg = strings.TrimSpace(msg)
	if msg == "" {
		msg = "-"
	}
	ts := l.now().Format(TimestampLayout)
	_, _ = fmt.Fprintf(l.out, "%s %s %s:%d %s\n", ts, level.String(), file, line, msg)
}

// RunLog tees a Logger to both a file under logs/ and an optional mirror writer.
type RunLog struct {
	Path   string
	Logger *Logger
	file   *os.File
}

// OpenRunLog creates a timestamped log file under <root>/logs/.
func OpenRunLog(root, prefix string, mirror io.Writer) (*RunLog, error) {
	return OpenRunLogInDir(filepath.Join(root, "logs"), prefix, mirror)
}

// OpenRunLogInDir creates a timestamped log file inside logsDir.
func OpenRunLogInDir(logsDir, prefix string, mirror io.Writer) (*RunLog, error) {
	if err := os.MkdirAll(logsDir, 0o755); err != nil {
		return nil, fmt.Errorf("create logs dir %s: %w", logsDir, err)
	}
	cleanPrefix := strings.TrimSpace(prefix)
	if cleanPrefix == "" {
		cleanPrefix = "run"
	}
	name := fmt.Sprintf("%s-%s.log", cleanPrefix, time.Now().UTC().Format("20060102-150405.000Z"))
	fullPath := filepath.Join(logsDir, name)
	f, err := os.OpenFile(fullPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, fmt.Errorf("open log file %s: %w", fullPath, err)
	}
	var out io.Writer = f
	if mirror != nil {
		out = io.MultiWriter(mirror, f)
	}
	return &RunLog{
		Path:   fullPath,
		Logger: New(out),
		file:   f,
	}, nil
}

// Close flushes and closes the underlying log file.
func (r *RunLog) Close() error {
	if r == nil || r.file == nil {
		return nil
	}
	err := r.file.Close()
	r.file = nil
	return err
}
