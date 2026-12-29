# Offline Knowledge package v1

Each `.okp` starts with a UTF-8 JSON object and LF, together at most 8192 bytes. The remaining bytes are one finalized SQLite database. The digest covers the database. No sidecar files are required.

| Field | Meaning |
| --- | --- |
| `schema` | Integer 1, the reader compatibility version |
| `source`, `edition` | Stable source ID and version ID. Use 1–64 lowercase letters, numbers, hyphens or underscores, starting with a letter or number. |
| `name` | Human-readable collection name |
| `kind` | `text` or `media` |
| `count` | Positive number of articles or media files |
| `size`, `sha256` | Payload length and lowercase hex digest |
| `parent` | Media only. Digest of the required text database. |

The static catalog is an array of these objects with a relative `file` name added. Files must be in the same directory. Publish one current edition per source and kind. The builder may also report the input fingerprint and import statistics. Preserve old transfer files for manual recovery.

Both databases include a single `metadata(source,edition,kind)` record. Text uses [edition.sql](edition.sql). Media uses `images(name TEXT PRIMARY KEY, data BLOB NOT NULL, credit TEXT NOT NULL)` with WebP data. Source IDs and numeric article IDs form the stable reader path `/read/{source}/{id}`. Redirects point to canonical IDs. External content databases must be built with compatible SQLite FTS5 support.

The reader exposes same-origin JSON endpoints under `/api/`. Browse `library` or `catalog`, search `search?q=...&source=...&offset=0`, open `article/{source}/{id}` or request `random?source=...`. The directory uses `search?source=...&letter=A`. Pages contain up to 20 results. Ranked searches return at most the first 1,000 results. For installation, POST the raw package to `import` or POST to `install/{file}` for an entry from the configured catalog. Both require `X-Knowledge: 1` and accept trusted material only.
