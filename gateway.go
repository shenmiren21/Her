package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

const endpoint = "http://127.0.0.1:3425/v1"

var client = &http.Client{Transport: &http.Transport{Proxy: nil}, Timeout: 5 * time.Minute, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func call(ctx context.Context, path, raw string) (io.ReadCloser, error) {
	method := "GET"
	if raw != "" {
		method = "POST"
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint+path, strings.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	if raw != "" {
		req.Header.Set("Accept", "text/event-stream")
	}
	if key := os.Getenv("MAGPIE_API_KEY"); key != "" {
		req.Header.Set("Authorization", "Bearer "+key)
	}
	res, err := client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("无法连接本机 Magpie，请检查 3425 端口")
	}
	if res.StatusCode != 200 {
		res.Body.Close()
		return nil, fmt.Errorf("Magpie HTTP %d", res.StatusCode)
	}
	return res.Body, nil
}
func models(ctx context.Context) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	r, e := call(ctx, "/models", "")
	if e != nil {
		return nil, e
	}
	defer r.Close()
	var d struct{ Data []struct{ ID string } }
	if json.NewDecoder(io.LimitReader(r, 2<<20)).Decode(&d) != nil {
		return nil, errors.New("模型列表格式错误")
	}
	out := []string{}
	for _, m := range d.Data {
		if m.ID != "" {
			out = append(out, m.ID)
		}
	}
	return out, nil
}
func stream(ctx context.Context, raw string, push func(string)) (string, error) {
	var q struct {
		Model    string
		Stream   bool
		Messages []json.RawMessage
	}
	if json.Unmarshal([]byte(raw), &q) != nil || !q.Stream || q.Model == "" || len(q.Messages) == 0 {
		return "", errors.New("请先选择模型并输入消息")
	}
	r, e := call(ctx, "/chat/completions", raw)
	if e != nil {
		return "", e
	}
	defer r.Close()
	return readSSE(r, push)
}
func readSSE(r io.Reader, push func(string)) (string, error) {
	scan := bufio.NewScanner(r)
	scan.Buffer(make([]byte, 4096), 4<<20)
	var out strings.Builder
	for scan.Scan() {
		line := scan.Text()
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		s := strings.TrimSpace(line[5:])
		if s == "" {
			continue
		}
		if s == "[DONE]" {
			if out.Len() == 0 {
				return "", errors.New("模型未返回正文")
			}
			return out.String(), nil
		}
		var data struct {
			Error   any
			Choices []struct{ Delta struct{ Content string } }
		}
		if json.Unmarshal([]byte(s), &data) != nil || data.Error != nil {
			return "", errors.New("Magpie 返回异常数据")
		}
		if len(data.Choices) > 0 {
			if str := data.Choices[0].Delta.Content; str != "" {
				out.WriteString(str)
				push(str)
			}
		}
	}
	if scan.Err() != nil {
		return "", scan.Err()
	}
	return "", errors.New("流式响应意外中断")
}
