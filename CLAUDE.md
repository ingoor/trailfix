# Rules for this repository

- No tokens, passwords, recorded tracks or other personal data, also not in the history. The OAuth client ID in `js/config.js` is public and may be there; a client secret may not.
- Edits go to the real map of the world. Never send test data to openstreetmap.org: use `tests/server.mjs` (`?server=mock`) or the test server (`?server=dev`).
- Run `node --test tests/test.mjs tests/cut.mjs tests/files.mjs` before every push.
- With every release raise `VERSION` (js/upload.js), `CACHE` (sw.js) and the version in `sw-sync.js` together; a test checks it. Without the change in `sw-sync.js` no phone ever gets the update. A new file in `js/` also goes into `FILES` in `sw.js`.
- Respect the limits of the services: OpenFreeMap allows 3,000 tiles and 50 MB per download with 4 requests at once; tile.openstreetmap.org does not allow offline downloads; the OSM API is only for editing. Never store the Esri satellite pictures for offline use, and add no other imagery (Google, Bing without a key) unless the [editor layer index](https://osmlab.github.io/editor-layer-index/) lists it with permission for OpenStreetMap.
