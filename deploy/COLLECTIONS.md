# Household collections

The Docker image runs the web reader, scheduler, document importer, PDF renderer and archive viewer on one server. Scheduled ingestion needs internet access to the original publishers. Searching, reading, local imports and signed transfer installation work offline. The application image contains the catalog and tools. Content lives in the library volume.

## First start

Run `docker compose -f deploy/compose.yaml up --build -d` from the checkout. Open [Manage library](http://127.0.0.1:8080/?library=1). Both ports bind to loopback. Use a private computer or tunnel both ports. Everyone who can reach the reader can read personal documents and manage the library. There is no login.

**Automatic downloads are off by default.** All 14 collections are available. Use **Download** beside a single source to save it. Manual downloads, remaining batches of queued jobs and local text recognition continue with schedules off. Turn off **Updates** for a source to interrupt its download.

**Plan disk space before enabling schedules.** Expect over 200 GB for the major sources alone. The sampled U.S. atlas was 16,601,605,855 bytes. The USGS inventory listed 1,329 Michigan sheets totaling 52,151,518,794 bytes including borders. An English Wikipedia replacement can need well over 100 GB in addition to the active edition. Allow for a previous edition, working files, indexes, transfers and backups. Check actual host capacity as well as Docker's virtual disk. **Manage library** shows free space inside the container and logical document sizes per collection. Shared objects, prior editions, partial downloads and indexes can make physical disk usage different.

To opt in, first select the sources and schedules you want under **Manage library → All collections**. Set unwanted collections to **Manual** or clear **Updates** for individual sources. Add `SHELF_AUTO=1` to `deploy/.env` and rerun `docker compose -f deploy/compose.yaml up -d` from the checkout. For a direct Docker run, pass `-e SHELF_AUTO=1` when creating the container. Only the value `1` enables scheduling. Existing installations that relied on the old default need this setting after upgrading. Use `SHELF_AUTO=0` to pause schedules again.

The default free-space reserve is 1 GiB. Set `SHELF_RESERVE_BYTES` to increase it.

For offline installation, follow [the image transfer steps](OFFLINE.md). If forwarding the viewer to a different port, set `ARCHIVE_PUBLIC_PORT` to the browser-facing port and publish that port to container port 8081. Keep the reader and archive viewer on separate origins. The viewer can take a few seconds to pick up an installed archive.

## Collection controls

In **Manage library**, **On server** lists individual documents whose files exist and match the recorded size. One source can provide multiple documents. **Missing** shows sources with no saved documents or an unavailable file. **Needs attention** shows failed checks and unavailable files. A failed update can leave an older copy on the server.

Expand a collection under **All collections** to manage its schedule. **Enabled** controls visibility and scheduling. Disabling preserves downloads. The **Updates** checkbox controls future downloads for a source. Existing documents remain searchable in enabled collections. **Download**, **Check** and **Retry** queue a single source. **Check now** queues every enabled source in the collection. Progress and errors update while the page is open. Jobs continue when it is closed. Manual mode suppresses scheduled checks. An interval is measured from a completed check.

| Collection | Default | Useful offline lookup |
| --- | --- | --- |
| Emergency preparedness | 7 days | Winter storms, national hazards, apartment guidance specific to New York City |
| Medical and first aid | 7 days | FDA device workbook, CPR guide, illustrated bleeding control posters |
| Water and sanitation | 7 days | Public water notices, private wells, septic systems, county records |
| Food and agriculture | 7 days | Eggs during an outage, canning, seed storage, containers, Michigan frost dates |
| Energy and heating | 90 days | Battery storage, heat loss, Windsor stove manuals |
| Home and equipment repair | 30 days | Home maintenance, sump pumps, Honda EU2200i and parts |
| Transportation | 90 days | Winter vehicle checklist, Michigan bike maps, GX160 and GX200 |
| Navigation | 30 days | U.S. atlas, Michigan US Topo, state forest roads and lake sheets |
| Nature and wildlife | 30 days | Tick identification, trees and dated regional fish advisories |
| Communications | 30 days | County, six-digit SAME code, transmitter, frequency and WR-120 troubleshooting |
| Household skills | 90 days | Clothing repairs, pantry management, cooking and produce storage |
| General reference | 30 days | Simple English, English Wikipedia, Wiktionary and an OpenStax preface |
| Supplemental archives | 90 days | iFixit and the Cooking, Bicycles, Gardening and Home Improvement communities |
| Personal library | On import | Household PDFs and text, including scans labeled by model |

[The source registry](../collections/sources.py) lists publisher URLs and source IDs. Links marked with a publisher name take you online. **Download original** and **Open offline archive** are local. A successful download checks format and integrity. It cannot establish that information is still current, that a station is operating or that an advisory still applies. Use the date, original warnings, geographic coverage and equipment type.

- Search `EAMT 2184048` for the standard EU2200i range from [Honda's model list](https://powerequipment.honda.com/support/owners-manuals/generators/eu). Check the type, date and exact variant. Companion and Camo ranges can differ.
- Search `42.96, -85.67` for a downloaded US Topo sheet or search by sheet name or county. Neighbor links require installed touching sheets. Select additional states under **Navigation → Topographic states**. Deselecting a state stops refreshing its sheets and preserves prior downloads. The street atlas has its own local place search. Routing is outside this release.
- The selected Michigan stations use [NOAA's 1991–2020 normals](https://www.ncei.noaa.gov/pub/data/cdo/documentation/normals-annualseasonal-1991-2020_documentation.pdf). These are historical percentiles. County well ZIPs retain their original tables and geology files for external GIS software. Search covers county names and filenames.
- Use **Add document** for PDFs up to 256 MiB or UTF-8 text up to 32 MiB. File bytes are copied to the volume. Identical content resolves to the same record. Different revisions with the same name remain separate. Edit the title to include a model or mark the preferred revision.

## Offline PDF processing

The application image includes PDF.js and the fonts, character maps and worker it needs. The browser requests parts of the original PDF from the local reader. If it cannot load the viewer, the basic page image and original download remain available.

When the server starts, it queues existing PDFs in enabled collections for a page count check. New downloads, personal uploads and restored files join the queue automatically. **Manage library** reports pages checked and failures. Newly opened files take priority. Large topographic sheets normally wait behind ordinary documents. Pausing automatic publisher downloads leaves local recognition running.

One low-priority worker uses Poppler and Tesseract with English language data. It checks pages individually and runs recognition on pages with fewer than 80 letters or digits of embedded text. It can miss text in images on pages with substantial embedded text. Small map labels, handwriting and poor scans may be read incorrectly. Check important details on the original page.

The worker saves progress after each page, pauses for low disk space and resumes after restarts. It retries failed pages twice and continues with other pages. Incomplete scans may only be found by title, model or text already indexed. Search results and highlight positions are local to a file version. The original PDF is unchanged. Shared transfers and personal backups rebuild recognition data on import. Reading positions stay in each browser.

## Backup and transfer

Use **Personal library → Back up documents** and **Restore backup** for trusted household ZIPs. Restore adds missing files and preserves existing copies. Backups include originals and labels in plain form. Store them privately. Shared exports exclude personal files. Neither path backs up server settings, history, legacy Wikipedia packages or rollback editions. Keep the original `.okp` files. For a full snapshot stop the reader first and back up the whole named volume.

The following commands run inside an initialized reader using `docker exec`. Substitute the actual container name for `offline-knowledge`. With Compose, use `docker compose -f deploy/compose.yaml exec reader` in place of `docker exec offline-knowledge`. The examples use container temporary space, so check its capacity. For large exports mount an empty writable transfer directory and use its path instead of `/tmp` for the ZIP or parts. The container runs as UID 65532.

### Connected library

Create one signing key per trusted builder. Retain the private key in protected storage. Never include it on transfer media. Distribute the public key to the destination by a trusted path and verify it independently.

```sh
docker exec offline-knowledge python3 /opt/knowledge/transfer.py keygen /library/shelf/issuer.key
docker cp offline-knowledge:/library/shelf/issuer.pub ./issuer.pub
docker exec offline-knowledge python3 /opt/knowledge/transfer.py export /tmp/household.zip --key /library/shelf/issuer.key --group food --group repair
docker cp offline-knowledge:/tmp/household.zip ./household.zip
```

Omit all `--group` flags for every installed shared document, including disabled collections. Use a fresh destination each time. The signed manifest lists requested and supplied groups, source IDs, sizes, digests and credits. An export captures installed documents only. Check incomplete sources before transferring. Signing confirms the issuing library. It does not grant permission to redistribute. Keep original notices and review the terms for each source, especially [OpenStreetMap](https://www.openstreetmap.org/copyright), [iFixit](https://www.ifixit.com/Info/Licensing) and [Stack Exchange](https://stackoverflow.com/help/licensing).

### Disconnected library

```sh
docker cp ./issuer.pub offline-knowledge:/tmp/issuer.pub
docker cp ./household.zip offline-knowledge:/tmp/household.zip
docker exec offline-knowledge python3 /opt/knowledge/transfer.py import /tmp/household.zip --key /tmp/issuer.pub
```

For small-file media add `--split-mib 2000` on export and use a fresh directory path instead of a ZIP filename. Copy the entire directory including `parts.json`. Pass the directory to import. The server verifies and rejoins the parts locally, so reserve space for the combined file and installation. For private backups use `backup` and `restore` in place of `export` and `import` without a key or group flags. Do not use an untrusted backup.

## How updates recover

One low-priority worker downloads from the registry, checks validators and retries failures with increasing delays. USGS inputs are matched by state list and sheet ID. A source with multiple files stages its page indexes and immutable files until the entire batch set is ready. The SQLite transaction changes the active references together. A rejected update keeps the last readable edition.

Initial large sources may take hours or days to appear. If a Kiwix archive transfer stalls or fails, the worker tries up to three HTTPS mirrors from the publisher’s Metalink file for the same edition and SHA-256. A mirror that accepts the saved validator and byte range can resume the transfer. Other mirrors may restart the file. Knowledge verifies the publisher’s SHA-256 and the ZIM’s internal checksum before publishing it.

Use **Restore previous edition** on a changed document to roll it back. Pause that source first to keep a later automatic check from selecting the newer edition again. Unreferenced managed objects older than seven days are eligible for cleanup. Personal originals and both active and previous revisions are excluded.

The reader uses the installed Kiwix ZIM and its search index directly for Simple English Wikipedia, English Wikipedia and Wiktionary. The primary reader port serves these articles, images and references. The browser removes archive scripts, styles and remote image requests. Some interactive templates and unusual layouts may lose formatting. The atlas and supplemental archives still use the separate viewer port.

The optional Wikipedia XML and image builder is a separate workflow. Existing `.okp` imports and an optional `CATALOG_URL` continue to work independently. Standalone Go builds without the Docker companion support the original `.okp` workflow only.
