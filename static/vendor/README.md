# vendor/

Third-party browser libraries live here as plain files, downloaded once and
served by this app.

Nothing in this project is compiled, bundled, or transpiled, and nothing is
fetched from a CDN at runtime. Two reasons that is worth the small hassle of
downloading a file:

- **The page keeps working.** A CDN outage, a DNS block, or a corporate proxy
  cannot take a self-hosted file away, and the version cannot change under you
  because someone re-tagged a release.
- **The Content-Security-Policy stays tight.** The server's middleware sets
  `script-src 'self'`, so a `<script src="https://cdn...">` is refused by the
  browser. That is the policy working, not a bug -- vendor the file instead of
  loosening it.

Add one with the helper, which downloads the file and prints the tag to paste:

```bash
misc/vendor.sh https://cdnjs.cloudflare.com/ajax/libs/htmx.org/2.0.4/htmx.min.js
```

Then reference it from your HTML:

```html
<script src="/vendor/htmx.min.js"></script>
```

Commit what lands here. It is part of the app, not a build artifact.

## What is here

| File | From |
|---|---|
| `bootstrap.min.css`, `bootstrap.bundle.min.js` | Bootstrap 5.3.8 (the bundle includes Popper) |
| `bootstrap-icons.min.css`, `fonts/bootstrap-icons.woff2`, `fonts/bootstrap-icons.woff` | Bootstrap Icons 1.13.1 |
| `qrcode.js` | qrcode-generator 1.4.4 (MIT), for the two-factor setup screen |
| `marked/marked.min.js` | marked 15.0.12 (MIT): Markdown to HTML for the /docs pages |
| `dompurify/purify.min.js` | DOMPurify 3.2.6: sanitises that HTML before it touches the page |

The icon stylesheet loads its font from `fonts/` next to it, so keep that
layout. To upgrade, delete these files and fetch the new version:

```bash
misc/vendor.sh https://cdnjs.cloudflare.com/ajax/libs/bootstrap/5.3.8/css/bootstrap.min.css
misc/vendor.sh https://cdnjs.cloudflare.com/ajax/libs/bootstrap/5.3.8/js/bootstrap.bundle.min.js
misc/vendor.sh https://cdnjs.cloudflare.com/ajax/libs/bootstrap-icons/1.13.1/font/bootstrap-icons.min.css
misc/vendor.sh https://cdnjs.cloudflare.com/ajax/libs/bootstrap-icons/1.13.1/font/fonts/bootstrap-icons.woff2 fonts/bootstrap-icons.woff2
misc/vendor.sh https://cdnjs.cloudflare.com/ajax/libs/bootstrap-icons/1.13.1/font/fonts/bootstrap-icons.woff fonts/bootstrap-icons.woff
misc/vendor.sh https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js qrcode.js
misc/vendor.sh https://cdn.jsdelivr.net/npm/marked@15.0.12/marked.min.js marked/marked.min.js
misc/vendor.sh https://cdn.jsdelivr.net/npm/dompurify@3.2.6/dist/purify.min.js dompurify/purify.min.js
```
| `astronomy.js` | Astronomy Engine 2.1.19 (MIT): sun times and planets. The server uses the same version (`app/requirements.txt`) |
| `cesium/` | CesiumJS 1.148.1 (Apache 2.0), the files the globe uses with a few edits for the Content-Security-Policy. `misc/vendor_cesium.sh <version>` makes the folder |
| `maplibre/` | MapLibre GL JS 6.23.1 (BSD 3-Clause): `maplibre-gl.mjs`, `maplibre-gl-worker.mjs` and `maplibre-gl.css` from the npm package's `dist/`, without their source map comments |
