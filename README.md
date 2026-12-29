# Offline Knowledge

Build a searchable library on your own computer and keep using it without an internet connection. Save public guides, maps and Wikipedia alongside your own PDFs and notes. Search across collections, open a PDF at the matching page, or browse a downloaded atlas.

The repository includes the app and a [catalog of publisher links](docs/sources.md). Downloads and personal documents are stored in your local Docker volume.

[Quick start](#quick-start) · [Available sources](#available-sources) · [Storage and updates](#storage-and-updates) · [Offline installation](deploy/OFFLINE.md) · [Troubleshooting](#troubleshooting)

## Quick start

You'll need Git, Docker Desktop or Docker Engine with Compose v2, and internet access for the first build. Docker builds the entire app, including the PDF reader and English text recognition tools.

> [!IMPORTANT]
> **Start with manual downloads.** The default configuration schedules every public collection, which can use **over 200 GB** before updates and backups. The steps below start with an empty library so you can try one document first.

### 1. Get the app

```sh
git clone https://github.com/cbulock/knowledge.git
cd knowledge/deploy
```

### 2. Pause automatic downloads

Create a file named `.env` beside `compose.yaml` in the `deploy` folder. For a fresh clone, run the command for your shell.

**macOS or Linux**

```sh
printf 'SHELF_AUTO=0\n' > .env
```

**Windows PowerShell**

```powershell
Set-Content -Path .env -Value 'SHELF_AUTO=0' -Encoding ascii
```

Run `docker compose config` and check that the reader environment shows `SHELF_AUTO: "0"`. If you see `"1"`, check the file location and any `SHELF_AUTO` value set in your shell before starting.

### 3. Start the reader

Build and start the service from the same `deploy` folder.

```sh
docker compose up --build -d
docker compose ps
```

Open [Manage library](http://127.0.0.1:8080/?library=1). On a new installation you'll see **0 documents on server** and **Automatic downloads are paused on this server.** The **Missing** count includes sources you haven't downloaded yet.

The reader uses port `8080` and the local archive viewer uses `8081`. Both listen on the host's loopback address. **There is no login.** Anyone who can reach the reader can view personal files and manage downloads. Keep both ports private. For a headless server, see the [SSH tunnel example](deploy/OFFLINE.md#raspberry-pi-4-with-64-bit-linux).

### 4. Try one document

- **From a publisher** — Under **All collections**, expand **Household skills**. Select **Download** beside **Michigan produce storage chart** from MSU Extension. When it says **On server**, open the [Directory](http://127.0.0.1:8080/) and search for `apples`. Open the chart to see the match highlighted.
- **From your computer** — Select **Add document** and choose a PDF (up to 256 MiB) or UTF-8 text file (up to 32 MiB). For a quick test, save `Pack a spare flashlight.` in `checklist.txt`, add it, then search for `flashlight`.

You can close the browser while downloads run. Return to **Manage library → On server** to see saved documents. **Check now** queues every enabled source in a collection, so use the individual **Download** button for a small trial.

## Available sources

The [full catalog](docs/sources.md) lists **66 sources in 13 public collections**, plus a **Personal library** for your own documents. One source can supply a single guide, hundreds of maps or an entire encyclopedia. Most guides cover the United States, and several focus on Michigan. Select a collection below for the complete list of titles and publisher links.

| Collection | Sources | Examples and publishers |
| --- | ---: | --- |
| [Emergency preparedness](docs/sources.md#emergency-preparedness) | 3 | American Red Cross winter storms, FEMA hazard guides, FDNY apartment preparedness for New York City |
| [Medical and first aid](docs/sources.md#medical-and-first-aid) | 3 | FDA power outage workbook for medical devices, American Heart Association CPR guide, Stop the Bleed posters |
| [Water and sanitation](docs/sources.md#water-and-sanitation) | 8 | EPA and CDC drinking water guidance, septic systems, Michigan EGLE well records by county |
| [Food and agriculture](docs/sources.md#food-and-agriculture) | 10 | USDA home canning, FoodSafety.gov outage charts, extension guides to seeds and poultry, NOAA Michigan frost dates |
| [Energy and heating](docs/sources.md#energy-and-heating) | 4 | U.S. Department of Energy insulation and battery storage guides, EPA wood heating guidance, Windsor stove manual |
| [Home and equipment repair](docs/sources.md#home-and-equipment-repair) | 8 | Kansas State home maintenance, Honda EU2200i manuals by serial range, Zoeller sump pump manual |
| [Transportation](docs/sources.md#transportation) | 4 | NHTSA and Michigan State Police winter driving guides, Michigan DOT bicycle maps, Honda GX160 and GX200 manual |
| [Navigation](docs/sources.md#navigation) | 4 | OpenStreetMap U.S. street atlas, USGS topographic sheets by state, Michigan DNR forest roads and inland lakes |
| [Nature and wildlife](docs/sources.md#nature-and-wildlife) | 4 | Michigan DNR tree identification, Michigan health department tick guides and regional fish advisories |
| [Communications](docs/sources.md#communications) | 4 | NOAA weather radio county codes and frequencies, National Weather Service transmitter lists and Midland WR-120 troubleshooting |
| [Household skills](docs/sources.md#household-skills) | 5 | Extension guides to clothing repair, pantry staples, budget cooking and produce storage |
| [General reference](docs/sources.md#general-reference) | 4 | English and Simple English Wikipedia with images, English Wiktionary, OpenStax Astronomy preface |
| [Supplemental archives](docs/sources.md#supplemental-archives) | 5 | iFixit repair guides and Stack Exchange archives for Home Improvement, Bicycles, Gardening and Cooking |
| Personal library | Local | Your PDFs, scanned manuals and plain text notes |

Expand a collection in **Manage library** to see each title, publisher and download status. The [source registry](collections/sources.py) lists the URLs and formats. Publishers can move or restrict files. Saved copies reflect their publication dates, and time-sensitive guidance can change.

### Finding things offline

- **PDFs** — Open a result to jump to a match. Use **Ctrl+F** or **⌘F** to search within the document, **Enter** and **Shift+Enter** to move between matches, and **Escape** to close search. Browse thumbnails, jump to a page, pinch to zoom or press **0** to fit the width. Opening from the Directory resumes reading in the same browser. A quick search keeps your place until you navigate.
- **Scans** — English text recognition runs locally in the background for new and existing scans, even with scheduled downloads paused. Check progress in **Manage library**. Open **Document details** for the original file and extracted text. [Recognition limits](deploy/COLLECTIONS.md#offline-pdf-processing) apply to handwriting, small labels and mixed pages.
- **Wikipedia and Wiktionary** — Download an edition under **General reference**. Use the **Wikipedia** shortcut to open an installed encyclopedia or select an edition in search to browse A–Z. Global search includes articles. The main Directory lists documents. The standard editions use Kiwix archives and need no custom build.
- **Maps and archives** — Under **Navigation → Topographic states**, choose states before downloading US Topo. Michigan is selected initially. Search downloaded sheets by name or coordinates such as `42.96, -85.67`. The street atlas and supplemental archives use **Open offline archive** on port `8081`. The atlas has its own place search.

## Storage and updates

Docker stores the library in a named volume mounted at `/library`. Check free space in **Manage library** and on your host or Docker Desktop disk. In a [sample inventory](deploy/COLLECTIONS.md#first-start), the U.S. atlas was about 17 GB and Michigan topographic sheets totaled 52 GB. Updating English Wikipedia can require over 100 GB of extra space while the current edition remains available.

**Choose what to keep current.** Under **All collections**, set unwanted collections to **Manual** or clear **Updates** beside individual sources. Clearing **Enabled** hides a collection and keeps its saved files on disk. To start scheduled checks, change `SHELF_AUTO=0` to `SHELF_AUTO=1` in `deploy/.env` and run `docker compose up -d` from `deploy`. Switching back to `0` pauses schedules. Already queued downloads can continue.

| Task | Command or action |
| --- | --- |
| Stop and resume | Run `docker compose stop` and later `docker compose start` from `deploy`. |
| Update the app | From `deploy`, run `git pull --ff-only` followed by `docker compose up --build -d`. |
| Back up personal files | Use **Manage library → Personal library → Back up documents**. Keep the ZIP private. |
| Back up everything | Stop the reader and back up the entire named volume. **Avoid `docker compose down -v` unless you want to delete the volume.** |
| Set up a disconnected computer | Transfer the [Docker image](deploy/OFFLINE.md) and [signed collections](deploy/COLLECTIONS.md#backup-and-transfer). Personal backups transfer separately. |

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Reader won't start | Run `docker compose logs --tail=100 reader` from `deploy`. If port 8080 is busy, change the mapping in `compose.yaml` to `127.0.0.1:18982:8080` and rerun `docker compose up -d`. Open [the alternate address](http://127.0.0.1:18982/). |
| A download failed | Open **Needs attention** to read the error. Check disk space and the publisher link, then use **Retry**. A failed update can leave the last copy available. |
| No package catalog configured | This is normal for the built-in collections. **Import package** and `CATALOG_URL` are for [custom Wikipedia editions](docs/custom-editions.md). |
| Atlas or archive won't open | Allow a few seconds after installation. Check that port `8081` is reachable from your browser. See [viewer port settings](deploy/COLLECTIONS.md#first-start) if you changed it. |

## Development and verification

For the full app, use the Docker setup above. To work on the web interface or standalone Go reader, run these commands from the repository root with Node.js 24.19 and Go 1.26 or newer.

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

Run the resulting executable from the repository root with `WEB_DIR=web/dist`, `LIBRARY_DIR=library` and `LISTEN=127.0.0.1:8080`, which are the defaults. For live UI development run `npm run dev` alongside that service. The Astro development server proxies the API to port 8080.

For Chromium tests run `npx playwright install chromium` or set `CHROMIUM_PATH`. Set `READER_URL` to a disposable reader origin with no trailing slash. With an empty library, set `IMPORT_TEST=1` and run `npm run test:browser` to install fixtures. Unset it and repeat for reader checks. Set `FULL=1` instead to check an installed Simple English edition with the two acceptance images.

See the [collection and PDF test instructions](docs/collections-verification.md#repeat-the-checks) for the full Docker service and [verification results](docs/verification.md) for the scope of local tests. The [original inventory](docs/original-inventory.md) records the earlier prototype. Its root `src/`, `public/`, `scripts/` and legacy sync/index commands are preserved for comparison. They are outside the new reader build. Do not use the old sync command to refresh a library.
