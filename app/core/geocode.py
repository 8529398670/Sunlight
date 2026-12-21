"""Finding places. Neither service needs a key.

- search: a city or postal code, through Open-Meteo. It gives each place its
  time zone, which the sun screens need as much as its coordinates.
- addresses: a street address or a named place, through Photon, for the ends
  of a drive. It has no time zones; timezone_at asks Open-Meteo for one.
"""
from __future__ import annotations

import json
import threading
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

from app.core import outbound

HOST = "geocoding-api.open-meteo.com"
RESULTS_MOST = 8
ADDRESS_HOST = "photon.komoot.io"
ZONE_HOST = "api.open-meteo.com"
ZONES_MOST = 2000


@dataclass
class Found:
    name: str
    region: str
    country: str
    lat: float
    lon: float
    timezone: str


def _search( words: str , count: int ) -> list[ dict[ str , Any ] ]:
    query = urlencode( { "name": words , "count": count , "language": "en" , "format": "json" } )
    body , _ = outbound.fetch( HOST , f"/v1/search?{query}" )
    try:
        rows = json.loads( body ).get( "results" ) or []
    except ( ValueError , AttributeError ):
        raise outbound.FetchError( f"{HOST} sent something unreadable" ) from None
    return [ row for row in rows if isinstance( row , dict ) ]


def search( words: str ) -> list[ Found ]:
    """The places matching words. The service knows names, not addresses, so
    "Portland, Oregon" is asked as Portland, and what follows the comma picks
    among the answers."""
    name , _ , rest = words.partition( "," )
    hints = [ hint.casefold() for hint in rest.replace( "," , " " ).split() ]
    rows = _search( name.strip() , 50 if hints else RESULTS_MOST )
    if hints:
        def matches( row: dict[ str , Any ] ) -> bool:
            region = str( row.get( "admin1" , "" ) )
            country = str( row.get( "country" , "" ) )
            text = f"{region} {country}".casefold()
            # Two letters are a code, not part of a word: "or" is in "New York".
            codes = ( STATES.get( region.casefold() ) , str( row.get( "country_code" , "" ) ).casefold() )
            return all( hint in codes if len( hint ) == 2 else hint in text for hint in hints )
        rows = [ row for row in rows if matches( row ) ] or rows
    found: list[ Found ] = []
    for row in rows:
        try:
            place = Found(
                name=str( row[ "name" ] )[ :80 ] ,
                region=str( row.get( "admin1" ) or "" )[ :80 ] ,
                country=str( row.get( "country" ) or "" )[ :80 ] ,
                lat=float( row[ "latitude" ] ) ,
                lon=float( row[ "longitude" ] ) ,
                timezone=str( row[ "timezone" ] ) ,
            )
        except ( KeyError , TypeError , ValueError ):
            continue
        found.append( place )
    return found[ :RESULTS_MOST ]


@dataclass
class Address:
    name: str
    lat: float
    lon: float


def _address_name( row: dict[ str , Any ] ) -> str:
    """"Union Terminal, 1301 Western Avenue, Cincinnati, Ohio, United States"."""
    street = " ".join( str( row.get( part ) or "" ) for part in ( "housenumber" , "street" ) ).strip()
    parts = [ str( row.get( "name" ) or "" ) , street , str( row.get( "city" ) or "" ) , str( row.get( "state" ) or "" ) , str( row.get( "country" ) or "" ) ]
    return ", ".join( dict.fromkeys( part for part in parts if part ) )[ :200 ]


def addresses( words: str ) -> list[ Address ]:
    body , _ = outbound.fetch( ADDRESS_HOST , "/api/?" + urlencode( { "q": words , "limit": RESULTS_MOST , "lang": "en" } ) )
    try:
        rows = json.loads( body ).get( "features" ) or []
    except ( ValueError , AttributeError ):
        raise outbound.FetchError( f"{ADDRESS_HOST} sent something unreadable" ) from None
    found: list[ Address ] = []
    for row in rows:
        try:
            lon , lat = row[ "geometry" ][ "coordinates" ][ :2 ]
            address = Address( _address_name( row[ "properties" ] ) , round( float( lat ) , 5 ) , round( float( lon ) , 5 ) )
        except ( KeyError , TypeError , ValueError , AttributeError ):
            continue
        # The same building is often listed as several things.
        if address.name and all( each.name != address.name for each in found ):
            found.append( address )
    return found


_zones: dict[ tuple[ float , float ] , str ] = {}
_zones_lock = threading.Lock()


def timezone_at( lat: float , lon: float ) -> str:
    """The IANA time zone at a point. Only the point rounded to a tenth of a
    degree is sent, about 10 km, so near a zone's edge it can be the one next
    door."""
    spot = ( round( lat , 1 ) , round( lon , 1 ) )
    with _zones_lock:
        if spot in _zones:
            return _zones[ spot ]
    body , _ = outbound.fetch( ZONE_HOST , "/v1/forecast?" + urlencode( { "latitude": spot[ 0 ] , "longitude": spot[ 1 ] , "timezone": "auto" } ) )
    try:
        zone = str( json.loads( body )[ "timezone" ] )
    except ( ValueError , KeyError , TypeError ):
        raise outbound.FetchError( f"{ZONE_HOST} sent something unreadable" ) from None
    with _zones_lock:
        if len( _zones ) >= ZONES_MOST:
            _zones.clear()
        _zones[ spot ] = zone
    return zone


# What people type after the comma for a US state.
STATES = {
    "alabama": "al" , "alaska": "ak" , "arizona": "az" , "arkansas": "ar" , "california": "ca" , "colorado": "co" ,
    "connecticut": "ct" , "delaware": "de" , "florida": "fl" , "georgia": "ga" , "hawaii": "hi" , "idaho": "id" ,
    "illinois": "il" , "indiana": "in" , "iowa": "ia" , "kansas": "ks" , "kentucky": "ky" , "louisiana": "la" ,
    "maine": "me" , "maryland": "md" , "massachusetts": "ma" , "michigan": "mi" , "minnesota": "mn" ,
    "mississippi": "ms" , "missouri": "mo" , "montana": "mt" , "nebraska": "ne" , "nevada": "nv" ,
    "new hampshire": "nh" , "new jersey": "nj" , "new mexico": "nm" , "new york": "ny" , "north carolina": "nc" ,
    "north dakota": "nd" , "ohio": "oh" , "oklahoma": "ok" , "oregon": "or" , "pennsylvania": "pa" ,
    "rhode island": "ri" , "south carolina": "sc" , "south dakota": "sd" , "tennessee": "tn" , "texas": "tx" ,
    "utah": "ut" , "vermont": "vt" , "virginia": "va" , "washington": "wa" , "west virginia": "wv" ,
    "wisconsin": "wi" , "wyoming": "wy" , "washington, d.c.": "dc" ,
}
