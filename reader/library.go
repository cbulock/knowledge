package main

import (
	"bufio"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	_ "modernc.org/sqlite"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type Package struct {
	Schema  int    `json:"schema"`
	Source  string `json:"source"`
	Name    string `json:"name"`
	Edition string `json:"edition"`
	Kind    string `json:"kind"`
	Count   int    `json:"count"`
	Size    int64  `json:"size"`
	Hash    string `json:"sha256"`
	File    string `json:"file,omitempty"`
	Parent  string `json:"parent,omitempty"`
}

var idPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,63}$`)
var filePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,219}\.okp$`)
var digestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

func (p Package) valid() bool {
	return p.Schema == 1 && idPattern.MatchString(p.Source) && idPattern.MatchString(p.Edition) && p.Name != "" && len(p.Name) <= 400 && p.Count > 0 && p.Size > 0 && p.Size <= 1<<40 && digestPattern.MatchString(p.Hash) && (p.Kind == "text" || p.Kind == "media" && digestPattern.MatchString(p.Parent))
}

type Library struct {
	dir, catalog    string
	state           *sql.DB
	install         sync.Mutex
	readers         sync.RWMutex
	queries         chan struct{}
	space           func(string) (uint64, error)
	received, total atomic.Int64
}

func openLibrary(dir, catalog string) (*Library, error) {
	dir, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(dir, 0750); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", filepath.Join(dir, "library.sqlite"))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`CREATE TABLE IF NOT EXISTS installed(source TEXT, kind TEXT, meta TEXT, PRIMARY KEY(source,kind))`)
	if err != nil {
		db.Close()
		return nil, err
	}
	// Each reader owns one dedicated library volume. Only unfinished
	// transfers use these names. Never guess which editions to delete.
	stale, _ := filepath.Glob(filepath.Join(dir, ".install-[0-9]*"))
	for _, path := range stale {
		if _, err := strconv.ParseUint(strings.TrimPrefix(filepath.Base(path), ".install-"), 10, 64); err == nil {
			os.Remove(path)
		}
	}
	return &Library{dir: dir, catalog: catalog, state: db, space: available, queries: make(chan struct{}, 3)}, nil
}
func (l *Library) list() ([]Package, error) {
	rows, err := l.state.Query("SELECT meta FROM installed ORDER BY source,kind")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []Package{}
	for rows.Next() {
		var data string
		var p Package
		if err = rows.Scan(&data); err != nil {
			return nil, err
		}
		if err = json.Unmarshal([]byte(data), &p); err != nil || !p.valid() {
			return nil, errors.New("invalid library entry")
		}
		items = append(items, p)
	}
	return items, rows.Err()
}
func (l *Library) path(p Package) string { return filepath.Join(l.dir, p.Hash+".sqlite") }
func readDB(path string) (*sql.DB, error) {
	path = filepath.ToSlash(path)
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	uri := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro&immutable=1&_pragma=trusted_schema(0)&_pragma=query_only(1)&_pragma=cache_size(-8192)"}
	db, err := sql.Open("sqlite", uri.String())
	if err == nil {
		db.SetMaxOpenConns(1)
	}
	return db, err
}
func validate(ctx context.Context, path string, p Package) error {
	db, err := readDB(path)
	if err != nil {
		return err
	}
	defer db.Close()
	var source, edition, kind string
	if err = db.QueryRowContext(ctx, "SELECT source,edition,kind FROM metadata").Scan(&source, &edition, &kind); err != nil {
		return err
	}
	if p.Source != source || p.Edition != edition || p.Kind != kind {
		return errors.New("database identity mismatch")
	}
	var n int
	if kind == "media" {
		err = db.QueryRowContext(ctx, "SELECT count(*) FROM images").Scan(&n)
	} else {
		var title, html string
		if err = db.QueryRowContext(ctx, "SELECT title,html FROM articles LIMIT 1").Scan(&title, &html); err != nil {
			return err
		}
		if err = db.QueryRowContext(ctx, `SELECT count(*) FROM (SELECT rowid FROM search WHERE search MATCH 'earth' LIMIT 1)`).Scan(&n); err != nil {
			return err
		}
		err = db.QueryRowContext(ctx, "SELECT count(*) FROM articles").Scan(&n)
	}
	if err != nil {
		return err
	}
	if n != p.Count {
		return errors.New("package record count mismatch")
	}
	return nil
}

type progress struct{ l *Library }

func (w progress) Write(data []byte) (int, error) {
	w.l.received.Add(int64(len(data)))
	return len(data), nil
}

// This lock serializes installs only. Read requests retain their immutable edition.
func (l *Library) ingest(ctx context.Context, r io.Reader, expected *Package) (Package, error) {
	var p Package
	if !l.install.TryLock() {
		return p, errors.New("another installation is running")
	}
	defer l.install.Unlock()
	if shelfEnabled() {
		release, err := reservePublisher(l.dir)
		if err != nil {
			return p, err
		}
		defer release()
	}
	reader := bufio.NewReaderSize(r, 8192)
	header, err := reader.ReadSlice('\n')
	if err != nil || json.Unmarshal(header, &p) != nil || !p.valid() {
		return p, errors.New("unsupported or invalid package")
	}
	if expected != nil {
		cp := *expected
		cp.File = ""
		if cp != p {
			return p, errors.New("package differs from catalog")
		}
	}
	items, err := l.list()
	if err != nil {
		return p, err
	}
	match := false
	for _, item := range items {
		if item.Source == p.Source && item.Edition == p.Edition && item.Kind == "text" && item.Hash == p.Parent {
			match = true
		}
	}
	if p.Kind == "media" && !match {
		return p, errors.New("install the matching text edition first")
	}
	free, err := l.space(l.dir)
	if err != nil {
		return p, err
	}
	if free < uint64(p.Size)+(16<<20) {
		return p, errors.New("insufficient space for both editions")
	}
	l.received.Store(0)
	l.total.Store(p.Size)
	defer l.total.Store(0)
	f, err := os.CreateTemp(l.dir, ".install-")
	if err != nil {
		return p, err
	}
	defer os.Remove(f.Name())
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, h, progress{l}), io.LimitReader(reader, p.Size+1))
	if err != nil {
		return p, err
	}
	if n != p.Size || fmt.Sprintf("%x", h.Sum(nil)) != p.Hash {
		return p, errors.New("incomplete package or checksum mismatch")
	}
	if err = f.Sync(); err != nil {
		return p, err
	}
	if err = f.Close(); err != nil {
		return p, err
	}
	if err = validate(ctx, f.Name(), p); err != nil {
		return p, err
	}
	if err = os.Rename(f.Name(), l.path(p)); err != nil {
		return p, err
	}
	if err = syncFolder(l.dir); err != nil {
		return p, err
	}
	tx, err := l.state.BeginTx(ctx, nil)
	if err != nil {
		return p, err
	}
	defer tx.Rollback()
	if p.Kind == "text" {
		for _, item := range items {
			if item.Source == p.Source && item.Kind == "media" && item.Parent != p.Hash {
				if _, err = tx.Exec("DELETE FROM installed WHERE source=? AND kind='media'", p.Source); err != nil {
					return p, err
				}
			}
		}
	}
	data, _ := json.Marshal(p)
	if _, err = tx.Exec("INSERT OR REPLACE INTO installed VALUES (?,?,?)", p.Source, p.Kind, string(data)); err != nil {
		return p, err
	}
	if err = tx.Commit(); err != nil {
		return p, err
	}
	l.readers.Lock()
	defer l.readers.Unlock()
	for _, old := range items {
		if old.Source == p.Source && old.Hash != p.Hash && (old.Kind == p.Kind || p.Kind == "text" && old.Parent != p.Hash) {
			os.Remove(l.path(old))
		}
	}
	return p, nil
}

var client = &http.Client{Transport: &http.Transport{ResponseHeaderTimeout: 15 * time.Second}, CheckRedirect: func(req *http.Request, via []*http.Request) error { return http.ErrUseLastResponse }}

func (l *Library) fetch(ctx context.Context, file string) (io.ReadCloser, error) {
	u, err := url.Parse(l.catalog)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return nil, errors.New("configure CATALOG_URL to enable downloads")
	}
	if file != "" {
		if !filePattern.MatchString(file) {
			return nil, errors.New("invalid package file")
		}
		u = u.ResolveReference(&url.URL{Path: file})
	}
	req, err := http.NewRequestWithContext(ctx, "GET", u.String(), nil)
	if err != nil {
		return nil, err
	}
	response, err := client.Do(req)
	if err != nil {
		return nil, errors.New("catalog unavailable")
	}
	if response.StatusCode != 200 {
		response.Body.Close()
		return nil, errors.New("download unavailable")
	}
	return response.Body, nil
}
func (l *Library) remote(ctx context.Context) ([]Package, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	body, err := l.fetch(ctx, "")
	if err != nil {
		return nil, err
	}
	defer body.Close()
	var items []Package
	if err = json.NewDecoder(io.LimitReader(body, 4<<20)).Decode(&items); err != nil {
		return nil, err
	}
	for _, p := range items {
		if !p.valid() || !filePattern.MatchString(p.File) {
			return nil, errors.New("incompatible catalog")
		}
	}
	return items, nil
}
