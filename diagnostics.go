package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// StorageProbe uses an isolated database beside the application database.
// No user records or settings are read or written.
func (a *App) StorageProbe() error {
	root, err := os.MkdirTemp(filepath.Dir(a.store.dir), ".her-probe-")
	if err != nil {
		return errors.New("无法创建测试目录，请检查应用目录写入权限")
	}
	defer os.RemoveAll(root)
	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
	const raw = `{"version":5,"logs":[[[-1,"HER-probe",["data:image/png;base64,` + png + `"]]]],"rooms":[]}`
	s, err := openStorage(root)
	if err != nil {
		return errors.New("无法初始化测试数据库")
	}
	var refs []string
	err = s.saveWithRefs(raw, &refs)
	closed := s.db.Close()
	if err != nil || closed != nil || len(refs) != 1 {
		return errors.New("测试写入失败，请检查磁盘空间")
	}
	s, err = openStorage(root)
	if err != nil {
		return errors.New("测试数据库重新打开失败")
	}
	defer s.db.Close()
	state, err := s.load()
	if err != nil || !strings.Contains(state, "HER-probe") || !strings.Contains(state, refs[0]) {
		return errors.New("重读会话失败")
	}
	image, err := os.ReadFile(filepath.Join(s.dir, strings.TrimPrefix(refs[0], shotPrefix)))
	expected, _ := base64.StdEncoding.DecodeString(png)
	if err != nil || !bytes.Equal(image, expected) {
		return errors.New("截图重读校验失败")
	}
	return nil
}
