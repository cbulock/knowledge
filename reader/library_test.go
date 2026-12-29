package main

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func testEdition(t *testing.T, edition string) (Package, []byte) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "source.sqlite")
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	schema, err := os.ReadFile("../contracts/edition.sql")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(string(schema) + `CREATE TABLE metadata(source,edition,kind);
 INSERT INTO articles VALUES(1,'Earth',2,'Test','The planet Earth');
 INSERT INTO search(search) VALUES('rebuild');`); err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec("INSERT INTO metadata VALUES('wiki',?,'text')", edition); err != nil {
		t.Fatal(err)
	}
	if err = db.Close(); err != nil {
		t.Fatal(err)
	}
	payload, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	p := Package{Schema: 1, Source: "wiki", Edition: edition, Kind: "text", Name: "Wikipedia", Count: 1, Size: int64(len(payload)), Hash: fmt.Sprintf("%x", sha256.Sum256(payload))}
	h, _ := json.Marshal(p)
	return p, append(append(h, '\n'), payload...)
}
func TestCatalogAndRecovery(t *testing.T) {
	dir := t.TempDir()
	first, one := testEdition(t, "one")
	second, two := testEdition(t, "two")
	second.File = "two.okp"
	remote := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/catalog.json" {
			json.NewEncoder(w).Encode([]Package{second})
			return
		}
		if r.URL.Path == "/two.okp" {
			w.Write(two)
			return
		}
		http.NotFound(w, r)
	}))
	defer remote.Close()
	open := func() *Library {
		l, err := openLibrary(dir, remote.URL+"/catalog.json")
		if err != nil {
			t.Fatal(err)
		}
		return l
	}
	l := open()
	ingest := func(data []byte) error { _, err := l.ingest(t.Context(), bytes.NewReader(data), nil); return err }
	check := func(want Package) {
		items, err := l.list()
		if err != nil || len(items) != 1 || items[0].Hash != want.Hash {
			t.Fatalf("wrong edition %v %v", items, err)
		}
		res, err := l.find(httptest.NewRequest("GET", "/api/search?q=Earth", nil))
		if err != nil || res.(map[string]any)["results"].([]Result)[0].Title != "Earth" {
			t.Fatal("search", err)
		}
	}
	if err := ingest(one); err != nil {
		t.Fatal(err)
	}
	check(first)
	l.space = func(string) (uint64, error) { return 10, nil }
	if err := ingest(two); err == nil {
		t.Fatal("expected low space rejection")
	}
	l.space = available
	check(first)
	corrupt := bytes.Clone(two)
	corrupt[len(corrupt)-1] ^= 1
	media := second
	media.Kind = "media"
	media.Parent = second.Hash
	bad, _ := json.Marshal(media)
	invalid := second
	invalid.Schema = 2
	header, _ := json.Marshal(invalid)
	for _, data := range [][]byte{corrupt, two[:len(two)/2], append(bad, '\n'), append(header, '\n')} {
		if ingest(data) == nil {
			t.Fatal("invalid update was installed")
		}
		check(first)
	}
	l.state.Close()
	l = open()
	check(first)
	req := httptest.NewRequest("POST", "/api/install/two.okp", nil)
	req.Header.Set("X-Knowledge", "1")
	w := httptest.NewRecorder()
	l.routes(t.TempDir()).ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatalf("%d %s", w.Code, w.Body.String())
	}
	l.state.Close()
	remote.Close()
	l = open()
	defer l.state.Close()
	check(second)
	if err := ingest(one); err != nil {
		t.Fatal(err)
	}
	check(first)
}
