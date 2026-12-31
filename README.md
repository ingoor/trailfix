# Trailfix

A web app for correcting OpenStreetMap while hiking, also without a connection. Installable on Android and iPhone.

- **Points:** add water points, springs, shelters and more, or tap one on the map: still here, moved, dry or gone.
- **Gates:** new ones are put on the path they stand on, with who can pass: only on foot, anyone, or nobody.
- **Missing paths:** record a walk, or open a GPX or FIT file from a watch (also the ZIP of Garmin Connect). The app compares it with the map, shows the sections that are missing, and joins them to the mapped paths with shared nodes.
- **Paths that are gone, closed or overgrown:** tap a path, mark the section (or take the whole path) and say what it is like. Marked trails are never cut without a warning.
- **Everything nearby by itself:** with a connection, water points, gates and paths of the visible map are loaded without saving an area.
- **Help tooltips** explain every part of the app once. They can be switched off and on in the menu.
- **Satellite picture:** switched on with one button, to place things exactly. It needs a connection.
- **Notes:** for everything else, an OpenStreetMap note.
- **Sending:** changes stay on the device for 2 minutes and are then sent by themselves, or as soon as there is a connection. When somebody else changed the same thing, the app asks first.

A web app gets no GPS while the screen is off. For long hikes, record on a watch and open the file afterwards.

## How it works

Plain JavaScript without a build step and without a server of its own.

| File | Content |
|---|---|
| `js/paths.js` | Compares a track with the map, and joins a new path to it |
| `js/changes.js` | Turns an edit into an OpenStreetMap change, checked against the current map |
| `js/upload.js` | Sends the waiting edits; an edit whose answer got lost is looked up, never sent twice |
| `js/api.js`, `js/auth.js`, `js/config.js` | OpenStreetMap API, sign-in (OAuth 2 with PKCE), server addresses |
| `js/area.js`, `js/tiles.js` | Saving an area: map tiles, and paths and places from Overpass |
| `js/gps.js` | Position and recording |
| `js/files.js`, `js/gpx.js`, `js/fit.js` | GPX, FIT and ZIP files |
| `js/app.js`, `js/map.js`, `js/ui.js` | The pages |
| `sw.js`, `sw-sync.js` | Offline use, and sending in the background (Chrome and Edge) |

## Registration at OpenStreetMap

Signing in needs an application registered at <https://www.openstreetmap.org/oauth2/applications>: redirect URI = the address of the app with a `/` at the end, "Confidential application" off, permissions `read_prefs`, `write_api` and `write_notes`. Its client ID, which is public, goes into `js/config.js`.

## Tests

```
node --test tests/test.mjs
node tests/server.mjs
```

The second one serves the app with a simulated OpenStreetMap: open <http://localhost:8137/?server=mock>.

## Credits

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL. Tiles by [OpenFreeMap](https://openfreemap.org), © [OpenMapTiles](https://openmaptiles.org). `style/map.json` is OpenFreeMap's Liberty style, shortened, based on [OSM Liberty](https://github.com/maputnik/osm-liberty) (design CC BY 4.0). Satellite pictures: [Esri World Imagery](https://wiki.openstreetmap.org/wiki/Esri), which OpenStreetMap editors may trace from. `vendor/` is [MapLibre GL JS](https://maplibre.org) 6.23.1 (BSD-3-Clause). Not run or endorsed by the OpenStreetMap Foundation.
