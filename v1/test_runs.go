package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"time"
)

type testRunRecord struct {
	TestID      string `json:"test-id"`
	Title       string `json:"title"`
	Command     string `json:"command"`
	Status      string `json:"status"`
	Timestamp   string `json:"timestamp"`
	Elapsed     string `json:"elapsed"`
	Group       string `json:"group,omitempty"`
	Description string `json:"description,omitempty"`
	Notes       string `json:"notes,omitempty"`
	Artifact    string `json:"artifact"`
	CompletedAt string `json:"completed_at,omitempty"`
}

func beginTestRun(root string, row testlistRunRow, started time.Time) (testRunRecord, *os.File, error) {
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return testRunRecord{}, nil, err
	}
	run := testRunRecord{TestID: hex.EncodeToString(random[:]), Title: row.Title, Command: row.Command,
		Status: "running", Timestamp: started.Format(time.RFC3339Nano), Elapsed: "0"}
	if err := os.MkdirAll(filepath.Join(root, "logs"), 0o755); err != nil {
		return run, nil, err
	}
	log, err := os.OpenFile(filepath.Join(root, "logs", run.TestID+".log"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return run, nil, err
	}
	document, err := readTestlistDocument(root)
	if err == nil {
		found := false
		for _, item := range document.Rows {
			if item["title"] == row.Title {
				run.Group, _ = stringField(item, "group")
				run.Description, _ = stringField(item, "reasoning")
				run.Notes, _ = stringField(item, "notes")
				run.Artifact = "logs/" + run.TestID + ".log"
				item["test-id"], item["status"], item["timestamp"], item["elapsed"] = run.TestID, run.Status, run.Timestamp, run.Elapsed
				item["artifact"], item["output"] = "logs/"+run.TestID+".log", ""
				found = true
			}
		}
		if !found {
			err = fmt.Errorf("testlist row %q disappeared", row.Title)
		} else {
			err = writeTestRun(root, run)
			if err == nil {
				err = writeTestlistDocument(document)
			}
		}
	}
	if err != nil {
		_ = log.Close()
		return run, nil, err
	}
	return run, log, nil
}

func writeTestRun(root string, run testRunRecord) error {
	raw, err := json.MarshalIndent(run, "", "  ")
	if err != nil {
		return err
	}
	path := filepath.Join(root, "logs", run.TestID+".json")
	if err := os.WriteFile(path+".tmp", append(raw, '\n'), 0o600); err != nil {
		return err
	}
	for attempt := 0; ; attempt++ {
		err := os.Rename(path+".tmp", path)
		if runtime.GOOS != "windows" || !errors.Is(err, os.ErrPermission) || attempt >= 19 {
			return err
		}
		time.Sleep(25 * time.Millisecond)
	}
}
