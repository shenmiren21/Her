package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBackupRoundTrip(t *testing.T) {
	root := t.TempDir()
	s, e := openStorage(root)
	if e != nil {
		t.Fatal(e)
	}
	defer s.db.Close()
	const pass = "test-only-password"
	const state = `{"version":5,"config":{"mem":[{"name":"测试记忆"}]},"bots":["HER"],"people":["甲"],"topics":["分析"],"linked":[0],"stars":[],"rooms":[],"logs":[[[-1,"私密记录",["data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="]]]]}`
	must := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	must(s.save(state))
	want, e := s.load()
	must(e)
	path := filepath.Join(root, "archive.her")
	must(s.backupLocked(path, pass))
	buf, e := os.ReadFile(path)
	must(e)
	if bytes.Contains(buf, []byte("私密记录")) || bytes.Contains(buf, []byte("PNG\r\n")) {
		t.Fatal("plaintext")
	}
	current := strings.Split(state, `"logs":`)[0] + `"logs":[[[-1,"现在",[]]]]}`
	must(s.save(current))
	before, e := s.load()
	must(e)
	check := func(path, pass string) {
		t.Helper()
		if _, e := s.recoverArchive(path, pass); e == nil {
			t.Fatal("accepted")
		}
		got, e := s.load()
		must(e)
		if got != before {
			t.Fatal("state changed")
		}
		files, e := os.ReadDir(s.dir)
		must(e)
		if len(files) > 0 {
			t.Fatal("leaked files")
		}
	}
	check(path, "incorrect-password")
	broken := path + ".bad"
	must(os.WriteFile(broken, buf[:len(buf)-1], 0600))
	check(broken, pass)
	_, e = s.db.Exec("CREATE TRIGGER stop BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT,'test'); END")
	must(e)
	check(path, pass)
	_, e = s.db.Exec("DROP TRIGGER stop")
	must(e)
	safety, e := s.recoverArchive(path, pass)
	must(e)
	got, e := s.load()
	must(e)
	if got != want {
		t.Fatal(got)
	}
	files, e := os.ReadDir(s.dir)
	must(e)
	if len(files) != 1 {
		t.Fatal(files)
	}
	_, e = s.recoverArchive(safety, pass)
	must(e)
	got, e = s.load()
	must(e)
	if got != before {
		t.Fatal(got)
	}
}

func TestPasswordBoundary(t *testing.T) {
	salt := make([]byte, 16)
	for _, n := range []int{9, 10, 11} {
		_, err := archiveKey(strings.Repeat("字", n), salt)
		if (err == nil) != (n >= 10) {
			t.Errorf("%d characters: %v", n, err)
		}
	}
}
