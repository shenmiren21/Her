package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	wr "github.com/wailsapp/wails/v2/pkg/runtime"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const magic = "HER-BACKUP-1\n"
const stateLimit = 128 << 20

var badArchive = errors.New("备份不完整、密码错误或版本不兼容")

func archiveKey(password string, salt []byte) (cipher.AEAD, error) {
	if utf8.RuneCountInString(password) < 10 {
		return nil, errors.New("密码至少 10 个字符")
	}
	key, err := pbkdf2.Key(sha256.New, password, salt, 600000, 32)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

// First record is a complete logical database snapshot. Its authenticated
// attachment list determines the exact order and number of remaining records.
func attachmentKeys(raw string) ([]string, error) {
	var d record
	if len(raw) > stateLimit || json.Unmarshal([]byte(raw), &d) != nil || d["version"] != float64(5) {
		return nil, badArchive
	}
	for _, k := range []string{"people", "topics", "logs", "rooms", "stars", "linked", "bots"} {
		if _, ok := d[k].([]any); !ok {
			return nil, badArchive
		}
	}
	if _, ok := d["config"].(record); !ok {
		return nil, badArchive
	}
	if len(d["topics"].([]any)) != len(d["logs"].([]any)) || len(d["linked"].([]any)) != len(d["logs"].([]any)) {
		return nil, badArchive
	}
	seen := map[string]bool{}
	err := threads(d, func(_ string, _ int, rows []any) ([]any, error) {
		for _, v := range rows {
			m, ok := v.([]any)
			if !ok || len(m) != 3 {
				return nil, badArchive
			}
			images, ok := m[2].([]any)
			if !ok {
				return nil, badArchive
			}
			for _, v := range images {
				path, _ := v.(string)
				name, ok := strings.CutPrefix(path, shotPrefix)
				if !ok || !imageName.MatchString(name) {
					return nil, badArchive
				}
				seen[name] = true
			}
		}
		return rows, nil
	})
	keys := make([]string, 0, len(seen))
	for k := range seen {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys, err
}
func (s *storage) backupLocked(path, password string) error {
	raw, err := s.loadLocked()
	if err != nil {
		return err
	}
	names, err := attachmentKeys(raw)
	if err != nil {
		return err
	}
	salt := make([]byte, 16)
	if _, err = rand.Read(salt); err != nil {
		return err
	}
	a, err := archiveKey(password, salt)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	done := false
	defer func() {
		if !done {
			f.Close()
			os.Remove(path)
		}
	}()
	if _, err = f.Write(append([]byte(magic), salt...)); err != nil {
		return err
	}
	write := func(label string, data []byte) error {
		buf := a.Seal(nil, nil, data, []byte(label))
		if e := binary.Write(f, binary.BigEndian, uint32(len(buf))); e != nil {
			return e
		}
		_, e := f.Write(buf)
		return e
	}
	if err = write("state", []byte(raw)); err != nil {
		return err
	}
	for _, name := range names {
		file := filepath.Join(s.dir, name)
		info, e := os.Lstat(file)
		if e != nil || !info.Mode().IsRegular() || info.Size() > 16<<20 {
			return errors.New("截图缺失或不可读取，备份已取消")
		}
		data, e := os.ReadFile(file)
		if e != nil || fmt.Sprintf("%x", sha256.Sum256(data)) != name {
			return errors.New("截图校验失败")
		}
		if err = write(name, data); err != nil {
			return err
		}
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	done = true
	return nil
}
func (s *storage) recoverArchive(path, password string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer f.Close()
	header := make([]byte, len(magic)+16)
	if _, err = io.ReadFull(f, header); err != nil || string(header[:len(magic)]) != magic {
		return "", badArchive
	}
	a, err := archiveKey(password, header[len(magic):])
	if err != nil {
		return "", err
	}
	read := func(label string, limit int) ([]byte, error) {
		var n uint32
		if binary.Read(f, binary.BigEndian, &n) != nil || n > uint32(limit+a.Overhead()) {
			return nil, badArchive
		}
		buf := make([]byte, n)
		if _, e := io.ReadFull(f, buf); e != nil {
			return nil, badArchive
		}
		data, e := a.Open(buf[:0], nil, buf, []byte(label))
		if e != nil {
			return nil, badArchive
		}
		return data, nil
	}
	data, err := read("state", stateLimit)
	if err != nil {
		return "", err
	}
	raw := string(data)
	names, err := attachmentKeys(raw)
	if err != nil {
		return "", err
	}
	tmp, err := os.MkdirTemp(s.dir, ".restore-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(tmp)
	for _, key := range names {
		data, e := read(key, 16<<20)
		if e != nil || fmt.Sprintf("%x", sha256.Sum256(data)) != key {
			return "", badArchive
		}
		if e = os.WriteFile(filepath.Join(tmp, key), data, 0600); e != nil {
			return "", e
		}
	}
	if n, e := f.Read(make([]byte, 1)); n != 0 || e != io.EOF {
		return "", badArchive
	}
	safety := filepath.Join(filepath.Dir(s.dir), "before-restore-"+time.Now().Format("20060102-150405.000000000")+".her")
	if err = s.backupLocked(safety, password); err != nil {
		return "", fmt.Errorf("无法备份当前数据：%w", err)
	}
	var added []string
	committed := false
	defer func() {
		if !committed {
			for _, file := range added {
				os.Remove(file)
			}
		}
	}()
	for _, key := range names {
		dst := filepath.Join(s.dir, key)
		if _, e := os.Lstat(dst); !os.IsNotExist(e) {
			b, e := os.ReadFile(dst)
			if e != nil || fmt.Sprintf("%x", sha256.Sum256(b)) != key {
				return "", errors.New("本地截图冲突")
			}
			continue
		}
		if err = os.Rename(filepath.Join(tmp, key), dst); err != nil {
			return "", err
		}
		added = append(added, dst)
	}
	if err = s.saveLocked(raw, nil); err != nil {
		return "", err
	}
	committed = true
	return safety, nil
}

var archiveFilter = []wr.FileFilter{{DisplayName: "HER", Pattern: "*.her"}}

func (a *App) BackupFile(password string) (bool, error) {
	path, e := wr.SaveFileDialog(a.ctx, wr.SaveDialogOptions{DefaultFilename: "HER-" + time.Now().Format("20060102-150405") + ".her", Filters: archiveFilter})
	if path == "" || e != nil {
		return false, e
	}
	if !strings.HasSuffix(strings.ToLower(path), ".her") {
		path += ".her"
	}
	a.store.mu.Lock()
	defer a.store.mu.Unlock()
	e = a.store.backupLocked(path, password)
	return e == nil, e
}
func (a *App) RestoreFile(password string) (string, error) {
	path, e := wr.OpenFileDialog(a.ctx, wr.OpenDialogOptions{Title: "选择可信的 HER 备份", Filters: archiveFilter})
	if path == "" || e != nil {
		return "", e
	}
	return a.store.recoverArchive(path, password)
}
