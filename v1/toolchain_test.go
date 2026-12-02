package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRenderHomepageGoRendersAllSlidesWithoutMarkers(t *testing.T) {
	v1Root, err := projectRoot()
	if err != nil {
		t.Fatal(err)
	}
	indexRaw, err := os.ReadFile(filepath.Join(v1Root, "index.html"))
	if err != nil {
		t.Fatal(err)
	}
	slidesRaw, err := os.ReadFile(filepath.Join(v1Root, "src", "data", "slides.json"))
	if err != nil {
		t.Fatal(err)
	}
	mediaRaw, err := os.ReadFile(filepath.Join(v1Root, "src", "data", "component-media.json"))
	if err != nil {
		t.Fatal(err)
	}
	var slides []slideRecord
	if err := json.Unmarshal(slidesRaw, &slides); err != nil {
		t.Fatal(err)
	}
	var mediaMap map[string]mediaRecord
	if err := json.Unmarshal(mediaRaw, &mediaMap); err != nil {
		t.Fatal(err)
	}

	rendered := renderHomepageGo(string(indexRaw), slides, mediaMap, "/")
	for _, marker := range []string{"<!-- hero-toggle -->", "<!-- component-screens -->", "<!-- component-index -->"} {
		if strings.Contains(rendered, marker) {
			t.Fatalf("unreplaced marker %q in rendered homepage", marker)
		}
	}
	if got := strings.Count(rendered, `data-slide-chapter="`); got != 8 {
		t.Fatalf("data-slide-chapter count = %d, want 8", got)
	}
	if strings.Contains(rendered, `data-h3-globe`) {
		t.Fatalf("homepage should not include slow H3 globe on #join")
	}
	if !strings.Contains(rendered, `$1 Trillion`) {
		t.Fatalf("homepage opening slide missing $1 Trillion mission text")
	}
	if !strings.Contains(rendered, `class="top-join-cta" href="#join" data-slide-join>Join Trade Group</a>`) {
		t.Fatalf("missing bottom-right Join Trade Group CTA")
	}
	if got := strings.Count(rendered, `<span class="site-menu-tag">(join for access)</span>`); got != 9 {
		t.Fatalf("menu (join for access) tag count = %d, want 9", got)
	}
}

func TestInjectBuiltAssetsRewritesScriptAndAddsCSS(t *testing.T) {
	html := `<!doctype html><html><head><title>T</title></head><body><script type="module" src="/src/home.ts"></script></body></html>`
	out := injectBuiltAssets(html, map[string]esbuildEntryAsset{
		"src/home.ts": {JS: "/assets/home-ABC.js", CSS: "/assets/home-ABC.css"},
	})
	if !strings.Contains(out, `<link rel="stylesheet" crossorigin href="/assets/home-ABC.css" />`) {
		t.Fatalf("missing injected CSS link: %s", out)
	}
	if !strings.Contains(out, `<script type="module" crossorigin src="/assets/home-ABC.js"></script>`) {
		t.Fatalf("missing rewritten JS tag: %s", out)
	}
}

func TestFindMissingBlobsFastUsesBatchEndpoint(t *testing.T) {
	h1 := strings.Repeat("a", 64)
	h2 := strings.Repeat("b", 64)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/api/code/blobs/missing" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"missing":["` + h2 + `"],"cached":1,"checked":2}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	missing, err := findMissingBlobsFast(srv.Client(), srv.URL, "tok", []string{h1, h2})
	if err != nil {
		t.Fatal(err)
	}
	if missing[h1] || !missing[h2] || len(missing) != 1 {
		t.Fatalf("unexpected missing map: %#v", missing)
	}
}
