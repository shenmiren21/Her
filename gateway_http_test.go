package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestGatewayLoopback(t *testing.T) {
	t.Setenv("MAGPIE_API_KEY", "synthetic")
	old := client
	defer func() { client = old }()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.Copy(io.Discard, r.Body)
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
	timeout, cancel := context.WithTimeout(ctx, 150*time.Millisecond)
	defer cancel()
	if _, e = call(timeout, "/wait", "{}"); e != context.DeadlineExceeded {
		t.Fatal(e)
	}
}
