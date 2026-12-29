package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// The companion worker is local to the container. Standalone v1 readers remain usable.
func shelfEnabled() bool { return os.Getenv("SHELF_ENDPOINT") == "http://127.0.0.1:8091" }
func shelfRoutes(mux *http.ServeMux) {
	if !shelfEnabled() {
		return
	}
	target, _ := url.Parse(os.Getenv("SHELF_ENDPOINT"))
	proxy := httputil.NewSingleHostReverseProxy(target)
	proxy.Transport = &http.Transport{ResponseHeaderTimeout: 5 * time.Minute}
	proxy.ModifyResponse = func(res *http.Response) error {
		// Even when opened directly, archive SVGs must never be active documents.
		if res.Header.Get("Content-Type") == "image/svg+xml" {
			res.Header.Set("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'")
		}
		return nil
	}
	serve := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "GET" && r.Method != "POST" {
			http.Error(w, "Unsupported method", 405)
			return
		}
		if strings.Contains(r.URL.EscapedPath(), "%") || strings.Contains(r.URL.Path, "..") {
			http.NotFound(w, r)
			return
		}
		proxy.ServeHTTP(w, r)
	})
	mux.Handle("GET /api/shelf/", serve)
	mux.Handle("POST /api/shelf/", serve)
}
func shelfGet(ctx context.Context, path string, dst any) error {
	req, err := http.NewRequestWithContext(ctx, "GET", os.Getenv("SHELF_ENDPOINT")+"/api/shelf/"+path, nil)
	if err != nil {
		return err
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return errors.New("document service unavailable")
	}
	return json.NewDecoder(res.Body).Decode(dst)
}
func generalEnabled(ctx context.Context) bool {
	if !shelfEnabled() {
		return true
	}
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	var v struct {
		Groups []struct {
			ID      string
			Enabled int
		}
	}
	if shelfGet(ctx, "groups", &v) == nil {
		for _, group := range v.Groups {
			if group.ID == "reference" {
				return group.Enabled != 0
			}
		}
	}
	return true
}
func shelfSearch(ctx context.Context, q, group, letter string, offset int) ([]Result, error) {
	if !shelfEnabled() {
		return nil, nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var rows []struct {
		ID                                                   int64
		Title, Grp, Publisher, Snippet, Kind, Entry, Version string
		Digest                                               string
		Page, Pages, Preferred                               int
	}
	params := url.Values{"q": {q}, "group": {group}, "letter": {letter}, "limit": {strconv.Itoa(offset + 21)}}
	if q == "" {
		params.Set("offset", strconv.Itoa(offset))
		params.Set("limit", "21")
	}
	if err := shelfGet(ctx, "search?"+params.Encode(), &rows); err != nil {
		return nil, err
	}
	var hits []Result
	for i, row := range rows {
		rank := -5000.0 + float64(i)
		if row.Grp == "archives" {
			rank = 1000 + float64(i)
		} else if row.Grp == "reference" && row.Entry != "" && strings.EqualFold(row.Title, q) {
			rank = -31000
		} else if row.Grp == "reference" {
			rank = -500 + float64(i)
		} else if row.Preferred != 0 {
			rank = -40000 + float64(i)
		}
		name := row.Publisher
		if row.Grp == "archives" {
			name = "Supplemental · " + name
		}
		if row.Version != "" {
			name += " · " + row.Version
		}
		hit := Result{
			ID: row.ID, Title: row.Title, Source: "@" + row.Grp, Name: name,
			Snippet: row.Snippet, Rank: rank, Page: row.Page, Entry: row.Entry, Kind: row.Kind,
		}
		if row.Kind == "pdf" {
			hit.Pages, hit.Digest = row.Pages, row.Digest
		}
		hits = append(hits, hit)
	}
	return hits, nil
}
