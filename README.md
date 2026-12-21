# Sunlight

Daylight, clock changes and the sun, for any place.

| Screen | What it shows |
|---|---|
| Today | First light, sunrise, solar noon, sunset, last light and day length for any date, and a week with Willy Weather's times beside the calculated ones |
| Clock changes | The same sun on three clocks: as it is, summer clock all year, winter clock all year |
| Sun and shade | The sunniest and least sunny parts of the Earth, and where the sun stands over a place: its path, direction, height and the shadows it makes |
| Solar system | The planets on any day, and how the Earth leans |

Places are searched by city or ZIP code and saved for each person.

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
- **Willy Weather:** read from its public pages, for places in the United
  States, and kept for 12 hours. `willyweather.enabled` in Settings turns it off.
- **Globe:** [CesiumJS](https://cesium.com/platform/cesiumjs/) with Esri's
  satellite and street maps. The browser fetches the map from Esri.

## The code

Built from the python-webserver template. What is this app's own:

- `app/routes/places.py`, `app/routes/sun.py`, `app/models/places.py`
- `app/core/sun.py`, `geocode.py`, `willyweather.py`, `outbound.py`
- `static/js/`: `places`, `today`, `clocks`, `shade`, `solar_system`, `globe`,
  `sun_math`, `clock_rules`

What comes next is in [TODO.md](TODO.md).
