#!/usr/bin/env bash
# Put CesiumJS into static/vendor/cesium/: only the files the globe uses, with
# the edits below. Run it again to update.
#
# Usage: misc/vendor_cesium.sh <version | cesium-x.y.z.tgz>
set -euo pipefail
cd "$( dirname "${BASH_SOURCE[0]}" )/.."

if [ $# -ne 1 ]; then
  echo "Usage: $0 <version | cesium-x.y.z.tgz>" >&2
  exit 1
fi

WORK="$( mktemp -d )"
trap 'rm -rf "$WORK"' EXIT
if [ -f "$1" ]; then
  cp "$1" "$WORK/cesium.tgz"
else
  curl -fsSL --proto '=https' --tlsv1.2 -o "$WORK/cesium.tgz" "https://registry.npmjs.org/cesium/-/cesium-$1.tgz"
fi
tar -xzf "$WORK/cesium.tgz" -C "$WORK"

FROM="$WORK/package/Build/Cesium"
NEW="$WORK/new"
mkdir -p "$NEW/Assets" "$NEW/Widgets/CesiumWidget"
cp "$FROM/Cesium.js" "$NEW/"
cp "$WORK/package/LICENSE.md" "$NEW/"
cp -R "$FROM/Workers" "$NEW/"
cp -R "$FROM/Assets/IAU2006_XYS" "$FROM/Assets/approximateTerrainHeights.json" "$NEW/Assets/"
cp "$FROM/Widgets/CesiumWidget/CesiumWidget.css" "$NEW/Widgets/CesiumWidget/"

# The app's Content-Security-Policy refuses eval, inline styles and
# WebAssembly. The globe needs none of them, so these edits go around the
# places that try. Each must match, or nothing is replaced.
python3 -I - "$NEW/Cesium.js" <<'PY'
import sys

path = sys.argv[ 1 ]
with open( path , encoding="utf-8" , newline="" ) as file:
    text = file.read()
edits = [
    # Knockout, which only the widgets left out here use, finding the window.
    ( 'this||(0,eval)("this")' , 'globalThis' , 1 ) ,
    # The credit line's styles, as a stylesheet object.
    ( 'let i=n(e)??document.head,o=document.createElement("style");o.innerHTML=t,i.appendChild(o)' ,
      'let i=n(e)??document,o=new CSSStyleSheet;o.replaceSync(t),i.adoptedStyleSheets=[...i.adoptedStyleSheets,o]' , 1 ) ,
    ( 'e.setAttribute("style","image-rendering: -moz-crisp-edges;image-rendering: pixelated;")' ,
      'e.style.imageRendering="pixelated"' , 1 ) ,
    # Decoders for compressed 3D models, started at load. The globe has none.
    ( 'if(typeof WebAssembly!="object")return{supported:!1}' , 'return{supported:!1}' , None ) ,
]
for old , new , count in edits:
    found = text.count( old )
    if not found or ( count and found != count ):
        sys.exit( f"Cesium.js has changed: found {found} of {old!r}" )
    text = text.replace( old , new )
with open( path , "w" , encoding="utf-8" , newline="" ) as file:
    file.write( text )
PY

rm -rf static/vendor/cesium
mv "$NEW" static/vendor/cesium
echo "Saved static/vendor/cesium ($( du -sh static/vendor/cesium | cut -f1 | tr -d ' ' ))"
echo "Now open a globe screen and look for errors in the browser's console."
