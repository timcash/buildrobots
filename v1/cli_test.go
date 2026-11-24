package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestRunHelpDocumentsActions(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := Run([]string{"help"}, &stdout, &stderr); code != 0 {
		t.Fatalf("Run(help) code = %d, stderr = %s", code, stderr.String())
	}
	for _, action := range []string{"install", "lint", "format", "build", "test", "clean", "deploy", "dev", "render-test"} {
		if !strings.Contains(stdout.String(), action) {
			t.Fatalf("help is missing %q:\n%s", action, stdout.String())
		}
	}
}

func TestRunRenderTestDispatchesLiveScript(t *testing.T) {
	root := newFixtureRoot(t)
	withWorkingDirectory(t, root)

	previous := runExternalCommand
	var gotName string
	var gotArgs []string
	runExternalCommand = func(_ string, _, _ io.Writer, name string, args ...string) error {
		gotName = name
		gotArgs = append([]string(nil), args...)
		return nil
	}
	t.Cleanup(func() { runExternalCommand = previous })

	var stdout, stderr bytes.Buffer
	if code := Run([]string{"render-test", "--port", "5195", "--auto-run"}, &stdout, &stderr); code != 0 {
		t.Fatalf("Run(render-test) code = %d, stderr = %s", code, stderr.String())
	}
	if gotName != "node" {
		t.Fatalf("render-test command = %q, want node", gotName)
	}
	wantScript := filepath.Join("scripts", "render-live-test.mjs")
	if len(gotArgs) != 4 || gotArgs[0] != wantScript || gotArgs[1] != "--port" || gotArgs[2] != "5195" || gotArgs[3] != "--auto-run" {
		t.Fatalf("render-test args = %#v, want [%q --port 5195 --auto-run]", gotArgs, wantScript)
	}
}

func TestRunRenderWorkerDispatchesPullWorker(t *testing.T) {
	root := newFixtureRoot(t)
	withWorkingDirectory(t, root)

	previous := runExternalCommand
	var gotName string
	var gotArgs []string
	runExternalCommand = func(_ string, _, _ io.Writer, name string, args ...string) error {
		gotName = name
		gotArgs = append([]string(nil), args...)
		return nil
	}
	t.Cleanup(func() { runExternalCommand = previous })

	var stdout, stderr bytes.Buffer
	if code := Run([]string{"render-worker", "--once", "--dry-run"}, &stdout, &stderr); code != 0 {
		t.Fatalf("Run(render-worker) code = %d, stderr = %s", code, stderr.String())
	}
	if gotName != "node" {
		t.Fatalf("render-worker command = %q, want node", gotName)
	}
	wantScript := filepath.Join("scripts", "render-worker.mjs")
	if len(gotArgs) != 3 || gotArgs[0] != wantScript || gotArgs[1] != "--once" || gotArgs[2] != "--dry-run" {
		t.Fatalf("render-worker args = %#v, want [%q --once --dry-run]", gotArgs, wantScript)
	}
}

func TestRunAcceptsVersionPrefix(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := Run([]string{"v1", "help"}, &stdout, &stderr); code != 0 {
		t.Fatalf("Run(v2 help) code = %d, stderr = %s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), "buildrobots v1") {
		t.Fatalf("help does not identify buildrobots v1:\n%s", stdout.String())
	}
}

func TestValidateTestlistRejectsDuplicateTitles(t *testing.T) {
	root := newFixtureRoot(t)
	writeFixture(t, filepath.Join(root, "test.json"), "["+fixtureRow("Duplicate", "true")+","+fixtureRow("Duplicate", "true")+"]\n")
	document, err := readTestlistDocument(root)
	if err != nil {
		t.Fatal(err)
	}
	err = validateTestlist(document)
	if err == nil || !strings.Contains(err.Error(), `title "Duplicate" duplicates row 1`) {
		t.Fatalf("validateTestlist error = %v, want duplicate-title error", err)
	}
}

func TestRunTestRunsRowsSequentiallyAndUpdatesLifecycle(t *testing.T) {
	root := newFixtureRoot(t)
	writeFixture(t, filepath.Join(root, "test.json"), "["+fixtureRow("01. First", "first-command")+","+fixtureRow("02. Second", "second-command")+"]\n")
	withWorkingDirectory(t, root)

	previous := runExternalCommand
	var calls []string
	runExternalCommand = func(_ string, _, _ io.Writer, name string, args ...string) error {
		calls = append(calls, strings.Join(append([]string{name}, args...), " "))
		rows := readFixtureRows(t, filepath.Join(root, "test.json"))
		current := len(calls) - 1
		if rows[current]["status"] != "running" {
			t.Fatalf("row %d status while running = %#v", current, rows[current]["status"])
		}
		if current == 1 && rows[0]["status"] != "pass" {
			t.Fatalf("first row should pass before second starts: %#v", rows[0])
		}
		time.Sleep(5 * time.Millisecond)
		return nil
	}
	t.Cleanup(func() { runExternalCommand = previous })

	var stdout, stderr bytes.Buffer
	if code := Run([]string{"test"}, &stdout, &stderr); code != 0 {
		t.Fatalf("Run(test) code = %d\nstdout:\n%s\nstderr:\n%s", code, stdout.String(), stderr.String())
	}
	if len(calls) != 2 {
		t.Fatalf("commands run = %d, want 2", len(calls))
	}
	for _, row := range readFixtureRows(t, filepath.Join(root, "test.json")) {
		if row["status"] != "pass" {
			t.Fatalf("final row status = %#v", row)
		}
		if row["timestamp"] == "none" || row["elapsed"] == "0" {
			t.Fatalf("lifecycle fields were not updated: %#v", row)
		}
	}
}

func TestRunCleanRemovesGeneratedState(t *testing.T) {
	root := newFixtureRoot(t)
	rowJSON := fixtureRow("01. Clean fixture", "true")
	rowJSON = strings.Replace(rowJSON, `"status":"pending"`, `"status":"pass"`, 1)
	rowJSON = strings.Replace(rowJSON, `"timestamp":"none"`, `"timestamp":"2026-01-01T00:00:00Z"`, 1)
	rowJSON = strings.Replace(rowJSON, `"elapsed":"0"`, `"elapsed":"1.25"`, 1)
	writeFixture(t, filepath.Join(root, "test.json"), "["+rowJSON+"]\n")
	for _, path := range []string{
		filepath.Join(root, "bin", "buildrobots-v1"),
		filepath.Join(root, "deploy", "local", "manifest.json"),
		filepath.Join(root, "rust", "target", "release", "buildrobots_math"),
		filepath.Join(root, "ui", "dist", "index.html"),
		filepath.Join(root, "ui", "node_modules", ".marker"),
		filepath.Join(root, "python", "__pycache__", "client.pyc"),
		filepath.Join(root, "logs", "01-clean-fixture.log"),
		filepath.Join(root, "test.log"),
	} {
		writeFixture(t, path, "generated\n")
	}
	withWorkingDirectory(t, root)

	var stdout, stderr bytes.Buffer
	if code := Run([]string{"clean"}, &stdout, &stderr); code != 0 {
		t.Fatalf("Run(clean) code = %d\nstdout:\n%s\nstderr:\n%s", code, stdout.String(), stderr.String())
	}
	for _, path := range []string{"bin", "deploy", filepath.Join("rust", "target"), filepath.Join("ui", "dist"), filepath.Join("ui", "node_modules"), filepath.Join("python", "__pycache__"), "test.log"} {
		if _, err := os.Stat(filepath.Join(root, path)); !os.IsNotExist(err) {
			t.Fatalf("generated path still exists: %s (err=%v)", path, err)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "test.json")); err != nil {
		t.Fatalf("clean removed test inventory: %v", err)
	}
	if log, err := os.ReadFile(filepath.Join(root, "logs", "01-clean-fixture.log")); err != nil || string(log) != "generated\n" {
		t.Fatalf("clean removed archived test logs: %v", err)
	}
	row := readFixtureRows(t, filepath.Join(root, "test.json"))[0]
	if row["status"] != "pending" || row["timestamp"] != "none" || row["elapsed"] != "0" {
		t.Fatalf("clean did not reset test lifecycle: %#v", row)
	}
}

func TestTemplateReadmeCommandsCovered(t *testing.T) {
	readme, err := os.ReadFile("README.md")
	if err != nil {
		t.Fatal(err)
	}
	rows := readFixtureRows(t, "test.json")
	for _, command := range readmeCommands(string(readme)) {
		covered := false
		for _, row := range rows {
			notes, _ := row["notes"].(string)
			if strings.Contains(notes, command) {
				covered = true
				break
			}
		}
		if !covered {
			t.Errorf("test.json notes do not cover README command %q", command)
		}
	}
}

func TestTemplateTestlistCoversEveryTestAndUsesUniqueTitles(t *testing.T) {
	document, err := readTestlistDocument(".")
	if err != nil {
		t.Fatal(err)
	}
	if err := validateTestlist(document); err != nil {
		t.Fatal(err)
	}
	commands := map[string]bool{}
	for _, row := range document.Rows {
		command, _ := stringField(row, "command")
		commands[command] = true
	}

	var required []string
	for _, name := range goTestNames(t) {
		required = append(required, "go test . -run \"^"+name+"$\" -count=1")
	}
	required = append(required,
		"npm --prefix ui test",
		"python3 -m unittest python.test_client.PythonClientTests",
		"cargo test --manifest-path rust/Cargo.toml",
		"python3 -m unittest python.test_interop.RustInteropTests",
	)
	for _, command := range required {
		if !commands[command] {
			t.Errorf("test.json is missing test command %q", command)
		}
	}
}

func TestUIDefaultsToTestListWithoutAutoRun(t *testing.T) {
	mainSource, err := os.ReadFile(filepath.Join("ui", "src", "main.ts"))
	if err != nil {
		t.Fatal(err)
	}
	viteSource, err := os.ReadFile(filepath.Join("ui", "vite.config.ts"))
	if err != nil {
		t.Fatal(err)
	}
	for _, marker := range []string{
		`data-testid="start-tests"`,
		`startButton?.addEventListener("click"`,
		`setInterval(() =>`,
		`statusLabel(test.status)`,
		`elapsedSeconds(test)`,
	} {
		if !strings.Contains(string(mainSource), marker) {
			t.Errorf("UI source is missing %q", marker)
		}
	}
	for _, marker := range []string{`pathname === "/api/tests"`, `pathname === "/api/tests/run"`, `"pending"`} {
		if !strings.Contains(string(viteSource), marker) {
			t.Errorf("Vite test API is missing %q", marker)
		}
	}
	if strings.Contains(string(mainSource), `void startAllTests();`) {
		t.Fatal("UI must not start tests while mounting")
	}
}

func TestCommandPortability(t *testing.T) {
	t.Run("empty Go selection fails", func(t *testing.T) {
		root := newFixtureRoot(t)
		command := `go test . -run "^MissingTest$" -count=1`
		writeFixture(t, filepath.Join(root, "test.json"), "["+fixtureRow("Empty selection", command)+"]\n")
		previous := runExternalCommand
		runExternalCommand = func(_ string, stdout, _ io.Writer, _ string, _ ...string) error {
			_, err := io.WriteString(stdout, "ok example.test [no tests to run]\n")
			return err
		}
		t.Cleanup(func() { runExternalCommand = previous })
		err := runTestlistRows(root, []testlistRunRow{{Title: "Empty selection", Command: command}}, io.Discard, io.Discard)
		if err == nil || !strings.Contains(err.Error(), "matched no tests") {
			t.Fatalf("empty Go selection should fail: %v", err)
		}
	})
	t.Run("Go filter actually selects a test", func(t *testing.T) {
		name, args, err := testCommand(`go test . -list "^TestRunHelpDocumentsActions$"`)
		if err != nil {
			t.Fatal(err)
		}
		output, err := exec.Command(name, args...).CombinedOutput()
		if err != nil || !strings.Contains(string(output), "TestRunHelpDocumentsActions\n") && !strings.Contains(string(output), "TestRunHelpDocumentsActions\r\n") {
			t.Fatalf("shell did not select the Go test: %v\n%s", err, output)
		}
	})
	t.Run("failure output is retained", func(t *testing.T) {
		root := newFixtureRoot(t)
		writeFixture(t, filepath.Join(root, "test.json"), "["+fixtureRow("Failure", "failing-command")+"]\n")
		previous := runExternalCommand
		runExternalCommand = func(_ string, stdout, stderr io.Writer, _ string, _ ...string) error {
			io.WriteString(stdout, "build started\n")
			io.WriteString(stderr, "missing dependency\n")
			return os.ErrNotExist
		}
		t.Cleanup(func() { runExternalCommand = previous })
		if err := runTestlistRows(root, []testlistRunRow{{Title: "Failure", Command: "failing-command"}}, io.Discard, io.Discard); err == nil {
			t.Fatal("failing command passed")
		}
		row := readFixtureRows(t, filepath.Join(root, "test.json"))[0]
		output, _ := row["output"].(string)
		if row["status"] != "fail" || !strings.Contains(output, "build started") || !strings.Contains(output, "missing dependency") {
			t.Fatalf("failure diagnostics were lost: %#v", row)
		}
	})
}

func TestBuildrobotsV1IsIndependentFromRepositoryModules(t *testing.T) {
	goMod, err := os.ReadFile("go.mod")
	if err != nil {
		t.Fatal(err)
	}
	goModText := string(goMod)
	modulePath := "github.com/advanced-metal-research/" + "buildrobots/v1"
	if !strings.Contains(goModText, "module "+modulePath) {
		t.Fatalf("unexpected nested module declaration:\n%s", goModText)
	}
	for _, directive := range []string{"require ", "replace ", "exclude "} {
		if strings.Contains(goModText, "\n"+directive) {
			t.Fatalf("go.mod must not contain a %s directive:\n%s", strings.TrimSpace(directive), goModText)
		}
	}

	skipDirectories := map[string]bool{
		"bin": true, "deploy": true, "dist": true, "node_modules": true, "target": true, "__pycache__": true,
	}
	sourceExtensions := map[string]bool{
		".go": true, ".js": true, ".mjs": true, ".py": true, ".rs": true, ".toml": true, ".ts": true,
	}
	err = filepath.WalkDir(".", func(path string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.IsDir() && path != "." && skipDirectories[entry.Name()] {
			return filepath.SkipDir
		}
		if entry.IsDir() || !sourceExtensions[filepath.Ext(path)] {
			return nil
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		text := string(raw)
		for _, forbidden := range []string{
			"github.com/gradient-industrial-robotics/" + "gradient-cli/",
			"template/" + "v1",
			"/" + "internal/",
		} {
			if strings.Contains(text, forbidden) {
				t.Errorf("%s reaches outside buildrobots/v1 via %q", path, forbidden)
			}
		}
		if filepath.Ext(path) != ".go" {
			return nil
		}
		file, err := parser.ParseFile(token.NewFileSet(), path, raw, parser.ImportsOnly)
		if err != nil {
			return err
		}
		for _, spec := range file.Imports {
			importPath, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				return err
			}
			first := strings.Split(importPath, "/")[0]
			if strings.Contains(first, ".") {
				t.Errorf("%s imports non-standard package %q", path, importPath)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	viteConfig, err := os.ReadFile(filepath.Join("ui", "vite.config.ts"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(viteConfig), "rosie.sh") || strings.Contains(string(viteConfig), "repoRoot") {
		t.Fatal("UI test runner must invoke the nested module, not reach up to the root wrapper")
	}
	for _, marker := range []string{`spawn("go", ["run", ".", "test"]`, "cwd: commandRoot"} {
		if !strings.Contains(string(viteConfig), marker) {
			t.Errorf("UI test runner is missing self-contained marker %q", marker)
		}
	}
}

func TestRunLogsKeepDistinctExecutionIDs(t *testing.T) {
	root := newFixtureRoot(t)
	row := testlistRunRow{Title: "Fixture", Command: "fixture-command"}
	writeFixture(t, filepath.Join(root, "test.json"), "["+fixtureRow(row.Title, row.Command)+"]\n")
	previous := runExternalCommand
	t.Cleanup(func() { runExternalCommand = previous })
	var ids []string
	runExternalCommand = func(_ string, stdout, stderr io.Writer, _ string, _ ...string) error {
		current := readFixtureRows(t, filepath.Join(root, "test.json"))[0]
		id, _ := current["test-id"].(string)
		if len(id) != 32 || current["status"] != "running" {
			t.Fatalf("missing running ID: %#v", current)
		}
		ids = append(ids, id)
		fmt.Fprintf(stdout, "execution %d output\n", len(ids))
		log, err := os.ReadFile(filepath.Join(root, "logs", id+".log"))
		if err != nil || !strings.Contains(string(log), "output") {
			t.Fatalf("running output was not streamed: %v %s", err, log)
		}
		if len(ids) == 2 {
			fmt.Fprintln(stderr, "second execution failed")
			return os.ErrNotExist
		}
		return nil
	}
	if err := runTestlistRows(root, []testlistRunRow{row}, io.Discard, io.Discard); err != nil {
		t.Fatal(err)
	}
	document, err := readTestlistDocument(root)
	if err != nil {
		t.Fatal(err)
	}
	document.Rows[0]["reasoning"] = "second description"
	document.Rows[0]["group"] = "Second"
	document.Rows[0]["notes"] = "second note"
	if err := writeTestlistDocument(document); err != nil {
		t.Fatal(err)
	}
	if err := runTestlistRows(root, []testlistRunRow{row}, io.Discard, io.Discard); err == nil {
		t.Fatal("expected second execution to fail")
	}
	if ids[0] == ids[1] {
		t.Fatal("rerun reused the first test-id")
	}
	for i, id := range ids {
		var record testRunRecord
		raw, err := os.ReadFile(filepath.Join(root, "logs", id+".json"))
		if err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(raw, &record); err != nil {
			t.Fatal(err)
		}
		want := []string{"pass", "fail"}[i]
		if record.TestID != id || record.Status != want {
			t.Fatalf("run metadata changed or was lost: %+v", record)
		}
		if record.Description != []string{"fixture row", "second description"}[i] || record.Group != []string{"Fixture", "Second"}[i] || record.CompletedAt == "" || record.Artifact != "logs/"+id+".log" {
			t.Fatalf("execution details were not snapshotted: %+v", record)
		}
		if i == 1 && record.Notes != "second note" {
			t.Fatalf("notes missing from execution details: %+v", record)
		}
		log, _ := os.ReadFile(filepath.Join(root, "logs", id+".log"))
		if !strings.Contains(string(log), fmt.Sprintf("execution %d output", i+1)) || (i == 0 && strings.Contains(string(log), "second execution")) {
			t.Fatalf("run log was overwritten or mixed: %s", log)
		}
	}
}

func newFixtureRoot(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	writeFixture(t, filepath.Join(root, "go.mod"), "module example.test/buildrobots/v1\n")
	writeFixture(t, filepath.Join(root, "ui", "package.json"), "{}\n")
	writeFixture(t, filepath.Join(root, "test.json"), "[]\n")
	writeFixture(t, filepath.Join(root, "python", "__init__.py"), "")
	return root
}

func fixtureRow(title, command string) string {
	row := map[string]any{
		"title":             title,
		"group":             "Fixture",
		"reasoning":         "fixture row",
		"command":           command,
		"timestamp":         "none",
		"status":            "pending",
		"test_first":        "none",
		"code_to_pass":      "none",
		"refactor":          "none",
		"end_to_end_test":   "none",
		"update_docs":       "none",
		"elapsed":           "0",
		"regression_metric": "testlist_command",
		"artifact":          "buildrobots/v1/test.log",
		"notes":             "",
	}
	raw, _ := json.Marshal(row)
	return string(raw)
}

func writeFixture(t *testing.T, path, contents string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
		t.Fatal(err)
	}
}

func withWorkingDirectory(t *testing.T, directory string) {
	t.Helper()
	previous, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chdir(directory); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := os.Chdir(previous); err != nil {
			t.Fatal(err)
		}
	})
}

func readFixtureRows(t *testing.T, path string) []map[string]any {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var rows []map[string]any
	if err := json.Unmarshal(raw, &rows); err != nil {
		t.Fatal(err)
	}
	return rows
}

func readmeCommands(readme string) []string {
	var commands []string
	for _, line := range strings.Split(readme, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "./rosie.sh buildrobots v1 ") {
			commands = append(commands, line)
		}
	}
	return commands
}

func goTestNames(t *testing.T) []string {
	t.Helper()
	file, err := parser.ParseFile(token.NewFileSet(), "cli_test.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, declaration := range file.Decls {
		function, ok := declaration.(*ast.FuncDecl)
		if ok && strings.HasPrefix(function.Name.Name, "Test") {
			names = append(names, function.Name.Name)
		}
	}
	sort.Strings(names)
	return names
}

func TestRunTestStreamsAndCapturesRowOutput(t *testing.T) {
	root := newFixtureRoot(t)
	title := "01. Streaming fixture"
	writeFixture(t, filepath.Join(root, "test.json"), "["+fixtureRow(title, "stream-command")+"]\n")
	withWorkingDirectory(t, root)

	previous := runExternalCommand
	runExternalCommand = func(_ string, stdout, stderr io.Writer, _ string, _ ...string) error {
		fmt.Fprintln(stdout, "command stdout")
		fmt.Fprintln(stderr, "command stderr")
		return nil
	}
	t.Cleanup(func() { runExternalCommand = previous })

	var stdout, stderr bytes.Buffer
	if code := Run([]string{"test"}, &stdout, &stderr); code != 0 {
		t.Fatalf("Run(test) code = %d\nstdout:\n%s\nstderr:\n%s", code, stdout.String(), stderr.String())
	}
	if stderr.Len() != 0 {
		t.Fatalf("test output should be merged onto stdout, got stderr:\n%s", stderr.String())
	}
	for _, marker := range []string{"test: " + title, "command stdout", "command stderr", `"status":"running"`, `"status":"pass"`} {
		if !strings.Contains(stdout.String(), marker) {
			t.Errorf("stdout is missing %q:\n%s", marker, stdout.String())
		}
	}

	rows := readFixtureRows(t, filepath.Join(root, "test.json"))
	if output, _ := rows[0]["output"].(string); !strings.Contains(output, "command stdout") || !strings.Contains(output, "command stderr") {
		t.Fatalf("inventory lost captured command output: %q", output)
	}
	artifact, _ := rows[0]["artifact"].(string)
	rowLog, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(artifact)))
	if err != nil {
		t.Fatal(err)
	}
	for _, marker := range []string{"command stdout", "command stderr", `"status":"running"`, `"status":"pass"`} {
		if !strings.Contains(string(rowLog), marker) {
			t.Errorf("row log is missing %q:\n%s", marker, rowLog)
		}
	}
	summary, err := os.ReadFile(filepath.Join(root, "test.log"))
	if err != nil {
		t.Fatal(err)
	}
	for _, marker := range []string{`"status":"running"`, `"status":"pass"`} {
		if !strings.Contains(string(summary), marker) {
			t.Errorf("structured summary is missing %q:\n%s", marker, summary)
		}
	}
}

func TestWarMachineBlenderSourceIsIncluded(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("blender", "model.json"))
	if err != nil {
		t.Fatal(err)
	}
	var model struct {
		File        string  `json:"file"`
		SHA256      string  `json:"sha256"`
		Controls    int     `json:"controls"`
		LoopSeconds float64 `json:"loop_seconds"`
		MIG         bool    `json:"includes_mig_head"`
	}
	if err := json.Unmarshal(raw, &model); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join("blender", model.File))
	if err != nil {
		t.Fatal(err)
	}
	// Blender 5 also saves native files as Zstandard frames.
	if !bytes.HasPrefix(data, []byte("BLENDER")) && !bytes.HasPrefix(data, []byte{0x28, 0xb5, 0x2f, 0xfd}) {
		t.Fatal("model is not a hydrated native Blender file")
	}
	sum := sha256.Sum256(data)
	if hex.EncodeToString(sum[:]) != model.SHA256 {
		t.Fatal("Blender source does not match the verified animation manifest")
	}
	if model.Controls != 38 || model.LoopSeconds < 92 || !model.MIG {
		t.Fatalf("missing animation or welding-head metadata: %+v", model)
	}
}
