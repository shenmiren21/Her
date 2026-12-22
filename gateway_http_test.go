package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestGatewayLoopback(t *testing.T) {
	t.Setenv("MAGPIE_API_KEY", "synthetic")
	old := client
	defer func() { client = old }()
	var concurrent atomic.Int32
	ready := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		if r.Header.Get("Authorization") != "Bearer synthetic" {
			t.Error("missing token")
		}
		if r.URL.Path == "/v1/models" && r.Method == "GET" {
			fmt.Fprint(w, `{"data":[{"id":"fixture"}]}`)
			return
		}
		if r.Header.Get("Accept") != "text/event-stream" {
			t.Error("missing stream header")
		}
		switch r.URL.Path {
		case "/v1/chat/completions":
			var payload struct{ Model string }
			json.Unmarshal(raw, &payload)
			if strings.HasPrefix(payload.Model, "probe-") {
				if concurrent.Add(1) == 3 {
					close(ready)
				}
				select {
				case <-ready:
				case <-r.Context().Done():
					return
				}
				fmt.Fprintf(w, "data: {\"choices\":[{\"delta\":{\"content\":%q}}]}\n\ndata: [DONE]\n\n", payload.Model)
				return
			}
			fmt.Fprintln(w, `data: {"choices":[{"delta":{"content":"测试"}}]}`)
			w.(http.Flusher).Flush()
			fmt.Fprint(w, "\ndata: [DONE]\n\n")
		case "/v1/moved":
			http.Redirect(w, r, "/v1/models", 302)
		case "/v1/wait":
			<-r.Context().Done()
		default:
			w.WriteHeader(401)
		}
	}))
	defer server.Close()
	tr := &http.Transport{DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		if addr != "127.0.0.1:3425" {
			t.Errorf("unexpected destination %s", addr)
		}
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	}}
	defer tr.CloseIdleConnections()
	copyClient := *old
	copyClient.Transport = tr
	client = &copyClient
	ctx := context.Background()
	ids, e := models(ctx)
	if e != nil || len(ids) != 1 || ids[0] != "fixture" {
		t.Fatal(ids, e)
	}
	got, e := stream(ctx, `{"model":"fixture","stream":true,"messages":[{"role":"user","content":"hi"}]}`, func(string) {})
	if e != nil || got != "测试" {
		t.Fatal(got, e)
	}
	for path, code := range map[string]string{"/moved": "302", "/unauthorized": "401"} {
		if _, e = call(ctx, path, "{}"); e == nil || !strings.Contains(e.Error(), code) {
			t.Fatal(e)
		}
	}
	parallel, stop := context.WithTimeout(ctx, 5*time.Second)
	defer stop()
	done := make(chan bool, 3)
	for _, name := range []string{"probe-A", "probe-B", "probe-C"} {
		go func() {
			var body string
			reply, e := stream(parallel, fmt.Sprintf(`{"model":%q,"stream":true,"messages":[{"role":"user","content":"test"}]}`, name), func(delta string) { body += delta })
			done <- e == nil && reply == name && body == name
		}()
	}
	for range 3 {
		if !<-done {
			t.Error("concurrent stream failed")
		}
	}
	timeout, cancel := context.WithTimeout(ctx, 150*time.Millisecond)
	defer cancel()
	if _, e = call(timeout, "/wait", "{}"); e != context.DeadlineExceeded {
		t.Fatal(e)
	}
}
