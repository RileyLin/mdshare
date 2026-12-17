# Painting credits (press shell backdrops)

All works are in the public domain and published by the museum under CC0 1.0 (Open Access). Checked 2026-12-11; re-checked 2026-12-16 against each museum API record (title, artist, date, accession, licence) and against the museum image (all 10 ink works and 20 oils match).

- **Cleveland Museum of Art (CMA):** the Open Access API record for each object reports `share_license_status: "CC0"`, and each object page (URL below) states "Public Domain. You can copy, modify, and distribute this work, all without asking permission" (CMA Open Access Initiative). Images: the museum's `print` rendition (3400 px on the long side).
- **The Metropolitan Museum of Art (Met):** the Open Access API record for each object reports `isPublicDomain: true` (Met Open Access, CC0). The Met's object pages sit behind a bot checkpoint for scripted fetches, so the licence evidence is the API record (`collectionapi.metmuseum.org/public/collection/v1/objects/<id>`). Images: the `primaryImage` original.

Processing (ffmpeg): crop the picture area, Lanczos scale to 1600 and 800 px wide, light Gaussian blur on a few where paper or silk grain would bloat the file, WebP (the 800 px phone files at quality 40–55). Crop boxes are `w:h:x:y` in source pixels.

| file slug | object id | title | artist | date | licence | source | crop (source, w:h:x:y) |
|---|---|---|---|---|---|---|---|
| kano-misty-pines | Met 45070 (51.95) | Landscape (hanging scroll, ink on paper) | Kano Motonobu (Japanese, 1477–1559) | 16th century | CC0 1.0 | https://www.metmuseum.org/art/collection/search/45070 | met-45070.jpg 3450:1880:80:533 |
| li-anzhong-misty-grove | CMA 139830 (1963.588) | Cottages in a Misty Grove in Autumn | Li Anzhong (Chinese, active first half of the 1100s) | 1117 | CC0 1.0 | https://clevelandart.org/art/1963.588 | print 2176:1700:612:510, blur 0.8 |
| mei-qing-river | CMA 137211 (1962.157.8) | Landscapes in Various Styles after Old Masters | Mei Qing (Chinese, 1623–1697) | 1690 | CC0 1.0 | https://clevelandart.org/art/1962.157.8 | print 2210:1666:1122:510, blur 1.0 |
| ma-lin-flying-geese | CMA 129861 (1952.285) | Landscape with Flying Geese | Ma Lin (Chinese, c. 1185–after 1260) | mid-1200s | CC0 1.0 | https://clevelandart.org/art/1952.285 | print 2040:1173:731:1292, blur 1.4 |
| kuncan-spring | CMA 142642 (1966.367) | Spring Landscape (handscroll, right part) | Kuncan (Chinese, 1612–c. 1673) | 1666 | CC0 1.0 | https://clevelandart.org/art/1966.367 | print 2000:1411:1360:34, blur 0.8 |
| shokei-xiaoxiang | CMA 159741 (1997.113) | View of Xiao Xiang | Kenkō Shōkei (Japanese, active 1478–1506) | c. 1478–1506 | CC0 1.0 | https://clevelandart.org/art/1997.113 | print 3200:2133:100:50 |
| tanyu-four-seasons | CMA 156809 (1992.394.1) | The Four Seasons (six-panel screen, left four panels) | Kano Tan’yū (Japanese, 1602–1674) | 1668 | CC0 1.0 | https://clevelandart.org/art/1992.394.1 | print 2144:1377:100:136 |
| snow-moon-screen | CMA 140324 (1964.279.2) | Chinese Landscape (six-panel screen, left four panels) | Unknown artist (Japanese school) | 1500s | CC0 1.0 | https://clevelandart.org/art/1964.279.2 | print 2144:1396:100:100 |
| soga-mountain | Met 49079 (36.100.66) | Mountain Landscape (hanging scroll, ink and color on silk) | Soga Shōhaku (Japanese, 1730–1781) | c. 1761–63 | CC0 1.0 | https://www.metmuseum.org/art/collection/search/49079 | met-49079.jpg 1940:1340:40:180 |
| matabei-misty-cove | CMA 86104 (2015.507) | Coastal Landscape | Iwasa Matabei (Japanese, 1578–1650) | 1573–1615 | CC0 1.0 | https://clevelandart.org/art/2015.507 | print 2330:1554:1020:510 |

## Alternative set: "Press · oils" (earlier backdrops, kept as an option)

20 European and American oil landscapes from the **Art Institute of Chicago** Open Access collection (CC0 1.0; `is_public_domain: true` in the AIC API, downloaded 2026-12-10 through its IIIF image service; the manifest is `OIL` in `../shell.js`). They are the backdrops of the press shell's grey-blue palette, chosen with Aa → Style → "Press · oils". A document can still pick any slug of either set with `backdrop: <slug>`.

| file slug | object id | title | artist | date | licence | source |
|---|---|---|---|---|---|---|
| keith-landscape | AIC 269223 | Landscape Painting | William Keith | 1868-1900 | CC0 1.0 | https://www.artic.edu/artworks/269223 |
| cole-niagara | AIC 90048 | Distant View of Niagara Falls | Thomas Cole | 1830 | CC0 1.0 | https://www.artic.edu/artworks/90048 |
| inness-marine | AIC 68792 | A Marine | George Inness | c. 1874–75 | CC0 1.0 | https://www.artic.edu/artworks/68792 |
| velde-pastoral | AIC 863 | Pastoral Landscape with Ruins | Adriaen van de Velde | 1664 | CC0 1.0 | https://www.artic.edu/artworks/863 |
| inness-summer-shower | AIC 64715 | After a Summer Shower | George Inness | 1894 | CC0 1.0 | https://www.artic.edu/artworks/64715 |
| inness-catskills | AIC 68388 | Catskill Mountains | George Inness | 1870 | CC0 1.0 | https://www.artic.edu/artworks/68388 |
| cazin-landscape | AIC 874 | Landscape | Jean Charles Cazin | c. 1895 | CC0 1.0 | https://www.artic.edu/artworks/874 |
| lorrain-delphi | AIC 43145 | View of Delphi with a Procession | Claude Lorrain | 1673 | CC0 1.0 | https://www.artic.edu/artworks/43145 |
| inness-old-mill | AIC 30701 | The Old Mill | George Inness | 1849 | CC0 1.0 | https://www.artic.edu/artworks/30701 |
| inness-heron | AIC 64724 | The Home of the Heron | George Inness | 1893 | CC0 1.0 | https://www.artic.edu/artworks/64724 |
| church-cotopaxi | AIC 76571 | View of Cotopaxi | Frederic Edwin Church | 1857 | CC0 1.0 | https://www.artic.edu/artworks/76571 |
| heade-york-harbor | AIC 152747 | York Harbor, Coast of Maine | Martin Johnson Heade | 1877 | CC0 1.0 | https://www.artic.edu/artworks/152747 |
| bradford-labrador | AIC 100489 | The Coast of Labrador | William Bradford | 1866 | CC0 1.0 | https://www.artic.edu/artworks/100489 |
| rousseau-landscape | AIC 893 | Landscape | Théodore Rousseau | c. 1850 | CC0 1.0 | https://www.artic.edu/artworks/893 |
| rousseau-springtime | AIC 894 | Springtime | Théodore Rousseau | c. 1860 | CC0 1.0 | https://www.artic.edu/artworks/894 |
| hobbema-watermill | AIC 869 | The Watermill with the Great Red Roof | Meindert Hobbema | c. 1665 | CC0 1.0 | https://www.artic.edu/artworks/869 |
| troyon-normandy | AIC 897 | Pasture in Normandy | Constant Troyon | 1852 | CC0 1.0 | https://www.artic.edu/artworks/897 |
| gifford-catskills-mist | AIC 71971 | Mist Rising at Sunset in the Catskills | Sanford Robinson Gifford | c. 1861 | CC0 1.0 | https://www.artic.edu/artworks/71971 |
| whistler-nocturne | AIC 56905 | Nocturne: Blue and Gold—Southampton Water | James McNeill Whistler | 1872 | CC0 1.0 | https://www.artic.edu/artworks/56905 |
| monet-wheatstacks | AIC 64818 | Stacks of Wheat (End of Summer) | Claude Monet | 1890–91 | CC0 1.0 | https://www.artic.edu/artworks/64818 |
