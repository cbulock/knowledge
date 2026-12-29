# Offline Knowledge

The goal is to install a Docker container on a disconnected computer and use one
web interface to browse and search several local knowledge sources.

**Current status (December 28, 2026)** — The local project contains Simple English
Wikipedia articles and a full-text index. A reader cannot yet search from the
home page and open an article in the container. The browser expects a different
index format, and the Dockerfile leaves out the article pages.

> **Preserve the working directory.** At the time of review, `main` pointed to
> `d9503d8`. Only [`.gitignore`](../.gitignore) was tracked, and no Git remote was
> configured. The application, lockfile, dumps, and indexes were among 78
> untracked files before this README was added. Git ignores `content/wiki/`,
> `node_modules/`, and logs. A fresh checkout of that commit would contain only
> the ignore rules.

## What exists today

| Area | Implemented | Remaining gap |
| --- | --- | --- |
| Home page | A search box and a results list | No source selector, second source, or article directory |
| Wikipedia | Cached Simple English dump and extracted Markdown | Fresh download, snapshot date, and import completeness unverified |
| Search | 54 Lunr indexes covering 266,683 local article paths | Browser cannot load or interpret the generated indexes |
| Reader | Astro route, article layout, and stylesheet | No built site in the checkout, and some images require internet access |
| Docker | Static server for `public/` on container port 8080 | No article pages, offline image archive, or offline installation procedure |

## Local data inventory

The dump files were last modified on March 29, 2025 and the numbered indexes on
April 6, 2025. These are local file dates. The filenames use `latest` and do
not identify a specific Wikimedia release.

| Location | Contents | Bytes |
| --- | --- | ---: |
| `dumps/simplewiki-latest-pages-articles.xml.bz2` | Compressed dump | 317,085,158 |
| `dumps/simplewiki-latest-pages-articles.xml` | Expanded XML with database name `simplewiki` | 1,509,697,758 |
| `content/wiki/` | 266,729 Markdown files | 737,252,028 |
| `public/search/index-0.json` through `index-53.json` | Title and body indexes | 1,905,376,365 |
| `public/search-index.json` | Separate title-only index with 5,000 entries | 1,404,386 |

These files occupy about **4.47 GB** in decimal units, including both copies of
the dump. The size of a finished offline image is unknown.

The review compared every numbered index's `documents[].slug` against paths
under `content/wiki/` without the `.md` extension. The first 53 indexes contain
5,000 entries each and the final one contains 1,683. All 266,683 paths are
unique and point to existing files. The 46 additional Markdown files have
`Name clash` suffixes. Each is byte-for-byte identical to its counterpart.

This confirms coverage of the local files. It does not establish how much of
the source dump was imported or whether browser searches return correct results.

## How an article reaches the reader

The article **Stellar birthline** illustrates where the current pieces connect
and where the path stops.

| Step | What the review found |
| --- | --- |
| Extraction | The article exists at `content/wiki/00/00/Stellar_birthline.md`. |
| Indexing | `public/search/index-0.json` records the slug `00/00/Stellar_birthline` and title `00/00/Stellar birthline`. |
| Home page | The browser requests `index.json`, which is absent. It expects a `path` property for the result link, which the numbered index lacks. |
| Article route | Astro uses the filename alone to define `/wiki/Stellar_birthline`. The two storage directories are absent from the URL. |
| Container | The Dockerfile copies the index and home page, but no rendered article exists under `public/`. Following the intended URL would have no HTML file to serve. |

### Import and extraction

[`sync-wikipedia.js`](../sync-wikipedia.js) uses the existing XML first. If it is
missing, the script expands the cached BZ2 archive. Only when both are missing
does it request a new dump from Wikimedia. Repeating a sync with the cached XML
reuses the same snapshot. The script checks file existence without verifying
download integrity or freshness.

The fresh download path needs testing. It calls `res.body.getReader()`, but the
installed `node-fetch` 2.7.0 supplies a Node stream. The package is present
through another dependency and is missing from the direct dependencies.

The importer uses `dumpster-dip`, `wtf_wikipedia`, and the Markdown plugin. It
excludes redirects, allows disambiguation pages, and skips missing or omitted
text and Markdown shorter than 50 characters. Despite the function name
`convertToHTML`, the callback returns Markdown. The script renames the output
from `.txt` to `.md` and invokes the search index build.

[`parse-doc.js`](../parse-doc.js) contains a separate HTML exporter for
`public/content/`. No current npm script invokes it, and that directory is absent.

### Index generation and browser search

[`scripts/build.js`](../scripts/build.js) walks the Markdown tree and sends batches
to [`scripts/worker.js`](../scripts/worker.js) using Piscina. The worker converts
Markdown to searchable text with Marked and `html-to-text`. It derives titles
from the whole relative path, so directory names appear in titles. Lunr indexes
the title and body, using the slug as the document reference.

The [home page](../public/index.html) and [search client](../public/search.js) have
three separate integration gaps.

- The client fetches one `index.json`. The builder writes numbered files under
  `public/search/`. The separate `search-index.json` is also unused.
- The client expects `docs` containing `id`, `path`, and `title`. The builder
  writes `documents` containing `slug` and `title` alongside the Lunr index.
- The page loads only `search.js`. It never loads the browser's `lunr` library,
  and the input accepts queries before the index is ready.

### Article rendering and navigation

[`astro.config.mjs`](../astro.config.mjs) selects static output. The
[article route](../src/pages/wiki/%5Bslug%5D.astro) enumerates Markdown filenames,
uses `dumpster-dip/nested-path` to locate each file, and renders it with Marked.
The [layout](../src/layouts/wiki.astro) links to [the stylesheet](../public/styles/wiki.css),
Home, and All Articles. There is no listing route for the All Articles link at
`/wiki`.

Three cases need browser verification.

- The extractor writes JSON-quoted Markdown. The route replaces escaped newlines
  only, and the index worker reads the raw file. Check for stray quotes and escapes.
- Some 47,088 indexed paths contain a percent sign. Check how names such as
  `Dallas_City%252C_Illinois.md` survive URL encoding and file lookup.
- The Stellar birthline article contains relative article links and a diagram
  hosted on `wikipedia.org`. No local copy of that diagram was found.

### Docker packaging

The [Dockerfile](../Dockerfile) starts from `node:20-alpine`, installs `serve`
globally with npm, copies `public/` into the image, and starts the file server on
port 8080. [`.dockerignore`](../.dockerignore) excludes only dependencies and logs.

A clean build needs access to the base image and the npm package. The server
command itself does not download Wikipedia at startup. The image recipe never
runs Astro or copies its `dist/` output, so building the site separately would
still leave the article pages outside the image. The project has no exported
image or installation bundle for a disconnected machine.

## Development commands

These commands come from [`package.json`](../package.json). They describe the
existing development workflow and assume the project dependencies are available.
The [lockfile](../package-lock.json) records Astro 5.5.6 and Lunr 2.3.9. Extraction
and indexing use development dependencies.

| Command | Effect |
| --- | --- |
| `npm run sync:wikipedia` | Reuses or downloads the dump, extracts articles, renames files, and requests an index rebuild. |
| `npm run build:index` | Reads the existing article tree and writes numbered indexes under `public/search/`. |
| `npm run dev` | Starts the Astro development server. |
| `npm run build` | Builds the static site. It does not run Wikipedia sync or indexing. |
| `npm run preview` | Serves an existing Astro build locally. |

The sync and indexing commands write to the existing data directories. The
review did not run them. The checkout contains generated Astro metadata in
`.astro/` and lint settings in [`.eslintrc`](../.eslintrc). No test suite, npm test
or lint script, CI workflow, or built `dist/` directory was present.

## What would demonstrate offline readiness

The review covered source files, Git state, and local data. A fresh import,
Astro build, browser session, and Docker installation remain untested. The
following checks describe the intended result once an offline package exists.

1. Start with Docker installed, no cached project image, and internet access disabled.
2. Install and start the application using only the supplied local files.
3. Open the main interface, select Wikipedia, and search for **Stellar birthline**.
4. Read the article, follow an internal link, and open a title with punctuation.
5. Check the browser network log for external requests, including article images.
6. Restart the container while disconnected and repeat the search and reading checks.
