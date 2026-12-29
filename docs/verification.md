# Verification record

## Local results

The Windows ARM64 workstation ran Docker Desktop with Linux containers. The full reader test used a two-CPU limit and 512 MiB container memory limit. It did not measure peak usage on a Raspberry Pi.

- The TypeScript check, parser tests, Go tests and Go vet passed. The builder ran with the small XML fixture in a container with networking disabled.
- The reader installed both test collections with overlapping titles and numeric IDs. The x86-64 image ran under Docker emulation. Chromium verified the web upload flow before and after importing media.
- The full ARM64 reader downloaded the text edition and two sample images from a static catalog on an isolated Docker network. The catalog was then stopped. The same volume was opened by the exported reader without a catalog. It survived a restart.
- Browser tests exercised 320, 390, 768 and 1280 pixel widths, exact title ranking, body search, snippets, punctuation, case, redirects, links, return navigation, directory browsing, random articles and local images. The browser test rejected requests outside the local origin.
- On this workstation the first request for *water* took 161 ms including the local HTTP client. A repeated query took 38 ms. Searching *effective temperature and luminosity* took 75 ms and returned *Stellar birthline* first. These individual observations are not performance guarantees.
- The reader served *Earth* while a catalog update was staging. Interrupting the transfer after about 104 MB left the previous edition searchable after restart. The automated recovery test also covers a truncated file, a bad checksum, unsupported schema, mismatched media, simulated low disk space, a successful replacement and reinstalling an older edition.

## Snapshot reconciliation

The local XML had SHA-256 `6427f77c480564df84f7e2f7fa4f771237b2543491799f1e7ded67cad9e60c1b`. The label `local-2025` identifies a local build input, not an official Wikimedia publication date.

| Classification | Count |
| --- | ---: |
| XML pages | 512,011 |
| Outside the article namespace | 140,570 |
| Article namespace redirects | 104,917 |
| Redirects without a local article target | 201 |
| Articles packaged | 266,524 |
| Articles with empty rendered text | 0 |

The earlier 54 Lunr files contained 266,683 distinct paths. After decoding filename escapes, leading dots and XML entities, 266,443 matched article titles. Another 237 resolved to local articles as aliases. The three remaining paths were redirects to Wikipedia or Template namespaces. The XML build also included 81 titles absent from the old index. The difference is therefore 81 minus 240, or 159 fewer standalone articles.

## Outstanding checks

- On a physical Raspberry Pi 4 with 2 GB RAM and a 64-bit OS, repeat the [offline installation](../deploy/OFFLINE.md) with the reader image initially absent. Record the storage device, free space before and during an update, cold and repeated queries, article response time, peak memory and swap activity. Test an interruption around activation. The workstation checks do not establish these results.
- The sample media package contains *The Blue Marble (remastered)* and the stellar birthline diagram. A complete image collection was not downloaded. The media builder reports unavailable and unsupported files. Verify credits and permitted reuse before distributing a collection.
- No full visual comparison of the corpus was performed. Complex wikitext may render incompletely. The saved XML remains the recovery source.
- The original implementation remains in the checkout for comparison until the physical checks pass. Generated indexes, dumps, local editions and toolchains are excluded from Git.
