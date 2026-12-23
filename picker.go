package main

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"os"

	wr "github.com/wailsapp/wails/v2/pkg/runtime"
)

// PickScreenshots opens the desktop dialog directly. Only an empty list crosses
// the binding on cancel; no paths, chat state or database writes are involved.
func (a *App) PickScreenshots() ([]string, error) {
	if !a.picking.CompareAndSwap(false, true) {
		return []string{}, nil
	}
	defer a.picking.Store(false)
	return chooseScreenshots(a.ctx, wr.OpenMultipleFilesDialog)
}

func chooseScreenshots(ctx context.Context, open func(context.Context, wr.OpenDialogOptions) ([]string, error)) ([]string, error) {
	paths, err := open(ctx, wr.OpenDialogOptions{
		Title:   "选择聊天截图",
		Filters: []wr.FileFilter{{DisplayName: "图片", Pattern: "*.png;*.jpg;*.jpeg;*.webp;*.gif"}},
	})
	if errors.Is(err, context.Canceled) {
		return []string{}, nil
	}
	if err != nil {
		return nil, errors.New("无法打开选图窗口，请重试")
	}
	images := make([]string, 0, len(paths))
	// Bound peak memory while transferring a complete selection through WebView.
	remaining := 64 << 20
	for _, path := range paths {
		if path == "" {
			continue
		}
		data, err := readScreenshot(path)
		if err != nil {
			return nil, err
		}
		remaining -= len(data)
		if remaining < 0 {
			return nil, errors.New("单次选择超过 64 MiB，请分批添加")
		}
		mime := http.DetectContentType(data)
		switch mime {
		case "image/png", "image/jpeg", "image/webp", "image/gif":
		default:
			return nil, errors.New("请选择 PNG、JPEG、WebP 或 GIF 图片")
		}
		images = append(images, "data:"+mime+";base64,"+base64.StdEncoding.EncodeToString(data))
	}
	return images, nil
}

func readScreenshot(path string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, errors.New("无法打开截图，请重新选择")
	}
	defer f.Close()
	const limit = 16 << 20
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, errors.New("无法读取截图，请重新选择")
	}
	if len(data) > limit {
		return nil, errors.New("单张截图超过 16 MiB")
	}
	return data, nil
}
