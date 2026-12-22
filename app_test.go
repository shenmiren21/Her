package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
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
	if e != nil || !json.Valid([]byte(got)) || !strings.Contains(got, "你好") || !strings.Contains(got, shotPrefix) || strings.Contains(got, "base64") {
		t.Fatal(got, e)
	}
	files, _ := os.ReadDir(s.dir)
	if len(files) != 1 {
		t.Fatal(files)
	}
	path := shotPrefix + files[0].Name()
	for _, url := range []string{path, shotPrefix + "../her.db", shotPrefix + "bad"} {
		w := httptest.NewRecorder()
		s.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
		if url == path {
			if w.Code != 200 || w.Header().Get("Content-Type") != "image/png" || w.Body.Len() == 0 {
				t.Fatal(w)
			}
		} else if w.Code != 404 {
			t.Fatal(url)
		}
	}
	if e = s.save(got); e != nil {
		t.Fatal(e)
	}
	if e = os.Rename(s.dir, s.dir+"-missing"); e != nil {
		t.Fatal(e)
	}
	if loaded, err := s.load(); err != nil || loaded != got {
		t.Fatal(err)
	}
	if e = os.Rename(s.dir+"-missing", s.dir); e != nil {
		t.Fatal(e)
	}
	if e = s.save(`{"version":5,"logs":[],"rooms":[]}`); e != nil {
		t.Fatal(e)
	}
	if files, e := os.ReadDir(s.dir); e != nil || len(files) > 0 {
		t.Fatal(files, e)
	}
}

func TestTenThousand(t *testing.T) {
	s, e := openStorage(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	defer s.db.Close()
	changes := func() int {
		var n int
		if e := s.db.QueryRow("SELECT total_changes()").Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	save := func(n, want int) {
		raw := `{"version":5,"logs":[[` + strings.TrimSuffix(strings.Repeat(`[-1,"聊天",[]],`, n), ",") + `]],"rooms":[]}`
		before := changes()
		if err := s.save(raw); err != nil {
			t.Fatal(err)
		}
		if delta := changes() - before; delta != want+1 {
			t.Fatalf("changes %d, expected %d including metadata", delta, want+1)
		}
		got, err := s.load()
		if err != nil || strings.Count(got, "聊天") != n {
			t.Fatal(n, err)
		}
	}
	save(10000, 10000)
	save(10000, 0)
	save(10001, 1)
	save(9999, 2)
}

func TestStorageProbeIsolation(t *testing.T) {
	root := t.TempDir()
	s, err := openStorage(root)
	if err != nil {
		t.Fatal(err)
	}
	defer s.db.Close()
	if err = s.save(`{"version":5,"logs":[[[-1,"existing",[]]]],"rooms":[]}`); err != nil {
		t.Fatal(err)
	}
	before, err := s.load()
	if err != nil {
		t.Fatal(err)
	}
	a := &App{store: s}
	if err = a.StorageProbe(); err != nil {
		t.Fatal(err)
	}
	after, err := s.load()
	if err != nil || before != after {
		t.Fatal("probe changed user state", err)
	}
	files, err := os.ReadDir(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range files {
		if strings.HasPrefix(f.Name(), ".her-probe-") {
			t.Fatal(f.Name())
		}
	}
}
