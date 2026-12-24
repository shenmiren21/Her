package main

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestInspectBeforeContext(t *testing.T) {
	a := &App{}
	parse := func(s string) Transcript { return a.InspectTranscript(s, "林夏", "夏夏、小夏") }
	if parse("我：周末见\n小满：我喜欢龙虾").Problem == "" {
		t.Fatal("mixed identities accepted")
	}
	if len(parse("这是我的问题：怎么回答？\n我的要求：自然一点").Rows) != 0 {
		t.Fatal("ordinary question archived")
	}
	if parse("2026-02-30 我：好\n对方：早").Problem == "" {
		t.Fatal("invalid date")
	}
	r := parse("2026/1/2 8:01 我：你好\n09:05 夏夏：我喜欢苹果，周末见吗？\n问题：怎么回复？")
	if r.Problem != "" || len(r.Rows) != 2 || r.Rows[1].Date != "2026-01-02" || r.Rows[1].Speaker != "对方" || r.Rows[0].Time != "08:01" || !strings.Contains(r.Question, "怎么回复") {
		t.Fatal(r)
	}
	if n := len(parse(strings.Repeat("我：你好\n林夏：早\n", 161)).Rows); n != 322 {
		t.Fatal(n)
	}
}

func TestArchiveMigrationRollback(t *testing.T) {
	root := t.TempDir()
	s, err := openStorage(root)
	if err != nil {
		t.Fatal(err)
	}
	const old = `{"version":5,"logs":[],"rooms":[],"config":{"contactIds":["aa"],"originals":[{"person":0,"key":1,"speaker":"我","text":"原始资料"}]}}`
	if err = s.save(old); err != nil {
		t.Fatal(err)
	}
	if _, err = s.db.Exec("DROP TABLE archive_rows"); err != nil {
		t.Fatal(err)
	}
	s.db.Close()
	s, err = openStorage(root)
	if err != nil {
		t.Fatal(err)
	}
	defer s.db.Close()
	files, _ := filepath.Glob(filepath.Join(root, "before-r17-*", "her.db"))
	if len(files) != 1 {
		t.Fatal("backup missing")
	}
	check := func() {
		var n int
		if err := s.db.QueryRow("SELECT count(*) FROM archive_rows WHERE owner='aa' AND body='原始资料'").Scan(&n); err != nil || n != 1 {
			t.Fatal(n, err)
		}
	}
	check()
	bad := strings.Replace(old, `"originals":[`, `"originals":[{"person":0,"key":1,"speaker":"我","text":"重复"},`, 1)
	if s.save(bad) == nil {
		t.Fatal("duplicate id accepted")
	}
	check()
	raw, e := s.load()
	if e != nil || strings.Contains(raw, "重复") {
		t.Fatal(raw, e)
	}
	if e = s.save(`{"version":5,"logs":[],"rooms":[],"config":{}}`); e != nil {
		t.Fatal(e)
	}
	var n int
	if e = s.db.QueryRow("SELECT count(*) FROM archive_rows").Scan(&n); e != nil || n != 0 {
		t.Fatal(n, e)
	}
}
