"""Finding places. Only Google needs a key.

- search: a city or postal code, through Open-Meteo. It gives each place its
  time zone, which the sun screens need as much as its coordinates.
- addresses: a street address or a named place, for the ends of a
  drive: through Google for whoever has a key, or else Photon and Nominatim.
  They give no time zones; timezone_at asks Open-Meteo for one.
- clouds_on and climate_at: the cloud forecast, and how sunny a place really
  is, both from Open-Meteo.
"""
from __future__ import annotations

import json
import re
import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date , timedelta
from typing import Any
from urllib.parse import urlencode

from app.core import outbound
from app.roads.providers.base import ProviderError , request_json

HOST = "geocoding-api.open-meteo.com"
RESULTS_MOST = 8
GOOGLE_URL = "https://places.googleapis.com/v1/places:searchText"
GOOGLE_FIELDS = "places.displayName,places.formattedAddress,places.location"
# The widest circle Google takes, in meters.
GOOGLE_NEAR_METERS = 50_000.0
ADDRESS_HOST = "photon.komoot.io"
NUMBER_HOST = "nominatim.openstreetmap.org"
NUMBER_EVERY_SECONDS = 1.0
WAIT_MOST_SECONDS = 5.0
ANSWER_KEPT_SECONDS = 24 * 60 * 60
ANSWERS_MOST = 500
# How close, in degrees, two services' answers are when they are one place:
# about 50 m.
SAME_SPOT = 0.0005
ZONE_HOST = "api.open-meteo.com"
ZONES_MOST = 2000

Point = tuple[ float , float ]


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
    # The house number, "" for anything but a street address.
    number: str = ""


# An apartment in a street address, which Nominatim finds nothing for.
UNIT = re.compile( r"^(\d\S*\s.*?)[\s,]+(?:(?:apartment|apt|suite|ste|unit|room|rm)\.?\s*#?\s*|#\s*)(?:\d[\w-]*|[a-z]\d*)(\s|,|$)" , re.IGNORECASE )


def without_unit( words: str ) -> str:
    return UNIT.sub( r"\1\2" , words ).strip()


def house_numbers( words: str ) -> set[ str ]:
    """The words that can be a house number, none when this cannot be a street
    address."""
    parts = words.casefold().replace( "," , " " ).split()
    numbers = { part for part in parts if part[ 0 ].isdigit() }
    return set() if len( numbers ) == len( set( parts ) ) else numbers


def _address( name: object , number: object , street: object , rest: list[ object ] , lat: object , lon: object ) -> Address | None:
    """"Union Terminal, 1301 Western Avenue, Cincinnati, Ohio, United States"."""
    house = str( number or "" ) if street else ""
    parts = [ str( name or "" ) , f"{house} {street or ''}".strip() , *( str( part or "" ) for part in rest ) ]
    words = ", ".join( dict.fromkeys( part for part in parts if part ) )[ :200 ]
    spot = ( round( float( str( lat ) ) , 5 ) , round( float( str( lon ) ) , 5 ) )
    if not words or not ( -90 <= spot[ 0 ] <= 90 and -180 <= spot[ 1 ] <= 180 ):
        return None
    return Address( words , *spot , house )


def _ask_google( words: str , near: Point | None , key: str ) -> list[ Address ]:
    """Google's Places API (New), Text Search."""
    query: dict[ str , object ] = { "textQuery": words , "pageSize": RESULTS_MOST , "languageCode": "en" }
    if near:
        # Only a preference: places outside the circle are found too.
        query[ "locationBias" ] = { "circle": { "center": { "latitude": near[ 0 ] , "longitude": near[ 1 ] } , "radius": GOOGLE_NEAR_METERS } }
    try:
        answer = request_json( GOOGLE_URL , body=query , headers={ "X-Goog-Api-Key": key , "X-Goog-FieldMask": GOOGLE_FIELDS } , timeout=outbound.TIMEOUT_SECONDS )
    except ProviderError as error:
        raise outbound.FetchError( f"Google's address search: {error}" ) from None
    found: list[ Address ] = []
    for row in ( answer.get( "places" ) if isinstance( answer , dict ) else None ) or []:
        try:
            name , where = str( ( row.get( "displayName" ) or {} ).get( "text" ) or "" ) , str( row.get( "formattedAddress" ) or "" )
            # A street address is named by its own beginning.
            address = _address( "" if where.casefold().startswith( name.casefold() ) else name , "" , "" , [ where ] , row[ "location" ][ "latitude" ] , row[ "location" ][ "longitude" ] )
        except ( KeyError , TypeError , ValueError , AttributeError ):
            continue
        if address:
            found.append( address )
    return found


def _ask_photon( words: str , near: Point | None ) -> list[ Address ]:
    # More than are shown: the same building is often listed as several things.
    query: dict[ str , object ] = { "q": words , "limit": RESULTS_MOST * 2 , "lang": "en" }
    if near:
        # Photon's own weight for being near, or a smaller zoom, puts Paris,
        # Kentucky before Paris, France.
        query |= { "lat": near[ 0 ] , "lon": near[ 1 ] , "zoom": 11 , "location_bias_scale": 0.5 }
    body , _ = outbound.fetch( ADDRESS_HOST , "/api/?" + urlencode( query ) )
    try:
        rows = json.loads( body ).get( "features" ) or []
    except ( ValueError , AttributeError ):
        raise outbound.FetchError( f"{ADDRESS_HOST} sent something unreadable" ) from None
    found: list[ Address ] = []
    for row in rows:
        try:
            lon , lat = row[ "geometry" ][ "coordinates" ][ :2 ]
            of = row[ "properties" ]
            address = _address( of.get( "name" ) , of.get( "housenumber" ) , of.get( "street" ) , [ of.get( "city" ) , of.get( "state" ) , of.get( "country" ) ] , lat , lon )
        except ( KeyError , TypeError , ValueError , AttributeError ):
            continue
        if address:
            found.append( address )
    return found


def _ask_nominatim( words: str , near: Point | None ) -> list[ Address ]:
    query: dict[ str , object ] = { "q": without_unit( words ) , "format": "jsonv2" , "addressdetails": 1 , "limit": RESULTS_MOST , "accept-language": "en" }
    if near and any( each.isdigit() for each in words ):
        # Only a preference: places outside the box are found too. Not for a
        # name: it would put Paris, Kentucky before Paris, France.
        south , north = max( near[ 0 ] - 1 , -90 ) , min( near[ 0 ] + 1 , 90 )
        west , east = max( near[ 1 ] - 1 , -180 ) , min( near[ 1 ] + 1 , 180 )
        query[ "viewbox" ] = f"{west:.1f},{north:.1f},{east:.1f},{south:.1f}"
    _take_turn()
    body , _ = outbound.fetch( NUMBER_HOST , "/search?" + urlencode( query ) )
    try:
        rows = json.loads( body )
    except ValueError:
        rows = None
    if not isinstance( rows , list ):
        raise outbound.FetchError( f"{NUMBER_HOST} sent something unreadable" )
    found: list[ Address ] = []
    for row in rows:
        try:
            of = row.get( "address" ) or {}
            town = next( ( of[ kind ] for kind in ( "city" , "town" , "village" , "hamlet" , "municipality" ) if of.get( kind ) ) , "" )
            address = _address( row.get( "name" ) , of.get( "house_number" ) , of.get( "road" ) , [ town , of.get( "state" ) , of.get( "country" ) ] , row[ "lat" ] , row[ "lon" ] )
        except ( KeyError , TypeError , ValueError , AttributeError ):
            continue
        if address:
            found.append( address )
    return found


_turn_lock = threading.Lock()
_next_turn = 0.0


def _take_turn() -> None:
    """Waits until Nominatim may be asked: once a second from everyone here
    together, https://operations.osmfoundation.org/policies/nominatim/"""
    global _next_turn
    with _turn_lock:
        now = time.monotonic()
        turn = max( _next_turn , now )
        if turn - now > WAIT_MOST_SECONDS:
            raise outbound.FetchError( f"too many searches are waiting for {NUMBER_HOST}" )
        _next_turn = turn + NUMBER_EVERY_SECONDS
    time.sleep( turn - now )


_answers: dict[ tuple[ object , ... ] , tuple[ float , list[ Address ] ] ] = {}
_answers_lock = threading.Lock()


def _held( ask: Callable[ [ str , Point | None ] , list[ Address ] ] , words: str , near: Point | None ) -> list[ Address ]:
    """What ask answers, or answered in the last day. Only in memory."""
    key = ( ask.__name__ , words.casefold() , near )
    with _answers_lock:
        until , found = _answers.get( key , ( 0.0 , [] ) )
    if time.monotonic() < until:
        return found
    found = ask( words , near )
    with _answers_lock:
        _answers.pop( key , None )
        if len( _answers ) >= ANSWERS_MOST:
            del _answers[ next( iter( _answers ) ) ]
        _answers[ key ] = ( time.monotonic() + ANSWER_KEPT_SECONDS , found )
    return found


def _combine( *lists: list[ Address ] ) -> list[ Address ]:
    """The lists after one another, without what an earlier one has."""
    found: list[ Address ] = []
    for each_list in lists:
        before = list( found )
        for each in each_list:
            known = any( abs( each.lat - other.lat ) < SAME_SPOT and abs( each.lon - other.lon ) < SAME_SPOT for other in before )
            if not known and all( each.name != other.name for other in found ):
                found.append( each )
    return found[ :RESULTS_MOST ]


def addresses( words: str , near: Point | None = None , google_key: str = "" ) -> list[ Address ]:
    """Best first. With a key Google is asked, and the others only when it
    fails or finds nothing. Photon knows few house numbers and answers with other
    streets instead; Nominatim also works numbers out from the ones around
    them. So it is asked too when this may be a street address, or when Photon
    had nothing. One of the two answering is enough."""
    if near:
        near = ( round( near[ 0 ] , 1 ) , round( near[ 1 ] , 1 ) )
    if google_key:
        def google( words: str , near: Point | None ) -> list[ Address ]:
            return _ask_google( words , near , google_key )

        try:
            if known := _held( google , words , near ):
                return _combine( known )
        except outbound.FetchError as error:
            print( f"[geocode] {error}" , flush=True )
    numbers = house_numbers( words )
    with ThreadPoolExecutor( max_workers=1 ) as pool:
        asked = pool.submit( _held , _ask_nominatim , words , near ) if numbers else None
        failed: outbound.FetchError | None = None
        found: list[ Address ] = []
        try:
            found = _held( _ask_photon , words , near )
        except outbound.FetchError as error:
            failed = error
        if asked is None and found:
            return _combine( found )
        try:
            others = asked.result() if asked else _held( _ask_nominatim , words , near )
        except outbound.FetchError as error:
            if failed:
                raise outbound.FetchError( f"{failed}; {error}" ) from None
            print( f"[geocode] {error}" , flush=True )
            return _combine( found )
    exact = [ each for each in others if each.number.casefold() in numbers ]
    return _combine( exact , found , [ each for each in others if each not in exact ] )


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


CLOUDS_KEPT_SECONDS = 60 * 60
# How far ahead Open-Meteo's forecast reaches, counting today.
CLOUD_DAYS = 16
_clouds: dict[ tuple[ float , float , str , str ] , tuple[ float , list[ int ] ] ] = {}


def clouds_on( lat: float , lon: float , day: str , zone: str ) -> list[ int ]:
    """How much of the sky is forecast to be cloud, in percent, for each hour
    of a day on that zone's clock: 24, or none without a forecast. The point
    is rounded as for timezone_at."""
    key = ( round( lat , 1 ) , round( lon , 1 ) , day , zone )
    with _zones_lock:
        until , held = _clouds.get( key , ( 0.0 , [] ) )
    if time.monotonic() < until:
        return held
    query = { "latitude": key[ 0 ] , "longitude": key[ 1 ] , "hourly": "cloud_cover" , "timezone": zone , "start_date": day , "end_date": day }
    body , _ = outbound.fetch( ZONE_HOST , "/v1/forecast?" + urlencode( query ) )
    try:
        hourly = json.loads( body )[ "hourly" ]
        by_hour = { int( str( at )[ 11:13 ] ): round( float( cover ) ) for at , cover in zip( hourly[ "time" ] , hourly[ "cloud_cover" ] ) if cover is not None }
    except ( ValueError , KeyError , TypeError ):
        raise outbound.FetchError( f"{ZONE_HOST} sent something unreadable" ) from None
    # An hour the clocks skip has no forecast of its own: the one before it.
    found = [ by_hour.get( hour , by_hour.get( hour - 1 , 0 ) ) for hour in range( 24 ) ] if len( by_hour ) >= 23 else []
    with _zones_lock:
        if len( _clouds ) >= ZONES_MOST:
            _clouds.clear()
        _clouds[ key ] = ( time.monotonic() + CLOUDS_KEPT_SECONDS , found )
    return found


CLIMATE_HOST = "archive-api.open-meteo.com"
CLIMATE_YEARS = 5
CLIMATE_KEPT_SECONDS = 30 * 24 * 60 * 60
# A failure is remembered briefly, so a page that asks again does not hammer a
# service that is down.
CLIMATE_FAILURE_SECONDS = 5 * 60
CLIMATES_MOST = 500
MEGAJOULES_PER_KWH = 3.6


@dataclass
class Climate:
    """What the weather let through in a typical year. The lists have a value
    for each month, January first: the mean of its days."""

    first_year: int
    last_year: int
    sun_hours: list[ float ]
    energy_kwh: list[ float ]
    sun_hours_year: float
    energy_kwh_year: float


_climates: dict[ tuple[ float , float , int ] , tuple[ float , Climate | None ] ] = {}


def _monthly( days: list[ str ] , values: list[ Any ] , divide: float ) -> list[ float ]:
    sums , counts = [ 0.0 ] * 12 , [ 0 ] * 12
    for day , value in zip( days , values ):
        if value is not None:
            month = int( str( day )[ 5:7 ] ) - 1
            sums[ month ] += float( value ) / divide
            counts[ month ] += 1
    # A month without a single day has no mean, so there is no year either.
    return [ total / count for total , count in zip( sums , counts ) ]


def climate_at( lat: float , lon: float ) -> Climate:
    """Sunshine hours and the sun's energy on level ground, clouds counted:
    the last whole years together. The point is rounded as for timezone_at."""
    last = date.today().year - 1
    # The newest days arrive about a week late.
    if date.today() < date( last + 1 , 1 , 1 ) + timedelta( days=10 ):
        last -= 1
    key = ( round( lat , 1 ) , round( lon , 1 ) , last )
    with _zones_lock:
        until , held = _climates.get( key , ( 0.0 , None ) )
    if time.monotonic() < until:
        if held is None:
            raise outbound.FetchError( f"{CLIMATE_HOST} failed a moment ago" )
        return held
    first = last - CLIMATE_YEARS + 1
    found: Climate | None = None
    try:
        found = _ask_climate( key[ 0 ] , key[ 1 ] , first , last )
    finally:
        with _zones_lock:
            if len( _climates ) >= CLIMATES_MOST:
                _climates.clear()
            _climates[ key ] = ( time.monotonic() + ( CLIMATE_KEPT_SECONDS if found else CLIMATE_FAILURE_SECONDS ) , found )
    return found


def _ask_climate( lat: float , lon: float , first: int , last: int ) -> Climate:
    query = {
        "latitude": lat , "longitude": lon , "start_date": f"{first}-01-01" , "end_date": f"{last}-12-31" ,
        "daily": "sunshine_duration,shortwave_radiation_sum" , "timezone": "auto" ,
    }
    body , _ = outbound.fetch( CLIMATE_HOST , "/v1/archive?" + urlencode( query ) )
    try:
        daily = json.loads( body )[ "daily" ]
        hours = _monthly( daily[ "time" ] , daily[ "sunshine_duration" ] , 3600 )
        energy = _monthly( daily[ "time" ] , daily[ "shortwave_radiation_sum" ] , MEGAJOULES_PER_KWH )
    except ( ValueError , KeyError , TypeError , IndexError , ZeroDivisionError ):
        raise outbound.FetchError( f"{CLIMATE_HOST} sent something unreadable" ) from None

    def year( means: list[ float ] ) -> float:
        return sum( mean * days for mean , days in zip( means , MONTH_DAYS ) )

    return Climate( first , last , hours , energy , year( hours ) , year( energy ) )


# With February's share of a leap day.
MONTH_DAYS = ( 31 , 28.25 , 31 , 30 , 31 , 30 , 31 , 31 , 30 , 31 , 30 , 31 )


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
