package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"testing"
)

type fakeTransport func(*http.Request) (*http.Response, error)

func (f fakeTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
func TestStream(t *testing.T) {
	old := client
	defer func() { client = old }()
	client = &http.Client{Transport: fakeTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.String() != "http://127.0.0.1:3425/v1/chat/completions" || r.Method != "POST" {
			t.Fatal(r.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(": heartbeat\r\n" + `data: {"choices":[{"delta":{"role":"assistant"}}]}

data: {"choices":[{"delta":{"content":"你"}}]}

data: {"choices":[{"delta":{"content":"好"}}]}

data: [DONE]
`))}, nil
	})}
	var parts []string
	got, e := stream(context.Background(), `{"model":"demo","stream":true,"messages":[{"role":"user","content":"hi"}]}`, func(s string) { parts = append(parts, s) })
	if e != nil || got != "你好" || len(parts) != 2 {
		t.Fatal(got, e, parts)
	}
}
func TestInterrupted(t *testing.T) {
	for _, s := range []string{"", "data: [DONE]", "data: {}", "data: bad", `data: {"error":"err"}`} {
		if _, e := readSSE(strings.NewReader(s), func(string) {}); e == nil {
			t.Fatal(s)
		}
	}
}
func TestCancel(t *testing.T) {
	old := client
	defer func() { client = old }()
	client = &http.Client{Transport: fakeTransport(func(r *http.Request) (*http.Response, error) { return nil, r.Context().Err() })}
	ctx, stop := context.WithCancel(context.Background())
	stop()
	_, e := call(ctx, "/models", "")
	if !errors.Is(e, context.Canceled) {
		t.Fatal(e)
	}
}
func TestStore(t *testing.T) {
	root := t.TempDir()
	s, e := openStorage(root)
	if e != nil {
		t.Fatal(e)
	}
	raw := `{"version":5,"logs":[[[-1,"hello",["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="]]]],"rooms":[{"log":[[0,"你好",[]]]}]}`
	if e = s.save(raw); e != nil {
		t.Fatal(e)
	}
	s.db.Close()
	s, e = openStorage(root)
	if e != nil {
		t.Fatal(e)
	}
	defer s.db.Close()
	if e = s.save(`{"version":5,"logs":[[[]]],"rooms":[]}`); e == nil {
		t.Fatal("invalid message accepted")
	}
	got, e := s.load()
	if e != nil || !json.Valid([]byte(got)) || !strings.Contains(got, "你好") || !strings.Contains(got, "data:image/png;base64,iVBOR") {
		t.Fatal(got, e)
	}
	if e = s.save(`{"version":5,"logs":[],"rooms":[]}`); e != nil {
		t.Fatal(e)
	}
	if files, e := os.ReadDir(s.dir); e != nil || len(files) > 0 {
		t.Fatal(files, e)
	}
}
