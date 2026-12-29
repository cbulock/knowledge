# Household library verification

These are workstation results from Docker Desktop on Windows ARM64 in separate test volumes. The main tests used two CPUs and a 1,536 MiB container memory limit. See [collection operations](../deploy/COLLECTIONS.md) and [offline installation](../deploy/OFFLINE.md).

## Recorded checks

The combined test volume measured 19,163,964,099 bytes with 91 documents and archives, the Simple English text edition and its two sample images. All six collection browser tests passed together. This is a sample installation. The transfer images contain the application and source registry. Library data stays in the persistent volume.

| Check | Observed result |
| --- | --- |
| Empty disconnected reader | With Docker networking disabled, imported 266,524 Simple English articles in 52.91 seconds and the two-image sample in 0.02 seconds. The volume measured 1,581,125,632 bytes before household transfers. |
| Restart | After restart, “effective temperature and luminosity” found Stellar birthline in 46.77 ms. C++ took 47.05 ms. The local stellar diagram returned a 15,578-byte image. These were single loopback measurements. |
| Isolated transfers | Restored 50 shared documents from a signed export and one personal manual separately. After restart, opened a result from every collection with Docker networking disabled. Confirmed PDF rendering for an outage chart, a Honda manual and a USGS sheet. Opened a Cooking answer through local Kiwix. |
| Metadata migration | The older build rejected an export with unknown source IDs. The matching catalog accepted 31 additional documents. Reimport restored missing coordinates for existing sheets with zero file replacements. |
| Unattended scheduling | Six selected due sources completed with no browser. A wood stove lookup returned in 9.28 ms during the run and 6.29 ms afterward. The cgroup reported 92,250,112 bytes peak usage for this small run. |
| Equipment | Verified [Honda's published serial ranges](https://powerequipment.honda.com/support/owners-manuals/generators/eu), three corresponding EU2200i PDF manuals and a parts reference. Checked serial boundaries in the test suite. |
| U.S. street atlas | Resumed a 16,601,605,855-byte June 2026 Kiwix archive after a container restart and a separate interrupted connection. Verified the publisher SHA-256 and embedded archive checksum. With outside browser requests blocked, checked street labels in Grand Rapids, Marquette, Anchorage and Honolulu. The atlas accepts a maximum of 14 for a zoom level in a URL. The test checks the scale in meters to catch a fallback to the national view. |
| Geography | Checked 12 Michigan bicycle regions plus the overview, USGS Marquette and both Grand Rapids sheets, and Milwaukee in Wisconsin. Searching 42.96, -85.67 opened Grand Rapids West and linked to East. The Michigan inventory listed 1,329 sheets totaling 52,151,518,794 bytes. |
| Recovery | Tested interrupted multi-file installation, bad PDF, low space, rollback, damaged split parts, wrong signer, older edition, duplicate personal content, two same-name revisions, backup restore and geographic metadata updates. |
| Builds | TypeScript, Astro production build, Node tests, Go tests and vet, ten Python tests without networking, Playwright imports, fixture reader, full reader and collection tests passed. |
| Images | Verified both exported SHA-256 values and loaded both tarballs. Started the AMD64 build under emulation with networking disabled and read its 14-group catalog. Fresh sample imports and reading passed on the loaded ARM64 image. Docker layer caches were present. |

## PDF reader and text recognition

In a disposable Docker Desktop ARM64 library with two CPUs and a 1,536 MiB memory limit, the collection suite passed 11 browser tests with the miniature Wikipedia fixture. Four checks that require downloaded data were skipped. The mixed PDF test also passed with the AMD64 image under emulation. The automated Python suite passed 21 checks, including old indexes, OCR checkpoints, failed pages, low disk space, rollback and restore.

The browser tests generate PDFs locally. They cover an image-only final page, original file bytes, byte ranges, highlights, page history, saved positions, unavailable storage, thumbnail navigation, touch zoom, rotation and the basic image fallback. Run them with `COLLECTION_TEST=1` and `--grep PDF` against a disposable instance. A separate local HTTP check opened page 8 of a 10-page, 3.7 MB scan with partial requests. The server restarted during recognition and finished all 10 pages. A word on the rotated first page appeared in library search.

In a small workstation comparison with five requests per condition, median search time was 8 ms both idle and during recognition. Median time from navigation to page 17's canvas and text layer was 360 ms idle and 351 ms during recognition. The container peak was about 116 MiB across that run. The staging directory stayed at 4 KiB at the sampled points. A separate packaged restart run peaked at about 144 MiB. These figures exclude browser memory and do not predict results on a Raspberry Pi or a full library.

## Repeat the checks

Use an expendable volume. Browser tests write a sample manual, change schedules and toggle visibility. Set `READER_URL` to the test URL and run the import test on an empty reader. These examples use a POSIX shell.

```sh
npm run check
npm run build
npm test
(cd reader && go test ./... && go vet ./...)
docker build -t offline-knowledge:checks .
docker run --rm --network none --entrypoint python3 -v "$PWD/tests:/checks:ro" -e PYTHONPATH=/opt/knowledge offline-knowledge:checks /checks/shelf_test.py -v
npm run fixtures
IMPORT_TEST=1 npm run test:browser
npm run test:browser
```

For the separate full Simple English text and media sample, run `FULL=1 npm run test:browser`. Set `COLLECTION_TEST=1` to select the document tests. Add `REAL_SHELF=1` for the Texas A&M and Cooking checks, `FIELD_TEST=1` for the seeded collection and neighboring sheet checks, and `ATLAS_TEST=1` for four street-level screenshots. The last test requires a downloaded U.S. atlas, a working archive port and WebGL. Inspect the images for readable street names.

### Native Kiwix reader

For a self-contained test with a miniature Wikipedia archive, start a disposable instance and wait for the reader to start. This uses synthetic articles and an image, with publisher downloads disabled.

```sh
docker run --rm -d --name knowledge-wiki-check -p 127.0.0.1:18984:8080 \
  -v "$PWD/tests:/checks:ro" -e SHELF_AUTO=0 -e PYTHONPATH=/opt/knowledge \
  --entrypoint sh offline-knowledge:checks \
  -c 'python3 /checks/fixtures/wiki.py && exec python3 /opt/knowledge/serve.py'
READER_URL=http://127.0.0.1:18984 COLLECTION_TEST=1 WIKI_FIXTURE=1 npm run test:browser -- --grep Wikimedia
docker stop knowledge-wiki-check
```

The browser test covers exact title lookup, redirect and section navigation, image provenance checks, local history, random articles, directory browsing and blocked remote requests. The native view was also checked locally with six pages from the September 2026 Simple English archive, including Earth, Café and the offline start page, at widths of 320, 390 and 1280 pixels. These checks used a sample of the images.

## Remaining verification

- Test on a physical 2 GB Raspberry Pi 4 with external storage, including swap, peak memory, power interruptions and service recovery.
- Measure the full selection during a complete English Wikipedia replacement. Only sample USGS sheets and selected ZIMs were installed. Scheduled encyclopedia updates use publisher ZIMs. A complete XML and Commons rebuild was not run.
- Recheck availability, licensing and completeness before distribution. Several providers refused requests or supplied HTML in place of PDFs. The outage example uses [Texas A&M AgriLife](https://foodsafety.tamu.edu/files/2024/07/handling-food-and-drinks-when-losing-power.pdf). EPA and extension guides provide additional coverage.
- Review cross-origin illustrations in web articles and historical notices against originals. Compare recognized text on real scans and dense maps with the original pages. Labels remain useful for scans that recognition cannot read.
- The non-root services share an operating-system user and library volume. Go handles public routes and legacy installations. Python commits the document catalog under a shared installation lock. Separate process identities and filesystem-enforced worker isolation remain open.
