# Offline Knowledge

A self-hosted offline library for household preparedness. Search public guides, equipment manuals, maps, local documents and Wikipedia in one reader. The Docker image includes the Astro interface, Go reader, collection worker and PDF tools. Wikipedia and Wiktionary articles open directly in Knowledge from Kiwix ZIM files. The street atlas and supplemental archives use a separate viewer.

## Start the reader

**Storage and bandwidth** — All 14 collections start enabled. The server starts downloading automatically. The large sources alone can exceed 200 GB before update space, rollback copies or personal documents. For a small trial, set `SHELF_AUTO=0` in the Compose environment before starting, then use **Manage library → Collections → Check** on individual sources. See [collection setup, schedules and signed transfers](deploy/COLLECTIONS.md).

For an offline machine, use the [transfer and installation instructions](deploy/OFFLINE.md). To build locally with Docker Desktop or Docker Engine and Compose, run from the repository root.

```sh
docker compose -f deploy/compose.yaml up --build -d
```

Open the [Directory](http://127.0.0.1:8080/) to browse documents across enabled collections. On phones, use the header menu to choose a collection. Open [Manage library](http://127.0.0.1:8080/?library=1) to select sources and update intervals. Use **Add document** for personal PDFs or text. For a separate `.okp` edition, import text first, then its matching images if desired. Library data lives in a named Docker volume. Keep a copy of your packages outside Docker for recovery.

The default binding is loopback. This is a single-owner application. Anyone with access to the service can install data. Use trusted packages and keep the service private. A checksum detects transfer errors but cannot authenticate a publisher. One container must own each writable library volume.

## Read a PDF

Open a PDF from the Directory to resume reading on this browser. Browse thumbnails, enter a page number or scroll through the document. Pinch to zoom on a touch screen. Use **+** and **−** to zoom, **0** to fit the width and **Page Up** or **Page Down** to change pages.

Library search opens the matching page and highlights the words it finds. Use **Ctrl+F** or **⌘F** to search again, **Enter** and **Shift+Enter** to move between matches, and **Escape** to close Find. A quick lookup keeps your previous reading position until you navigate. **Clear history** removes saved positions.

Open **Document details** for the original download, source information, extracted text and related map links. English text recognition runs locally for existing and new scans. You can read the original while processing continues. See [offline PDF processing](deploy/COLLECTIONS.md#offline-pdf-processing) for progress and limitations.

## Try a small library

The [collection verification notes](docs/collections-verification.md) cover disconnected imports, household transfer checks, map coverage and the limits of the workstation tests.

On a connected build computer with Node.js 24.19 or a compatible recent Node 24 release, install dependencies and generate the sample collections.

```sh
npm ci
npm run fixtures
```

Open `artifacts/samples/catalog.json` to identify the current files. Import the Simple English text, its image package and the second text package. The second source is test data with a deliberately duplicated title and article ID. The two illustrations here are test images.

Try searching for **Earth**, **C++** or **effective temperature and luminosity**. Browse the directory or use Random article. The last six articles are stored in the current browser and can be cleared under **Recently read** in the sidebar.

## Read Wikipedia offline

Open **Manage library → General reference** and choose **Check** for Simple English Wikipedia, English Wikipedia or Wiktionary. Choose **Wikipedia** in the sidebar or phone header to open the offline main page. Knowledge prefers English Wikipedia when both editions are installed. Global search includes Wikipedia articles, while the main Directory lists documents. Select an edition in search to browse its A–Z index, search the full text or open a random article. Images and article links come from the same local edition. Links marked ↗ open external sources and can require internet access.

## Build an optional custom Wikipedia edition

Use an expanded Wikimedia pages-articles XML file containing one current revision per page. Keep an untouched copy of the source dump. Choose a unique lowercase edition ID on every release. One builder should publish to an output directory at a time.

```sh
npm run edition -- dumps/simplewiki-latest-pages-articles.xml artifacts/catalog simplewiki local-2025 "Simple English Wikipedia"
```

The builder reads the XML twice. It maps page IDs and redirects, then converts articles in batches and builds the SQLite FTS5 index. It prints the input fingerprint, counts, unresolved redirects and output hash. Allow disk space for both the staging database and the final package. Only publish files listed in the completed catalog.

The renderer supports wiki links, common formatting, headings, lists, infoboxes, figures, tables and many equations. It implements a subset of MediaWiki. Complex templates, reference lists, nested tables and unusual math can lose details. Unsupported formulas fall back to source notation. Non-article namespaces are omitted. Check new sources before publishing them. Keep original credits and license details with distributed material.

The [builder image](deploy/builder.Dockerfile) runs the same pipeline. Build it on the preparation machine. Mount the source directory read-only at `/input` with `dump.xml` and a writable directory at `/output`.

```sh
docker build -t offline-knowledge-builder -f deploy/builder.Dockerfile .
docker run --rm --network none -v /absolute/input:/input:ro -v /absolute/output:/output offline-knowledge-builder
```

## Optional images

XML does not include image files. For a local build, provide a JSON object mapping the original media name to a local file and credit. Paths are relative to the JSON file. The builder converts the images to WebP. Each media package represents a complete selection for a specific text database.

```json
{
  "Example.png": { "path": "example.png", "credit": "Creator, source, license and modifications" }
}
```

```sh
npm run media -- artifacts/catalog simplewiki credits.json
```

For Wikimedia Commons, set `WIKI_AGENT` to an identifying user agent with contact information. This example requests just the two acceptance images. Omitting the names requests every referenced file and can take days. Review rights, credits and the missing-file report before distribution.

```sh
npm run media -- artifacts/catalog simplewiki --commons "The Blue Marble (remastered).jpg" "HR Diagram Stellar birthline.png"
```

To build all referenced images, run `npm run media -- artifacts/catalog simplewiki --commons`. This produces still WebP images up to 960 pixels wide. The builder batches Commons metadata requests, downloads at most two images at once and pauses on rate limits. Files without a supported license, source or creator are recorded alongside unavailable files in `.gaps.ndjson`.

Full builds save progress every 20 references in `.media-cache` beside the catalog directory. Check the edition's `.progress.json` for counts, the projected package size in bytes and any retry time. Run the same command after an interruption to reuse the saved images. Keep the cache until the build finishes. Allow space for a cached copy of the text database and two copies of the media package (checkpoint and release). The catalog switches only after the inventory is complete and the database passes verification.

## Publish and update

Copy the versioned files to a static host first, then replace `catalog.json` last. Set `CATALOG_URL` to the full catalog URL reachable from the container and recreate the service. For a catalog on the host using Docker Desktop, the host name inside the container is `host.docker.internal`. The reader needs no catalog connection to start or use installed content.

In **Manage library**, use **Refresh** and choose **Download** or **Update**. Keep the page open while the transfer runs. The reader stages content on disk, verifies the length, checksum and schema, opens the edition and switches the local catalog in a transaction. An interrupted update leaves the previous edition active. A replacement text database invalidates unmatched media. Restore an older edition by importing its saved packages. The [package contract](contracts/README.md) describes the files.

## Development and verification

```sh
npm ci
npm run check
npm test
npm run fixtures
npm run build
cd reader
go test ./...
go vet ./...
go build -o ../dist/reader .
```

Use Go 1.26 or newer. Run the resulting executable from the repository root with `WEB_DIR=web/dist`, `LIBRARY_DIR=library` and `LISTEN=127.0.0.1:8080`, which are the defaults. For live UI development run `npm run dev` alongside that service. The Astro development server proxies the API to port 8080.

For Chromium tests run `npx playwright install chromium` or set `CHROMIUM_PATH`. Set `READER_URL` to a disposable reader origin with no trailing slash. With an empty library, set `IMPORT_TEST=1` and run `npm run test:browser` to install fixtures. Unset it and repeat for reader checks. Set `FULL=1` instead to check an installed Simple English edition with the two acceptance images.

See [verification results](docs/verification.md) for the scope of local tests. The [original inventory](docs/original-inventory.md) records the earlier prototype. Its root `src/`, `public/`, `scripts/` and legacy sync/index commands are preserved for comparison. They are outside the new reader build. Do not use the old sync command to refresh a library.
