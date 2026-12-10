# Press shell backdrops

20 public-domain landscape paintings from the Art Institute of Chicago's Open Access collection
(CC0 1.0; `is_public_domain: true` in the AIC API, downloaded 2026-12-10 through its IIIF image
service). Each is re-encoded to WebP at 1600 px (≤ 170 KB, desktop) and 800 px (≤ 61 KB, phones).
The manifest with title, artist, date, source URL and licence for each file is the `PAINTINGS`
array in `../shell.js`; `tests/press-shell.test.mjs` checks every manifest row has both files,
a source and a CC0 licence, and that each file stays under the size budget.
A document picks one deterministically from its id; `backdrop: <slug>` frontmatter overrides.
