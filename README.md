# Sunlight

Daylight, clock changes and the sun, for any place.

| Screen | What it shows |
|---|---|
| Today | First light, sunrise, solar noon, sunset, last light and day length for any date, and a week with Willy Weather's times beside the calculated ones |
| Clock changes | The same sun on three clocks: as it is, summer clock all year, winter clock all year |
| Sun and shade | The sunniest and least sunny parts of the Earth over a year or on one day, a day or a year played on the globe, the sun, moon and angle of the sunlight around it to show why, the Earth going around the Sun and turning as it goes through the year, two places compared, and where the sun stands over a place: its path, direction, height and the shadows it makes |
| Glare | When the sun will be in your eyes on a drive: where along the route and on which leg, which route has less, with stops you add or a route from a Google Maps link, the times of day each road has glare from the morning and the evening sun, and when it is clear to leave, there and back, that day and through the year |
| Solar system | The planets on any day from 3000 BC to 3000 AD, and how the Earth leans |

Places are searched by city or ZIP code, drives by address, and both are saved
for each person, with the last 30 addresses used. A saved drive has its own link,
`/glare/<id>`, which opens it for today and works only for the person who saved it.

## Run it

```bash
scripts/run.sh     # start it; again after a Python change
scripts/login.sh   # a login link for the owner
docker/run.sh      # build and run the container
```

`config/config.yaml` holds the settings (`config/config.example.yaml` lists
them all), and `~/.config/sunlight/` the data. The API is in
[config/api.md](config/api.md) and the MCP tools in
[config/mcp.md](config/mcp.md); `scripts/api_docs.sh` writes both.

## Where the numbers come from

- **Sun and planets:** [Astronomy Engine](https://github.com/cosinekitty/astronomy),
  the same version in the browser (`static/js/sun_math.js`) and on the server
  (`app/core/sun.py`). Times agree with the US Naval Observatory within a
  minute. They are for a flat horizon with normal refraction, without hills,
  buildings or weather.
- **Clock changes:** the time zone rules in the browser (`static/js/clock_rules.js`),
  and Python's `tzdata` on the server. 1970 to 2100.
- **Place search:** [Open-Meteo](https://open-meteo.com/en/docs/geocoding-api). No key.
- **Comparing two places:** daylight and the sun's strength above the air are
  worked out in the browser. With "Count clouds" on, sunshine hours and the
  sun's energy at the ground are the average of the last five whole years of
  [Open-Meteo's past weather](https://open-meteo.com/en/docs/historical-weather-api),
  asked with rounded coordinates and kept for 30 days. With it off nothing is asked.
- **Glare:** `app/core/glare.py` cuts the route into pieces of about 20
  seconds and takes the angle between straight ahead and the sun, height included. Up to
  15° is strong and up to 30° is some; these limits are a rule of thumb. Hills,
  buildings, trees and clouds are not counted. The whole day is worked out at
  every 5 minutes. The cloud forecast shown beside it is Open-Meteo's, for the
  start of the drive, up to 16 days ahead.
  The screen checks the way back too, as a drive of its own, so each check
  asks the route service twice.
  On a desktop the answer is on the left, with the map and the roads on the
  right. The graphs of the worst times to leave are folded under the strips;
  the browser remembers whether they are open.
- **Legs:** the pieces are joined into legs where the drive keeps its way to
  within 30°; one under a minute joins its neighbor. Road names come from OSRM,
  Valhalla and Google. Other route services give the direction only.
- **Driving routes:** Google by default, for whoever has a key for it or a
  shared one. Without one it is [OSRM](https://project-osrm.org)'s public
  server, with no key and no traffic. Valhalla, OpenRouteService, GraphHopper,
  TomTom, Mapbox and HERE can be chosen instead; keys go on the Account screen.
  A saved drive keeps the service it was saved with. Google counts traffic for a drive still to come, which it may bill at a higher rate.
- **Address search:** Google's Places API (New), with the same key as its
  routes. Without a key, or when Google fails or finds nothing: [Photon](https://photon.komoot.io), and
  [Nominatim](https://nominatim.openstreetmap.org) for house numbers and what
  Photon does not know, which need no key. Matches near the drive's other end, or the
  chosen place, come first. The time zone
  of the start comes from Open-Meteo, asked with rounded coordinates.
- **Willy Weather:** read from its public pages, for places in the United
  States, and kept for 12 hours. `willyweather.enabled` in Settings turns it off.
- **Globe:** [CesiumJS](https://cesium.com/platform/cesiumjs/) with Esri's
  satellite and street maps. The browser fetches the map from Esri.
- **Glare map:** [MapLibre GL](https://maplibre.org) with Google's
  streets and satellite map, when the Google key may use the Map Tiles API. The
  server fetches it, so the key stays there. Otherwise
  [OpenFreeMap](https://openfreemap.org)'s street map, no key, or Esri's
  satellite pictures.
- **Google Maps links:** directions carry their places in the link. A short link
  and a My Map (shared with anyone with the link) are read from Google.
  The roads a My Map draws are followed: Valhalla names and times them. A
  directions link has no roads in it, so with a Google key Google is asked for
  its route through the same places, and that is followed the same way.

## The code

Built from the python-webserver template. What is this app's own:

- `app/routes/places.py`, `app/routes/sun.py`, `app/models/places.py`
- `app/core/sun.py`, `glare.py`, `geocode.py`, `google_maps.py`, `google_tiles.py`, `willyweather.py`, `outbound.py`
- `app/routes/glare.py`, `drives.py`, `addresses.py`, `providers.py`, and
  `app/models/drives.py`, `addresses.py`
- `app/roads/`, `app/models/provider_keys.py`: the route services and their keys,
  shared with Public Transportation Planner and Backroad Route Finder
- `app/models/key_import.py`, `scripts/backroad_keys.py`: copy the keys from
  Backroad Route Finder (`manage import-provider-keys`; the script says how)
- `static/js/`: `places`, `today`, `clocks`, `shade`, `compare`, `glare`, `providers`,
  `solar_system`, `globe`, `route_map`, `orbit`, `sky`, `sun_math`, `clock_rules`

What comes next is in [TODO.md](TODO.md).
