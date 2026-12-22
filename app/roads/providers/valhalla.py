"""Valhalla (https://valhalla.github.io/valhalla/): the FOSSGIS public server
by default, no key; or your own (providers.valhalla_url).

When asked to avoid roads: use_highways 0 (stay off motorways and trunk roads as far as it
can), tolls and ferries discouraged. Unpaved roads left out (exclude_unpaved)
or tracks shunned (use_tracks) as the rules say. Up to two alternates.

It can also be given a line drawn elsewhere and answer the roads under it
(trace, TRACE)."""
from __future__ import annotations

from dataclasses import replace

from app.roads.providers import polyline
from app.roads.providers.base import NEVER , Ask , Candidate , Engine , Points , ProviderError , request_json


def _roads( leg: dict , count: int ) -> list[ str ]:
    """The road after each of a leg's points but the last."""
    roads = [ "" ] * max( 0 , count - 1 )
    for each in leg.get( "maneuvers" ) or []:
        names = each.get( "street_names" ) or []
        first , last = each.get( "begin_shape_index" , 0 ) , min( each.get( "end_shape_index" , 0 ) , len( roads ) )
        if names and first < last:
            roads[ first:last ] = [ str( names[ 0 ] ) ] * ( last - first )
    return roads


def _times( leg: dict , count: int , before: float ) -> list[ float ]:
    """Seconds from the start at each of a leg's points but the first. Each
    maneuver is one steady speed."""
    times = [ before ] * count
    for each in leg.get( "maneuvers" ) or []:
        first , last = each.get( "begin_shape_index" , 0 ) , min( each.get( "end_shape_index" , 0 ) , count - 1 )
        for index in range( first + 1 , last + 1 ):
            times[ index ] = times[ first ] + float( each.get( "time" , 0 ) ) * ( index - first ) / ( last - first )
    return times[ 1: ]


def trace( points: Points , ask: Ask | bool , key: str , url: str , timeout: float ) -> list[ Candidate ]:
    """The roads under a drawn line, as one candidate."""
    body = {
        "shape": [ { "lat": lat , "lon": lon } for lat , lon in points ] ,
        "costing": "auto" ,
        "shape_match": "map_snap" ,
        "units": "kilometers" ,
    }
    trip = request_json( url.rstrip( "/" ) + "/trace_route" , body=body , timeout=timeout ).get( "trip" ) or {}
    coords: list[ tuple[ float , float ] ] = []
    times: list[ float ] = []
    roads: list[ str ] = []
    for leg in trip.get( "legs" ) or []:
        line = polyline.decode( leg.get( "shape" , "" ) , 6 )
        if len( line ) < 2:
            continue
        if not coords:
            coords , times = [ line[ 0 ] ] , [ 0.0 ]
        coords += line[ 1: ]
        times += _times( leg , len( line ) , times[ -1 ] )
        roads += _roads( leg , len( line ) )
    if not coords or times[ -1 ] <= 0:
        raise ProviderError( "no roads found under the line" )
    return [ Candidate( coords=coords , seconds=times[ -1 ] , meters=float( trip.get( "summary" , {} ).get( "length" , 0 ) ) * 1000 , times=times , roads=roads if any( roads ) else None ) ]


def fetch( points: Points , ask: Ask | bool , key: str , url: str , timeout: float ) -> list[ Candidate ]:
    ask = Ask.coerce( ask )
    auto: dict = { "use_tolls": 0.2 , "use_ferry": 0.2 }
    if ask.backroads:
        auto[ "use_living_streets" ] = 0.3
    if ask.off( "freeways" ):
        auto[ "use_highways" ] = 0.0
    auto[ "use_tracks" ] = 0.0 if ask.off( "tracks" ) else 0.5
    if ask.unpaved == NEVER:
        auto[ "exclude_unpaved" ] = True
    body = {
        "locations": [ { "lat": lat , "lon": lon , "type": "break" if i in ( 0 , len( points ) - 1 ) else "through" }
                      for i , ( lat , lon ) in enumerate( points ) ] ,
        "costing": "auto" ,
        "costing_options": { "auto": auto } ,
        "directions_type": "maneuvers" ,
        "units": "kilometers" ,
        "alternates": 2 if len( points ) == 2 else 0 ,
    }
    answer = request_json( url.rstrip( "/" ) + "/route" , body=body , timeout=timeout )
    trips = [ answer.get( "trip" ) ] + [ alt.get( "trip" ) for alt in answer.get( "alternates" , [] ) ]
    out = []
    for trip in trips:
        if not trip:
            continue
        coords: list[ tuple[ float , float ] ] = []
        roads: list[ str ] = []
        for leg in trip.get( "legs" , [] ):
            line = polyline.decode( leg.get( "shape" , "" ) , 6 )
            joined = bool( coords and line and coords[ -1 ] == line[ 0 ] )
            if coords and line and not joined:
                roads.append( "" )
            coords.extend( line[ 1: ] if joined else line )
            roads += _roads( leg , len( line ) )
        summary = trip.get( "summary" , {} )
        out.append( Candidate( coords=coords , seconds=float( summary.get( "time" , 0 ) ) , meters=float( summary.get( "length" , 0 ) ) * 1000 ,
                              roads=roads if any( roads ) and len( roads ) == len( coords ) - 1 else None ) )
    if not out:
        raise ProviderError( "no route found" )
    return out


ENGINE = Engine(
    id="valhalla" , name="Valhalla" , needs_key=False , url_key="valhalla_url" ,
    signup_url="https://valhalla.openstreetmap.de" ,
    free_tier="Free public server (FOSSGIS), light use only; or self-host." ,
    fetch=fetch ,
    honours=frozenset( { "freeways" , "unpaved" , "tracks" } ) ,
)

# Not one of ENGINES: it plans nothing. The id keeps its answers apart in the cache.
TRACE = replace( ENGINE , id="valhalla-trace" , fetch=trace )
