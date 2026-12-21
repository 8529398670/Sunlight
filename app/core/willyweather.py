"""Sunrise and sunset as Willy Weather lists them, read from its public pages.

It is one opinion beside the app's own calculation, never the only one: the
site can change its pages or go away, and it covers the United States only.

A search is matched by where a place is, not by its name: "London" there is
London, Kentucky first. Nothing nearer than NEAR_KM is no answer.
"""
from __future__ import annotations

import math
import re
import threading
import time
from dataclasses import dataclass , field
from html.parser import HTMLParser
from urllib.parse import quote

from app.core import outbound

HOST = "sunrisesunset.willyweather.com"
NEAR_KM = 40.0
KEEP_SECONDS = 12 * 60 * 60
# A failure is remembered briefly, so a page that asks again does not hammer a
# site that is down.
KEEP_FAILURE_SECONDS = 5 * 60
KEEP_MOST = 500

KINDS = { "first-light": "first_light" , "sunrise": "sunrise" , "sunset": "sunset" , "last-light": "last_light" }
CLOCK = re.compile( r"^(\d{1,2}):(\d{2})\s*([ap]m)$" , re.IGNORECASE )
DAY = re.compile( r"^\d{4}-\d{2}-\d{2}$" )
# The page's own location, in a script on it.
PAGE_POSITION = re.compile( r'"lat":(-?\d+(?:\.\d+)?),"lng":(-?\d+(?:\.\d+)?)' )


class NotCoveredError( Exception ):
    """Willy Weather has nothing near the place."""


@dataclass
class Match:
    path: str
    name: str
    lat: float
    lon: float


@dataclass
class Day:
    date: str
    first_light: str = ""
    sunrise: str = ""
    sunset: str = ""
    last_light: str = ""


@dataclass
class Forecast:
    """location is the place Willy Weather matched, url its page."""

    location: str
    url: str
    days: list[ Day ] = field( default_factory=list )


def clock( text: str ) -> str:
    """ "6:45 am" as "06:45", or "" for anything else."""
    match = CLOCK.match( text.strip() )
    if match is None:
        return ""
    hour , minute = int( match[ 1 ] ) % 12 , int( match[ 2 ] )
    if match[ 3 ].lower() == "pm":
        hour += 12
    return f"{hour:02d}:{minute:02d}"


class _Page( HTMLParser ):
    """Reads either page: the search results, or a location's days."""

    def __init__( self ) -> None:
        super().__init__( convert_charrefs=True )
        self.matches: list[ Match ] = []
        self.days: list[ Day ] = []
        self.title = ""
        self._in_results = False
        self._in_forecast = False
        self._into = ""
        self._kind = ""

    def handle_starttag( self , tag: str , attributes: list[ tuple[ str , str | None ] ] ) -> None:
        attrs = { name: value or "" for name , value in attributes }
        classes = attrs.get( "class" , "" ).split()
        if tag == "title":
            self._into = "title"
        elif tag == "ul" and "search-results-list" in classes:
            self._in_results = True
        elif tag == "section":
            self._in_forecast = "forecast" in classes
        elif tag == "a" and self._in_results:
            try:
                self.matches.append( Match( attrs[ "href" ] , "" , float( attrs[ "data-lat" ] ) , float( attrs[ "data-lng" ] ) ) )
                self._into = "match"
            except ( KeyError , ValueError ):
                self._into = ""
        elif tag == "em" and self._into == "match":
            self._into = "county"
        elif self._in_forecast and tag == "time" and DAY.match( attrs.get( "datetime" , "" ) ):
            self.days.append( Day( attrs[ "datetime" ] ) )
        elif self._in_forecast and tag == "li":
            self._kind = next( ( KINDS[ name ] for name in classes if name in KINDS ) , "" )
        elif self._in_forecast and tag == "span" and self._kind and self.days:
            self._into = "clock"

    def handle_endtag( self , tag: str ) -> None:
        if tag == "ul":
            self._in_results = False
        if tag == "em" and self._into == "county":
            self._into = "match"
        elif tag in ( "title" , "a" , "span" ):
            self._into = ""

    def handle_data( self , data: str ) -> None:
        if self._into == "title":
            self.title += data
        elif self._into == "match":
            self.matches[ -1 ].name += data
        elif self._into == "clock":
            setattr( self.days[ -1 ] , self._kind , clock( data ) )


def kilometers( lat_a: float , lon_a: float , lat_b: float , lon_b: float ) -> float:
    a , b = math.radians( lat_a ) , math.radians( lat_b )
    half = math.sin( ( b - a ) / 2 ) ** 2 + math.cos( a ) * math.cos( b ) * math.sin( math.radians( lon_b - lon_a ) / 2 ) ** 2
    return 6371.0 * 2 * math.asin( min( 1.0 , math.sqrt( half ) ) )


def _read( target: str ) -> tuple[ _Page , str , str ]:
    body , path = outbound.fetch( HOST , target )
    page = _Page()
    page.feed( body )
    return page , body , path


def _forecast( page: _Page , path: str , name: str ) -> Forecast:
    days = [ day for day in page.days if day.sunrise or day.sunset ]
    if not days:
        raise outbound.FetchError( f"{HOST} gave a page with no times on it" )
    return Forecast( location=name , url=f"https://{HOST}{path}" , days=days )


def look_up( name: str , region: str , lat: float , lon: float ) -> Forecast:
    """Asks for the name and region, then the name alone. One match goes
    straight to its page; several come back as a list."""
    for words in ( f"{name}, {region}" if region else name , name ):
        page , body , path = _read( f"/search/search.html?query={quote( words )}" )
        if page.days:
            at = PAGE_POSITION.search( body )
            if at is not None and kilometers( lat , lon , float( at[ 1 ] ) , float( at[ 2 ] ) ) <= NEAR_KM:
                return _forecast( page , path , page.title.replace( " Sunrise / Sunset Times" , "" ).partition( " - " )[ 0 ].strip() )
            continue
        near = [ match for match in page.matches if match.path.startswith( "/" ) and not match.path.startswith( "//" ) ]
        near.sort( key=lambda match: kilometers( lat , lon , match.lat , match.lon ) )
        if near and kilometers( lat , lon , near[ 0 ].lat , near[ 0 ].lon ) <= NEAR_KM:
            chosen , _ , path = _read( quote( near[ 0 ].path ) )
            return _forecast( chosen , path , " ".join( near[ 0 ].name.split() ) )
    raise NotCoveredError()


class Cache:
    """What was read, for KEEP_SECONDS. Keyed by scope too: which places an
    instance's people look at is that instance's business."""

    def __init__( self ) -> None:
        self._lock = threading.Lock()
        self._kept: dict[ tuple[ str , str , str , float , float ] , tuple[ float , Forecast | Exception ] ] = {}

    def forecast( self , scope: str , name: str , region: str , lat: float , lon: float ) -> Forecast:
        key = ( scope , name , region , round( lat , 2 ) , round( lon , 2 ) )
        now = time.monotonic()
        with self._lock:
            kept = self._kept.get( key )
        if kept is None or kept[ 0 ] <= now:
            answer: Forecast | Exception
            try:
                answer = look_up( name , region , lat , lon )
            except ( NotCoveredError , outbound.FetchError ) as error:
                answer = error
            seconds = KEEP_FAILURE_SECONDS if isinstance( answer , outbound.FetchError ) else KEEP_SECONDS
            kept = ( now + seconds , answer )
            with self._lock:
                if len( self._kept ) >= KEEP_MOST:
                    self._kept.pop( next( iter( self._kept ) ) )
                self._kept[ key ] = kept
        if isinstance( kept[ 1 ] , Exception ):
            raise kept[ 1 ]
        return kept[ 1 ]
