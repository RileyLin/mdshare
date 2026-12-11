# Press shell backdrops

Two sets, both public domain / CC0, in `../shell.js` (`INK`, `OIL`):

- **Default (`INK`): 10 Chinese and Japanese landscape paintings** (shan shui; screens, hanging scrolls, a handscroll and album
  leaves) from two museums' Open Access collections: the Cleveland Museum of Art (8) and The Metropolitan Museum of Art (2).
  Each is cropped to the picture area (mounts, frames and inscriptions left out where possible) and re-encoded to WebP at
  1600 px (desktop) and 800 px (phones). Per-file budget 175 KB / 65 KB; the set averages 65 KB / 16 KB, below the 20 European
  oils it replaced as the default (81 KB / 23 KB).
- **Alternative (`OIL`): the earlier 20 European/American oil landscapes** (Art Institute of Chicago, CC0), kept for the
  grey-blue palette: Aa → Style → "Press · oils" (`localStorage.mds_ps_set='oil'` → `<html data-ps-set="oil">`).

`CREDITS.md` has the object id, title, artist, date, licence, source URL and (for the default set) the crop of each file. The
on-page credit line (top right of the painting) is built from the manifest. `tests/press-shell.test.mjs` checks every row has
both files, a museum object URL, a CC0 licence and an entry in CREDITS.md, and that sizes and the default set's average stay in
budget. A document picks one deterministically from its id within the reader's set; `backdrop: <slug>` frontmatter overrides
and works for a slug of either set.
