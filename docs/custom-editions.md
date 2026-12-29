# Custom Wikipedia editions

For the standard Wikipedia and Wiktionary downloads, follow the [reader quick start](../README.md#quick-start) and open **Manage library → General reference**. Use this guide to build your own SQLite-based `.okp` packages from Wikipedia XML or to try the small test fixtures.

Run the commands from the repository root. Use **Manage library → Import package** for each `.okp` file, starting with the text package.

## Try a small library

The [collection verification notes](collections-verification.md) cover disconnected imports, household transfer checks, map coverage and the limits of the workstation tests.

On a connected build computer with Node.js 24.19 or a compatible recent Node 24 release, install dependencies and generate the sample collections.

```sh
npm ci
npm run fixtures
```

Open `artifacts/samples/catalog.json` to identify the current files. Import the Simple English text, its image package and the second text package. The second source is test data with a deliberately duplicated title and article ID. The two illustrations here are test images.

Try searching for **Earth**, **C++** or **effective temperature and luminosity**. Browse the directory or use Random article. The last six articles are stored in the current browser and can be cleared under **Recently read** in the sidebar.

## Build a Wikipedia edition

Run `npm ci` first if you skipped the samples. Use an expanded Wikimedia pages-articles XML file containing one current revision per page. Keep an untouched copy of the source dump. Choose a unique lowercase edition ID on every release. One builder should publish to an output directory at a time.

```sh
npm run edition -- dumps/simplewiki-latest-pages-articles.xml artifacts/catalog simplewiki local-2025 "Simple English Wikipedia"
```

The builder reads the XML twice. It maps page IDs and redirects, then converts articles in batches and builds the SQLite FTS5 index. It prints the input fingerprint, counts, unresolved redirects and output hash. Allow disk space for both the staging database and the final package. Only publish files listed in the completed catalog.

The renderer supports wiki links, common formatting, headings, lists, infoboxes, figures, tables and many equations. It implements a subset of MediaWiki. Complex templates, reference lists, nested tables and unusual math can lose details. Unsupported formulas fall back to source notation. Non-article namespaces are omitted. Check new sources before publishing them. Keep original credits and license details with distributed material.

The [builder image](../deploy/builder.Dockerfile) runs the same pipeline. Build it on the preparation machine. Mount the source directory read-only at `/input` with `dump.xml` and a writable directory at `/output`.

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

Copy the versioned files to a static host first, then replace `catalog.json` last. In `deploy/.env`, set `CATALOG_URL` to the full catalog URL reachable from the container and recreate the service. For a catalog on the host using Docker Desktop, the host name inside the container is `host.docker.internal`. The reader needs no catalog connection to start or use installed content.

In **Manage library**, use **Refresh** and choose **Download** or **Update**. Keep the page open while the transfer runs. The reader stages content on disk, verifies the length, checksum and schema, opens the edition and switches the local catalog in a transaction. An interrupted update leaves the previous edition active. A replacement text database invalidates unmatched media. Restore an older edition by importing its saved packages. The [package contract](../contracts/README.md) describes the files.
