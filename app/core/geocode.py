"""Finding a place by name or postal code, through Open-Meteo's free search.
It needs no key, and gives each place its time zone, which the sun screens
need as much as its coordinates."""
from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

from app.core import outbound

HOST = "geocoding-api.open-meteo.com"
RESULTS_MOST = 8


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
