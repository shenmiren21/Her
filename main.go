package main

import (
	"context"
	"embed"
	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	wr "github.com/wailsapp/wails/v2/pkg/runtime"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"sync/atomic"
)

//go:embed web
var assets embed.FS

type App struct {
	picking atomic.Bool
	store   *storage
	ctx     context.Context
	mu      sync.Mutex
	jobs    map[string]context.CancelFunc
}

func (a *App) Load() (string, error) { return a.store.load() }
func (a *App) Save(data string) ([]string, error) {
	refs := []string{}
	if err := a.store.saveWithRefs(data, &refs); err != nil {
		return nil, err
	}
	return refs, nil
}
func (a *App) Models() ([]string, error) { return models(a.ctx) }
func (a *App) Cancel(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if stop := a.jobs[id]; stop != nil {
		stop()
	}
}
func (a *App) Chat(id, raw string) (string, error) {
	ctx, stop := context.WithCancel(a.ctx)
	a.mu.Lock()
	a.jobs[id] = stop
	a.mu.Unlock()
	defer func() { stop(); a.mu.Lock(); delete(a.jobs, id); a.mu.Unlock() }()
	return stream(ctx, raw, func(delta string) { wr.EventsEmit(a.ctx, "her:"+id, delta) })
}
func main() {
	base, err := os.UserConfigDir()
	if err != nil {
		log.Fatal(err)
	}
	if runtime.GOOS == "windows" && os.Getenv("LOCALAPPDATA") != "" {
		base = os.Getenv("LOCALAPPDATA")
	}
	db, err := openStorage(filepath.Join(base, "HER"))
	if err != nil {
		log.Fatal(err)
	}
	defer db.db.Close()
	a := &App{store: db, jobs: make(map[string]context.CancelFunc)}
	ui, _ := fs.Sub(assets, "web")
	err = wails.Run(&options.App{Title: "HER", Width: 1180, Height: 820, MinWidth: 540, MinHeight: 560,
		AssetServer: &assetserver.Options{Assets: ui, Handler: db},
		OnStartup:   func(ctx context.Context) { a.ctx = ctx }, Bind: []interface{}{a},
		SingleInstanceLock: &options.SingleInstanceLock{UniqueId: "d0f78c8e-514f-4ff9-92ec-17b24dd719ef"}})
	if err != nil {
		log.Print(err)
	}
}

func (a *App) Export(data string) (bool, error) {
	path, e := wr.SaveFileDialog(a.ctx, wr.SaveDialogOptions{DefaultFilename: "HER-backup.json", Title: "导出文字备份", Filters: []wr.FileFilter{{DisplayName: "JSON", Pattern: "*.json"}}})
	if e != nil || path == "" {
		return false, e
	}
	if filepath.Ext(path) != ".json" {
		path += ".json"
	}
	f, e := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return false, e
	}
	_, e = f.WriteString(data)
	closeErr := f.Close()
	if e != nil {
		return false, e
	}
	return closeErr == nil, closeErr
}
