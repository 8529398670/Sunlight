"""Google Routes API (https://developers.google.com/maps/documentation/routes):
API key on a billed Google Cloud project, with a free monthly allowance.

When asked to avoid roads: avoidHighways and avoidTolls -- which still allows US and state
routes, so it is the weakest at staying off main roads. Alternatives on a
two-point drive.

Plain asks are TRAFFIC_UNAWARE. An ask with a departure time (Ask.depart) is
TRAFFIC_AWARE for that time, and one for now (Ask.now) TRAFFIC_AWARE_OPTIMAL,
the closest to what Google Maps shows. Each route carries the time at every coordinate,
built from its steps when Google gave all of them (see _from_steps), and the
road names its instructions mention."""
from __future__ import annotations

import math
import re

from app.roads.providers import polyline
from app.roads.providers.base import Ask , Candidate , Engine , Points , ProviderError , request_json

URL = "https://routes.googleapis.com/directions/v2:computeRoutes"

# Google answers a bare 403 with no reason when the key's Cloud project has
# no open billing account linked: none, or a closed one (the console still
# shows it as linked). Or the Routes API is on in another project.
BILLING_HINT = ( "check that billing is enabled on the key's Google Cloud project "
                "(a linked billing account that was closed counts as none), "
                "and that the Routes API is enabled in that same project" )


def _place( lat: float , lon: float ) -> dict:
    return { "location": { "latLng": { "latitude": lat , "longitude": lon } } }


FIELDS = ( "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,"
          "routes.legs.steps.staticDuration,routes.legs.steps.polyline.encodedPolyline,"
          "routes.legs.steps.navigationInstruction.instructions" )

# Google names a road only in words: "Turn left onto W Broad St".
ROAD = re.compile( r"\b(?:onto|on) (?!the (?:left|right)\b)(.+?)(?= toward\b|\n|$)" )


def _seconds( value: object ) -> float:
    """A Google duration ("1234s", "12.5s") in seconds; 0 when it is not one."""
    try:
        return float( str( value ).rstrip( "s" ) or 0 )
    except ValueError:
        return 0.0


def _meters( a: tuple[ float , float ] , b: tuple[ float , float ] ) -> float:
    ( lat1 , lon1 ) , ( lat2 , lon2 ) = a , b
    phi1 , phi2 = math.radians( lat1 ) , math.radians( lat2 )
    half = math.sin( ( phi2 - phi1 ) / 2 ) ** 2 + math.cos( phi1 ) * math.cos( phi2 ) * math.sin( math.radians( lon2 - lon1 ) / 2 ) ** 2
    return 12742000.0 * math.asin( min( 1.0 , math.sqrt( half ) ) )


def _road( step: dict ) -> str:
    found = ROAD.search( str( ( step.get( "navigationInstruction" ) or {} ).get( "instructions" ) or "" ) )
    return found.group( 1 ).strip()[ :100 ] if found else ""


def _from_steps( route: dict , seconds: float ) -> tuple[ list[ tuple[ float , float ] ] , list[ float ] , list[ str ] ] | None:
    """The line, the time at each of its points and the road between them,
    from the route's steps:
    each step's duration is spread along its points by distance, then the
    times are scaled so the last one is the route's duration (the steps are
    without traffic, the route's duration may not be). None unless every step
    has both its duration and its line."""
    steps = [ step for leg in route.get( "legs" , [] ) for step in leg.get( "steps" , [] ) ]
    if not steps or seconds <= 0:
        return None
    coords: list[ tuple[ float , float ] ] = []
    times: list[ float ] = []
    roads: list[ str ] = []
    elapsed = 0.0
    for step in steps:
        encoded = ( step.get( "polyline" ) or {} ).get( "encodedPolyline" )
        if not encoded or "staticDuration" not in step:
            return None
        line = polyline.decode( encoded , 5 )
        if not line:
            return None
        road = _road( step )
        length = _seconds( step[ "staticDuration" ] )
        reach = [ 0.0 ]
        for before , after in zip( line , line[ 1: ] ):
            reach.append( reach[ -1 ] + _meters( before , after ) )
        for index , point in enumerate( line ):
            if index == 0 and coords and coords[ -1 ] == point:
                continue
            if coords:
                roads.append( road )
            coords.append( point )
            times.append( elapsed + ( length * reach[ index ] / reach[ -1 ] if reach[ -1 ] > 0 else ( length if index else 0.0 ) ) )
        elapsed += length
    if len( coords ) < 2 or times[ -1 ] <= 0:
        return None
    scale = seconds / times[ -1 ]
    scaled = [ round( moment * scale , 3 ) for moment in times ]
    scaled[ -1 ] = seconds
    return coords , scaled , roads


def fetch( points: Points , ask: Ask | bool , key: str , url: str , timeout: float ) -> list[ Candidate ]:
    ask = Ask.coerce( ask )
    body: dict = {
        "origin": _place( *points[ 0 ] ) ,
        "destination": _place( *points[ -1 ] ) ,
        "intermediates": [ _place( lat , lon ) | ( {} if index in ask.halts else { "via": True } ) for index , ( lat , lon ) in enumerate( points[ 1:-1 ] , 1 ) ] ,
        "travelMode": "DRIVE" ,
        "routingPreference": "TRAFFIC_AWARE_OPTIMAL" if ask.now else "TRAFFIC_AWARE" if ask.depart else "TRAFFIC_UNAWARE" ,
        "computeAlternativeRoutes": len( points ) == 2 ,
    }
    if ask.depart:
        body[ "departureTime" ] = ask.depart
    modifiers = { name: True for name , wanted in ( ( "avoidHighways" , ask.off( "freeways" ) ) , ( "avoidTolls" , ask.backroads ) ) if wanted }
    if modifiers:
        body[ "routeModifiers" ] = modifiers
    headers = { "X-Goog-Api-Key": key , "X-Goog-FieldMask": FIELDS }
    try:
        answer = request_json( URL , body=body , headers=headers , timeout=timeout )
    except ProviderError as error:
        if str( error ).startswith( "HTTP 403" ) and "caller does not have permission" in str( error ):
            raise ProviderError( f"{error} -- {BILLING_HINT}" ) from None
        raise
    out = []
    for route in answer.get( "routes" , [] ):
        seconds = _seconds( route.get( "duration" , "0s" ) )
        stepped = _from_steps( route , seconds )
        roads: list[ str ] | None = None
        if stepped:
            coords , times , roads = stepped
        else:
            coords , times = polyline.decode( ( route.get( "polyline" ) or {} ).get( "encodedPolyline" , "" ) , 5 ) , None
        out.append( Candidate( coords=coords , seconds=seconds , meters=float( route.get( "distanceMeters" , 0 ) ) , times=times , roads=roads if roads and any( roads ) else None ) )
    if not out:
        raise ProviderError( "no route found" )
    return out


ENGINE = Engine(
    id="google" , name="Google" , needs_key=True , url_key="" ,
    signup_url="https://console.cloud.google.com/google/maps-apis/start" ,
    free_tier="Free monthly allowance on a billed Cloud project (Routes API)." ,
    fetch=fetch ,
    honours=frozenset( { "freeways" } ) ,
)
