package main

import (
	"encoding/json"
	"reflect"
	"testing"
)

func TestContactArchiveReopen(t *testing.T) {
	root := t.TempDir()
	s, err := openStorage(root)
	if err != nil {
		t.Fatal(err)
	}
	raw := `{"version":5,"logs":[],"rooms":[],"people":["夏夏","小满"],"config":{"contactIds":["a","b"],"originals":[{"key":9,"person":0,"ownerId":"a","date":"2026-11-02","speaker":"对方","text":"我喜欢茶"},{"key":10,"person":1,"ownerId":"b","date":"2026-11-02","speaker":"对方","text":"我喜欢咖啡"}],"mem":[{"who":"1","sourceKey":9,"name":"我喜欢茶"}]}}`
	if err = s.save(raw); err != nil {
		t.Fatal(err)
	}
	if err = s.db.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = openStorage(root)
	if err != nil {
		t.Fatal(err)
	}
	defer s.db.Close()
	got, err := s.load()
	if err != nil {
		t.Fatal(err)
	}
	var before, after record
	if json.Unmarshal([]byte(raw), &before) != nil || json.Unmarshal([]byte(got), &after) != nil || !reflect.DeepEqual(before["config"], after["config"]) {
		t.Fatal("lost source ownership after reopening")
	}
}
