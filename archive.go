package main

import (
	"database/sql"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Keep the v5 snapshot readable by older clients. The normalized projection is
// rebuilt transactionally, including on restore, so a deletion cannot orphan it.
func migrateArchive(db *sql.DB, root string) error {
	var installed, existing int
	if err := db.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='archive_rows'").Scan(&installed); err != nil {
		return err
	}
	if err := db.QueryRow("SELECT count(*) FROM local_state WHERE key='ui'").Scan(&existing); err != nil {
		return err
	}
	if installed == 0 && existing > 0 {
		dir, err := os.MkdirTemp(root, "before-r17-")
		if err != nil {
			return err
		}
		if _, err = db.Exec("VACUUM INTO ?", filepath.Join(dir, "her.db")); err != nil {
			return err
		}
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec(`CREATE TABLE IF NOT EXISTS archive_rows(
 owner TEXT NOT NULL, message_key INTEGER NOT NULL, day TEXT NOT NULL,
 speaker TEXT NOT NULL, body TEXT NOT NULL, origin TEXT NOT NULL,
 PRIMARY KEY(owner,message_key));
 CREATE INDEX IF NOT EXISTS archive_date ON archive_rows(owner,day,message_key);`); err != nil {
		return err
	}
	if err = projectArchive(tx); err != nil {
		return err
	}
	return tx.Commit()
}
func projectArchive(tx *sql.Tx) error {
	_, err := tx.Exec(`DELETE FROM archive_rows;
 INSERT INTO archive_rows
 SELECT COALESCE(r.value->>'ownerId', json_extract(s.value,'$.config.contactIds['||(r.value->>'person')||']'),'legacy:'||(r.value->>'person')),
 r.value->>'key',COALESCE(r.value->>'date','日期未知'),r.value->>'speaker',r.value->>'text',COALESCE(r.value->>'origin','manual')
 FROM local_state s, json_each(s.value,'$.config.originals') r WHERE s.key='ui' AND json_valid(s.value) AND r.value->>'key' IS NOT NULL AND typeof(r.value->>'person')='integer' AND (r.value->>'person')>=0;`)
	return err
}

type ArchiveLine struct {
	Date    string `json:"date"`
	Time    string `json:"time"`
	Speaker string `json:"speaker"`
	Text    string `json:"text"`
	Origin  string `json:"origin"`
}
type Transcript struct {
	Rows     []ArchiveLine `json:"rows"`
	Question string        `json:"question"`
	Problem  string        `json:"problem"`
}

var chatLine = regexp.MustCompile(`^(?:(\d{4}[-/]\d{1,2}[-/]\d{1,2})\s+)?(?:(\d{1,2}[:：]\d{2}(?::\d{2})?)\s+)?([^:：\n]{1,32})[:：]\s*(.+)$`)
var dateLine = regexp.MustCompile(`^\d{4}[-/]\d{1,2}[-/]\d{1,2}$`)

func dayOf(s string) string {
	d, err := time.Parse("2006-1-2", strings.ReplaceAll(s, "/", "-"))
	if err != nil {
		return ""
	}
	return d.Format("2006-01-02")
}

// Called before attaching any contact context, even when filing is disabled.
func (a *App) InspectTranscript(raw, name, aliases string) Transcript {
	var out Transcript
	day := "日期未知"
	known := map[string]bool{"对方": true, name: true}
	for _, s := range strings.FieldsFunc(aliases, func(r rune) bool { return strings.ContainsRune("、，,;；\n", r) }) {
		known[strings.TrimSpace(s)] = true
	}
	var rest []string
	unknown, marked := false, false
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if dateLine.MatchString(line) {
			day = dayOf(line)
			if day == "" {
				out.Problem = "聊天日期无效"
			}
			continue
		}
		m := chatLine.FindStringSubmatch(line)
		if m == nil {
			rest = append(rest, line)
			continue
		}
		who := strings.TrimSpace(m[3])
		if who != "我" && !known[who] {
			switch who {
			case "问题", "提问", "要求", "我的问题", "我的要求":
				rest = append(rest, line)
			default:
				unknown = true
				rest = append(rest, line)
			}
			continue
		}
		if m[1] != "" {
			day = dayOf(m[1])
			if day == "" {
				out.Problem = "聊天日期无效"
			}
		}
		clock := strings.ReplaceAll(m[2], "：", ":")
		if clock != "" {
			layout := "15:04"
			if len(strings.Split(clock, ":")) == 3 {
				layout += ":05"
			}
			t, e := time.Parse(layout, clock)
			if e != nil {
				out.Problem = "聊天时间无效"
			} else {
				clock = t.Format(layout)
			}
		}
		if who != "我" {
			who = "对方"
		}
		marked = marked || clock != "" || day != "日期未知"
		out.Rows = append(out.Rows, ArchiveLine{day, clock, who, strings.TrimSpace(m[4]), "paste"})
	}
	if unknown && len(out.Rows) > 0 {
		return Transcript{Problem: "发言人和当前联系人不匹配，请检查联系人或补充别名"}
	}
	if len(out.Rows) < 2 && !marked {
		return Transcript{}
	}
	out.Question = strings.Join(rest, "\n")
	return out
}
