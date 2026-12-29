package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	htmlutil "html"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

type Result struct {
	ID      int64   `json:"id"`
	Title   string  `json:"title"`
	Snippet string  `json:"snippet"`
	Source  string  `json:"source"`
	Name    string  `json:"name"`
	Rank    float64 `json:"-"`
	Page    int     `json:"page,omitempty"`
	Pages   int     `json:"pages,omitempty"`
	Digest  string  `json:"digest,omitempty"`
	Entry   string  `json:"entry,omitempty"`
	Kind    string  `json:"kind,omitempty"`
}

var words = regexp.MustCompile(`[\p{L}\p{N}]+`)
var figure = regexp.MustCompile(`<figure data-file="([^"]+)"`)
var prefix = regexp.MustCompile("^[A-Z]?$")

func search(ctx context.Context, db *sql.DB, p Package, q string, limit int) ([]Result, error) {
	var results []Result
	seen := map[int64]bool{}
	query := func(s string, args ...any) error {
		rows, err := db.QueryContext(ctx, s, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			r := Result{Source: p.Source, Name: p.Name}
			if err := rows.Scan(&r.ID, &r.Title, &r.Snippet, &r.Rank); err != nil {
				return err
			}
			if !seen[r.ID] {
				results = append(results, r)
				seen[r.ID] = true
			}
		}
		return rows.Err()
	}
	if err := query(`SELECT id,title,substr(body,1,180),CASE WHEN title=? THEN -30000 WHEN title=? COLLATE NOCASE THEN -20000 ELSE -10000 END FROM articles WHERE title=? COLLATE NOCASE OR id IN (SELECT id FROM aliases WHERE title=?) LIMIT 40`, q, q, q, q); err != nil {
		return nil, err
	}
	terms := words.FindAllString(q, 12)
	if len(terms) > 0 {
		if len(terms) > 1 {
			if err := query(`SELECT rowid,title,snippet(search,1,'','','…',24),rank-1000 FROM search WHERE search MATCH ? ORDER BY rank LIMIT ?`, `"`+strings.Join(terms, " ")+`"`, limit); err != nil {
				return nil, err
			}
		}
		for i, t := range terms {
			terms[i] = `"` + t + `"`
		}
		err := query(`SELECT rowid,title,snippet(search,1,'','','…',24),rank FROM search WHERE search MATCH ? AND rank MATCH 'bm25(8,1)' ORDER BY rank LIMIT ?`, strings.Join(terms, " AND "), limit)
		if err != nil {
			return nil, err
		}
	}
	return results, nil
}

type handler func(*http.Request) (any, error)

func api(fn handler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		obj, err := fn(r)
		if err != nil {
			code := 400
			if errors.Is(err, sql.ErrNoRows) {
				code = 404
				err = errors.New("article or source unavailable")
			}
			w.WriteHeader(code)
			obj = map[string]string{"error": err.Error()}
		}
		json.NewEncoder(w).Encode(obj)
	}
}
func (l *Library) dbFor(source, kind string) (*sql.DB, Package, error) {
	items, err := l.list()
	if err != nil {
		return nil, Package{}, err
	}
	for _, p := range items {
		if p.Kind == kind && source == p.Source {
			db, err := readDB(l.path(p))
			return db, p, err
		}
	}
	return nil, Package{}, sql.ErrNoRows
}
func (l *Library) find(r *http.Request) (any, error) {
	ctx, cancel := context.WithTimeout(r.Context(), 25*time.Second)
	defer cancel()
	select {
	case l.queries <- struct{}{}:
		defer func() { <-l.queries }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	params := r.URL.Query()
	q := strings.TrimSpace(params.Get("q"))
	offset, _ := strconv.Atoi(params.Get("offset"))
	if len(q) > 300 || offset < 0 || offset > 10000000 || q != "" && offset > 980 {
		return nil, errors.New("invalid query or page")
	}
	items, err := l.list()
	if err != nil {
		return nil, err
	}
	result := []Result{}
	source := params.Get("source")
	partial := false
	if q == "" && !prefix.MatchString(params.Get("letter")) {
		return nil, errors.New("invalid prefix")
	}
	if shelfEnabled() && (strings.HasPrefix(source, "@") || source == "") {
		hits, e := shelfSearch(ctx, q, strings.TrimPrefix(source, "@"), params.Get("letter"), offset)
		if e != nil && (source != "" || q == "") {
			return nil, e
		}
		partial = e != nil
		result = append(result, hits...)
		if q == "" {
			return map[string]any{"results": result[:min(len(result), 20)], "more": len(result) > 20}, nil
		}
	}
	if !generalEnabled(ctx) {
		items = nil
	}
	for _, p := range items {
		if p.Kind != "text" || params.Get("source") != "" && params.Get("source") != p.Source {
			continue
		}
		db, err := readDB(l.path(p))
		if err != nil {
			return nil, err
		}
		if q == "" {
			if params.Get("source") == "" {
				db.Close()
				return nil, errors.New("choose a source to browse")
			}
			letter := params.Get("letter")
			rows, e := db.QueryContext(ctx, "SELECT id,title FROM articles WHERE title LIKE ? ORDER BY title COLLATE NOCASE,id LIMIT 21 OFFSET ?", letter+"%", offset)
			if e != nil {
				db.Close()
				return nil, e
			}
			for rows.Next() {
				item := Result{Source: p.Source, Name: p.Name}
				if e = rows.Scan(&item.ID, &item.Title); e != nil {
					break
				}
				result = append(result, item)
			}
			if e == nil {
				e = rows.Err()
			}
			rows.Close()
			db.Close()
			if e != nil {
				return nil, e
			}
			return map[string]any{"results": result[:min(len(result), 20)], "more": len(result) > 20}, nil
		}
		hits, err := search(ctx, db, p, q, offset+21)
		db.Close()
		if err != nil {
			return nil, err
		}
		result = append(result, hits...)
	}
	sort.SliceStable(result, func(i, j int) bool {
		a, b := result[i], result[j]
		if a.Rank != b.Rank {
			return a.Rank < b.Rank
		}
		return strings.ToLower(a.Title) < strings.ToLower(b.Title)
	})
	end := min(len(result), offset+20)
	return map[string]any{"results": result[min(offset, end):end], "more": len(result) > end && offset < 980, "partial": partial}, nil
}
func (l *Library) routes(web string) http.Handler {
	mux := http.NewServeMux()
	shelfRoutes(mux)
	mux.HandleFunc("GET /api/library", api(func(r *http.Request) (any, error) {
		items, err := l.list()
		free, _ := available(l.dir)
		return map[string]any{"items": items, "free": free, "catalog": l.catalog != "", "received": l.received.Load(), "total": l.total.Load(), "shelf": shelfEnabled()}, err
	}))
	mux.HandleFunc("GET /api/catalog", api(func(r *http.Request) (any, error) { return l.remote(r.Context()) }))
	mux.HandleFunc("POST /api/import", api(func(r *http.Request) (any, error) { return l.ingest(r.Context(), r.Body, nil) }))
	mux.HandleFunc("POST /api/install/{file}", api(func(r *http.Request) (any, error) {
		items, err := l.remote(r.Context())
		if err != nil {
			return nil, err
		}
		for _, p := range items {
			if p.File == r.PathValue("file") {
				body, err := l.fetch(r.Context(), p.File)
				if err != nil {
					return nil, err
				}
				defer body.Close()
				return l.ingest(r.Context(), body, &p)
			}
		}
		return nil, errors.New("package no longer listed")
	}))
	mux.HandleFunc("GET /api/search", api(l.find))
	mux.HandleFunc("GET /api/article/{source}/{id}", api(func(r *http.Request) (any, error) {
		if !generalEnabled(r.Context()) {
			return nil, sql.ErrNoRows
		}
		db, p, err := l.dbFor(r.PathValue("source"), "text")
		if err != nil {
			return nil, err
		}
		defer db.Close()
		var title, html string
		var rev int64
		err = db.QueryRowContext(r.Context(), "SELECT title,revision,html FROM articles WHERE id=?", r.PathValue("id")).Scan(&title, &rev, &html)
		if err != nil {
			return nil, err
		}
		files := map[string]bool{}
		if media, m, e := l.dbFor(p.Source, "media"); e == nil {
			defer media.Close()
			if m.Parent == p.Hash {
				// A media edition may cover only a subset of the source.
				stmt, e := media.PrepareContext(r.Context(), "SELECT 1 FROM images WHERE name=?")
				if e == nil {
					defer stmt.Close()
					for _, match := range figure.FindAllStringSubmatch(html, -1) {
						file := htmlutil.UnescapeString(match[1])
						var found int
						if stmt.QueryRowContext(r.Context(), file).Scan(&found) == nil {
							files[file] = true
						}
					}
				}
			}
		}
		return map[string]any{"title": title, "html": html, "revision": rev, "source": p, "files": files}, nil
	}))
	mux.HandleFunc("GET /api/random", api(func(r *http.Request) (any, error) {
		if !generalEnabled(r.Context()) {
			return nil, sql.ErrNoRows
		}
		items, err := l.list()
		if err != nil {
			return nil, err
		}
		candidates := []Package{}
		for _, p := range items {
			if p.Kind == "text" && (r.URL.Query().Get("source") == "" || p.Source == r.URL.Query().Get("source")) {
				candidates = append(candidates, p)
			}
		}
		if len(candidates) == 0 {
			return nil, sql.ErrNoRows
		}
		p := candidates[rand.IntN(len(candidates))]
		db, err := readDB(l.path(p))
		if err != nil {
			return nil, err
		}
		defer db.Close()
		var id int64
		err = db.QueryRowContext(r.Context(), "SELECT id FROM articles ORDER BY title COLLATE NOCASE LIMIT 1 OFFSET ?", rand.IntN(p.Count)).Scan(&id)
		return Result{ID: id, Source: p.Source}, err
	}))
	mux.HandleFunc("GET /api/image/{source}/{hash}", func(w http.ResponseWriter, r *http.Request) {
		db, p, err := l.dbFor(r.PathValue("source"), "media")
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer db.Close()
		var data []byte
		if p.Parent != r.PathValue("hash") || db.QueryRowContext(r.Context(), "SELECT data FROM images WHERE name=?", r.URL.Query().Get("file")).Scan(&data) != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "image/webp")
		w.Header().Set("Cache-Control", "private,max-age=86400")
		w.Write(data)
	})
	mux.HandleFunc("GET /api/credits/{source}", api(func(r *http.Request) (any, error) {
		db, _, err := l.dbFor(r.PathValue("source"), "media")
		if err != nil {
			return nil, err
		}
		defer db.Close()
		var credit string
		err = db.QueryRow("SELECT credit FROM images WHERE name=?", r.URL.Query().Get("file")).Scan(&credit)
		return credit, err
	}))
	mux.HandleFunc("GET /api/", http.NotFound)
	mux.HandleFunc("GET /read/{source}/{id}", func(w http.ResponseWriter, r *http.Request) { http.ServeFile(w, r, filepath.Join(web, "index.html")) })
	mux.Handle("GET /", http.FileServer(http.Dir(web)))
	return http.NewCrossOriginProtection().Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
		if r.Method == "POST" && r.Header.Get("X-Knowledge") != "1" {
			http.Error(w, "expected local reader", 403)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") && r.Method == "GET" {
			l.readers.RLock()
			defer l.readers.RUnlock()
		}
		mux.ServeHTTP(w, r)
	}))
}
func env(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}
func main() {
	l, err := openLibrary(env("LIBRARY_DIR", "library"), os.Getenv("CATALOG_URL"))
	if err != nil {
		log.Fatal(err)
	}
	defer l.state.Close()
	addr := env("LISTEN", "127.0.0.1:8080")
	fmt.Println("Offline Knowledge listening on", addr)
	server := http.Server{Addr: addr, Handler: l.routes(env("WEB_DIR", "web/dist")), ReadHeaderTimeout: 10 * time.Second, IdleTimeout: 60 * time.Second}
	log.Fatal(server.ListenAndServe())
}
