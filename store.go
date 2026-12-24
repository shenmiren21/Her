package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	_ "modernc.org/sqlite"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

type storage struct {
	db  *sql.DB
	dir string
	mu  sync.Mutex
}

func openStorage(root string) (*storage, error) {
	dir := filepath.Join(root, "screenshots")
	if e := os.MkdirAll(dir, 0700); e != nil {
		return nil, e
	}
	db, e := sql.Open("sqlite", filepath.Join(root, "her.db"))
	if e != nil {
		return nil, e
	}
	db.SetMaxOpenConns(1)
	_, e = db.Exec(`PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS local_state(key TEXT PRIMARY KEY,value TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS messages(channel TEXT NOT NULL, thread INTEGER NOT NULL, seq INTEGER NOT NULL, sender INTEGER NOT NULL, body TEXT NOT NULL, images TEXT NOT NULL, PRIMARY KEY(channel,thread,seq));`)
	if e != nil {
		db.Close()
		return nil, e
	}
	if e = migrateArchive(db, root); e != nil {
		db.Close()
		return nil, e
	}
	return &storage{db: db, dir: dir}, nil
}

var imageName = regexp.MustCompile("^[a-f0-9]{64}$")

func (s *storage) storeImage(uri string) (string, error) {
	if key, ok := strings.CutPrefix(uri, shotPrefix); ok && imageName.MatchString(key) {
		return key, nil
	}
	_, payload, ok := strings.Cut(uri, ",")
	if !ok || len(payload) > 24<<20 {
		return "", errors.New("截图格式或大小无效")
	}
	data, e := base64.StdEncoding.DecodeString(payload)
	if e != nil {
		return "", e
	}
	if len(data) > 16<<20 {
		return "", errors.New("截图超过 16 MiB")
	}
	switch http.DetectContentType(data) {
	case "image/png", "image/jpeg", "image/webp", "image/gif":
	default:
		return "", errors.New("仅支持 PNG、JPEG、WebP、GIF")
	}
	name := fmt.Sprintf("%x", sha256.Sum256(data))
	file := filepath.Join(s.dir, name)
	if _, e := os.Stat(file); e == nil {
		return name, nil
	}
	tmp, e := os.CreateTemp(s.dir, ".img-")
	if e != nil {
		return "", e
	}
	defer os.Remove(tmp.Name())
	_, e = tmp.Write(data)
	closeErr := tmp.Close()
	if e != nil {
		return "", e
	}
	if closeErr != nil {
		return "", closeErr
	}
	return name, os.Rename(tmp.Name(), file)
}

type record = map[string]any

func threads(d record, visit func(string, int, []any) ([]any, error)) error {
	for _, ch := range []string{"logs", "rooms"} {
		arr, ok := d[ch].([]any)
		if !ok {
			return errors.New("invalid collection")
		}
		for i, item := range arr {
			room, isRoom := item.(record)
			if ch == "rooms" {
				if !isRoom {
					return errors.New("invalid room")
				}
				item = room["log"]
			}
			rows, ok := item.([]any)
			if !ok {
				return errors.New("invalid log")
			}
			out, e := visit(ch, i, rows)
			if e != nil {
				return e
			}
			if ch == "logs" {
				arr[i] = out
			} else {
				room["log"] = out
			}
		}
	}
	return nil
}
func (s *storage) save(raw string) error {
	return s.saveWithRefs(raw, nil)
}
func (s *storage) saveWithRefs(raw string, added *[]string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveLocked(raw, added)
}
func (s *storage) saveLocked(raw string, added *[]string) error {
	var d record
	if json.Unmarshal([]byte(raw), &d) != nil || d["version"] != float64(5) {
		return errors.New("invalid state")
	}
	tx, e := s.db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	for _, ch := range []string{"logs", "rooms"} {
		items, ok := d[ch].([]any)
		if !ok {
			return errors.New("invalid collection")
		}
		if _, e = tx.Exec("DELETE FROM messages WHERE channel=? AND thread>=?", ch, len(items)); e != nil {
			return e
		}
	}
	keep := map[string]bool{}
	e = threads(d, func(ch string, i int, rows []any) ([]any, error) {
		if _, err := tx.Exec("DELETE FROM messages WHERE channel=? AND thread=? AND seq>=?", ch, i, len(rows)); err != nil {
			return nil, err
		}
		for seq, r := range rows {
			m, ok := r.([]any)
			if !ok || len(m) < 2 {
				return nil, errors.New("invalid message")
			}
			names := []string{}
			if len(m) > 2 {
				imgs, _ := m[2].([]any)
				for _, v := range imgs {
					uri, _ := v.(string)
					name, err := s.storeImage(uri)
					if err != nil {
						return nil, err
					}
					if added != nil && !strings.HasPrefix(uri, shotPrefix) {
						*added = append(*added, shotPrefix+name)
					}
					names = append(names, name)
					keep[name] = true
				}
			}
			if _, ok := m[0].(float64); !ok {
				return nil, errors.New("invalid sender")
			}
			if _, ok := m[1].(string); !ok {
				return nil, errors.New("invalid body")
			}
			if len(m) == 2 {
				m = append(m, names)
			} else {
				m[2] = names
			}
			rows[seq] = m
		}
		batch, err := json.Marshal(rows)
		if err != nil {
			return nil, err
		}
		_, err = tx.Exec(`INSERT INTO messages(channel,thread,seq,sender,body,images)
 SELECT ?,?,key,json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]')
 FROM json_each(?) WHERE true
 ON CONFLICT(channel,thread,seq) DO UPDATE SET
 sender=excluded.sender,body=excluded.body,images=excluded.images
 WHERE messages.sender<>excluded.sender OR messages.body<>excluded.body OR messages.images<>excluded.images`, ch, i, string(batch))
		if err != nil {
			return nil, err
		}
		return []any{}, nil
	})
	if e != nil {
		return e
	}
	body, e := json.Marshal(d)
	if e != nil {
		return e
	}
	if _, e = tx.Exec("INSERT OR REPLACE INTO local_state VALUES('ui',?)", string(body)); e != nil {
		return e
	}
	if e = projectArchive(tx); e != nil {
		return e
	}
	if e = tx.Commit(); e != nil {
		return e
	}
	files, _ := os.ReadDir(s.dir)
	for _, f := range files {
		if imageName.MatchString(f.Name()) && !keep[f.Name()] {
			os.Remove(filepath.Join(s.dir, f.Name()))
		}
	}
	return nil
}
func (s *storage) load() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.loadLocked()
}
func (s *storage) loadLocked() (string, error) {
	var raw string
	e := s.db.QueryRow("SELECT value FROM local_state WHERE key='ui'").Scan(&raw)
	if e == sql.ErrNoRows {
		return "", nil
	}
	if e != nil {
		return "", e
	}
	var d record
	if e = json.Unmarshal([]byte(raw), &d); e != nil {
		return "", e
	}
	e = threads(d, func(ch string, i int, arr []any) ([]any, error) {
		rows, e := s.db.Query("SELECT sender,body,images FROM messages WHERE channel=? AND thread=? ORDER BY seq", ch, i)
		if e != nil {
			return nil, e
		}
		defer rows.Close()
		for rows.Next() {
			var sender int
			var text, refs string
			if e = rows.Scan(&sender, &text, &refs); e != nil {
				return nil, e
			}
			var names []string
			if e = json.Unmarshal([]byte(refs), &names); e != nil {
				return nil, e
			}
			images := []string{}
			for _, name := range names {
				if !imageName.MatchString(name) {
					return nil, errors.New("invalid screenshot key")
				}
				images = append(images, shotPrefix+name)
			}
			arr = append(arr, []any{sender, text, images})
		}
		return arr, rows.Err()
	})
	if e != nil {
		return "", e
	}
	result, e := json.Marshal(d)
	return string(result), e
}

const shotPrefix = "/screenshots/"

func (s *storage) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	key, ok := strings.CutPrefix(r.URL.Path, shotPrefix)
	if !ok || !imageName.MatchString(key) || r.Method != "GET" {
		http.NotFound(w, r)
		return
	}
	file := filepath.Join(s.dir, key)
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 16<<20 {
		http.NotFound(w, r)
		return
	}
	f, err := os.Open(file)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	var header [512]byte
	n, err := f.Read(header[:])
	mime := http.DetectContentType(header[:n])
	if err != nil || !strings.HasPrefix(mime, "image/") {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	http.ServeContent(w, r, key, info.ModTime(), f)
}
