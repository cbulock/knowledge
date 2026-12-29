package main

import (
	"net/http/httptest"
	"testing"
)

func TestShelfRoutes(t *testing.T) {
	t.Setenv("SHELF_ENDPOINT", "http://127.0.0.1:8091")
	l, err := openLibrary(t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	defer l.state.Close()
	handler := l.routes(t.TempDir())
	for _, tc := range []struct {
		method, path string
		code         int
	}{
		{"GET", "/api/library", 200},
		{"POST", "/api/shelf/settings", 403},
		{"POST", "/api/shelf/upload", 403},
		{"GET", "/api/shelf/hidden%2Fpath", 404},
	} {
		r := httptest.NewRequest(tc.method, tc.path, nil)
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, r)
		if res.Code != tc.code {
			t.Errorf("%s returned %d", tc.path, res.Code)
		}
	}
}
