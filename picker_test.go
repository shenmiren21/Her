package main

import (
	"context"
	"encoding/json"
	wr "github.com/wailsapp/wails/v2/pkg/runtime"
	"os"
	"path/filepath"
	"testing"
)

func TestPickerCancel(t *testing.T) {
	for _, c := range []struct {
		paths []string
		err   error
	}{{nil, nil}, {[]string{}, nil}, {[]string{""}, nil}, {nil, context.Canceled}} {
		images, err := chooseScreenshots(context.Background(), func(context.Context, wr.OpenDialogOptions) ([]string, error) { return c.paths, c.err })
		out, _ := json.Marshal(images)
		if err != nil || string(out) != "[]" {
			t.Fatal(string(out), err)
		}
	}
}
func TestPickerBatch(t *testing.T) {
	file := filepath.Join(t.TempDir(), "截图.png")
	if err := os.WriteFile(file, []byte("\x89PNG\r\n\x1a\n"), 0600); err != nil {
		t.Fatal(err)
	}
	selectFiles := func(context.Context, wr.OpenDialogOptions) ([]string, error) { return []string{file, file}, nil }
	images, err := chooseScreenshots(context.Background(), selectFiles)
	if err != nil || len(images) != 2 || images[0] != "data:image/png;base64,iVBORw0KGgo=" {
		t.Fatal(err, images)
	}
	if err = os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if _, err = chooseScreenshots(context.Background(), selectFiles); err == nil {
		t.Fatal("missing file accepted")
	}
}
