# To do

## Shadows from real buildings

The Sun and shade screen says how long a shadow is and which way it points for
one object. It does not know what stands around a place. This would draw the
shade on the ground around it, at the chosen day and time.

1. **Building shapes.** Read the footprints near a place from OpenStreetMap's
   Overpass API, on the server through `app/core/outbound.py`, a few hundred
   meters around it. Cache them: buildings rarely change, and Overpass is a
   shared, free service.
2. **Heights.** Use the `height` tag, then `building:levels` times 3 m. Many
   buildings have neither: assume a height by kind (house, garage, block) and
   say on the screen which ones are assumed.
3. **Shadows.** Move each footprint away from the sun by its height divided by
   the tangent of the sun's height, and join it to the original. `Shade.shadow`
   and `SunMath.position` already give both numbers. Stop near sunrise and
   sunset, where a shadow has no useful end.
4. **Drawing.** A flat map from straight above, in SVG like the sun compass.
   The globe's camera is too far away for this.
5. **Hours of sun.** Repeat over a day to show how many hours each spot gets.

Later:

- Trees. OpenStreetMap has some (`natural=tree`), rarely with a height, and
  they are bare for part of the year.
- Slopes. A hill changes both the shadows and the time of sunrise.
