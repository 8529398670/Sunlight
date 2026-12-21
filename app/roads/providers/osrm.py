"""OSRM (https://project-osrm.org): the public demo server by default, no
key; or your own (providers.osrm_url).

The demo's car profile can exclude motorways, nothing finer, so backroads
mode only drops freeways. Alternatives on a two-point drive. Each route also
carries the time at every coordinate (annotations=duration) and the name of
every road (steps=true)."""
from __future__ import annotations

from app.roads.providers import polyline
from app.roads.providers.base import Ask , Candidate , Engine , Points , ProviderError , query , request_json


def _ask( points: Points , url: str , timeout: float , exclude: bool ) -> dict:
    where = ";".join( f"{lon:.6f},{lat:.6f}" for lat , lon in points )
    params = { "overview": "full" , "geometries": "polyline6" , "alternatives": "true" if len( points ) == 2 else "false" , "steps": "true" ,
              "annotations": "duration" }
    if exclude:
        params[ "exclude" ] = "motorway"
    return request_json( f"{url.rstrip('/')}/route/v1/driving/{where}?{query(params)}" , timeout=timeout )


def fetch( points: Points , ask: Ask | bool , key: str , url: str , timeout: float ) -> list[ Candidate ]:
    exclude = Ask.coerce( ask ).off( "freeways" )
    try:
        answer = _ask( points , url , timeout , exclude )
    except ProviderError:
        if not exclude:
            raise
        # A server whose profile cannot exclude motorways: its plain route.
        answer = _ask( points , url , timeout , False )
    if answer.get( "code" ) != "Ok":
        raise ProviderError( answer.get( "message" ) or answer.get( "code" ) or "no route found" )
    out = []
    for route in answer.get( "routes" , [] ):
        coords = polyline.decode( route[ "geometry" ] , 6 )
        out.append( Candidate( coords=coords , seconds=float( route[ "duration" ] ) , meters=float( route[ "distance" ] ) ,
                              times=_times( route , len( coords ) ) , roads=_roads( route , len( coords ) ) ) )
    return out


def _times( route: dict , count: int ) -> list[ float ] | None:
    """Seconds from the start at each coordinate, from the legs' per-segment
    durations (annotations=duration) added up across legs. None unless the
    count matches the line: the answer is then only trusted as a total."""
    times = [ 0.0 ]
    for leg in route.get( "legs" , [] ):
        durations = ( leg.get( "annotation" ) or {} ).get( "duration" )
        if not isinstance( durations , list ):
            return None
        for seconds in durations:
            if not isinstance( seconds , ( int , float ) ):
                return None
            times.append( times[ -1 ] + float( seconds ) )
    return times if len( times ) == count else None


def _roads( route: dict , count: int ) -> list[ str ] | None:
    """The road after each coordinate but the last, from the steps. None
    unless the steps add up to the line."""
    roads: list[ str ] = []
    for leg in route.get( "legs" , [] ):
        for step in leg.get( "steps" ) or []:
            # Arriving is a step too, one that goes nowhere.
            if ( step.get( "maneuver" ) or {} ).get( "type" ) == "arrive":
                continue
            name , number = step.get( "name" ) or "" , ( step.get( "ref" ) or "" ).split( ";" )[ 0 ].strip()
            road = f"{name} ({number})" if name and number and number not in name else name or number
            roads += [ road ] * ( len( polyline.decode( step.get( "geometry" ) or "" , 6 ) ) - 1 )
    return roads if roads and len( roads ) == count - 1 else None


ENGINE = Engine(
    id="osrm" , name="OSRM" , needs_key=False , url_key="osrm_url" ,
    signup_url="https://project-osrm.org" ,
    free_tier="Free public demo server, light use only; or self-host." ,
    fetch=fetch ,
    honours=frozenset( { "freeways" } ) ,
)
