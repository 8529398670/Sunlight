"""Sun glare along a drive (app/core/glare.py): finding the two ends, and
checking the drive between them.

Both are POSTs although neither changes anything: an address in a URL would
be kept by every log on the way."""
from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import date as Date
from datetime import datetime , timedelta , timezone
from typing import Annotated , Literal
from zoneinfo import ZoneInfo

from msgspec import Meta
from starlette.requests import Request
from starlette.responses import Response

from app.apidocs import PATH , SESSION_ONLY , NoInput , Reply , route
from app.apidocs import Request as RequestType
from app.core import geocode , glare , google_maps , google_tiles , outbound
from app.models import places
from app.roads import access as roads
from app.roads.providers import ENGINES
from app.roads.providers import polyline
from app.roads.providers.base import AVOID , USE , Ask , Candidate , ProviderError
from app.routes.helpers import Refused
from app.routes.sun import FIRST_YEAR , LAST_YEAR

ROUTES_MOST = 3
STOPS_MOST = 10
# Two ends closer than this are the same place.
SAME_SPOT_METERS = 20.0
# A drawn line of 5,000 points takes at most this many characters.
LINE_CHARACTERS_MOST = 60_000
# The roads found under a drawn line are used when they are as long as it is,
# give or take this share. Otherwise some of it was not found.
LINE_LENGTH_SHARE = 0.05
LEVELS: dict[ int , Literal[ "none" , "some" , "strong" ] ] = { glare.NONE: "none" , glare.SOME: "some" , glare.STRONG: "strong" }

EngineChoice = Annotated[ str , Meta( max_length=20 , description="From GET /api/glare/services (glare_services over MCP). Left out, google when you have a key for it or a shared one, or else osrm, which needs none." ) ]
ClockTime = Annotated[ str , Meta( pattern=r"^(([01]\d|2[0-3]):[0-5]\d)?$" , description="HH:MM, 24-hour, on the clock where the drive starts." , extra={ "error": "the time must be HH:MM" } ) ]


DrawnLine = Annotated[ str , Meta( max_length=LINE_CHARACTERS_MOST , description="The roads to follow from the start to the end, as an encoded polyline with 5 decimals, such as POST /api/glare/import (glare_import over MCP) answers. Empty lets the route service choose them." ) ]


def line_of( encoded: str , start: tuple[ float , float ] , end: tuple[ float , float ] ) -> list[ tuple[ float , float ] ]:
    """The points of a DrawnLine. Refused unless it goes from start to end."""
    if not encoded:
        return []
    try:
        line = polyline.decode( encoded )
    except ( IndexError , ValueError ):
        raise Refused( 400 , "the line is not an encoded polyline" ) from None
    if not 2 <= len( line ) <= google_maps.LINE_POINTS_MOST or any( abs( lat ) > 90 or abs( lon ) > 180 for lat , lon in line ):
        raise Refused( 400 , "the line is not an encoded polyline" )
    if any( glare.meters( a , b ) > 2 * google_maps.LINE_END_METERS for a , b in ( ( line[ 0 ] , start ) , ( line[ -1 ] , end ) ) ):
        raise Refused( 400 , "the line does not go from the start to the end" )
    return line


def minutes_of( clock: str ) -> int:
    return int( clock[ :2 ] ) * 60 + int( clock[ 3: ] )


def clock_of( minutes: int ) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


class Spot( RequestType ):
    lat: Annotated[ float , Meta( ge=-90 , le=90 ) ]
    lon: Annotated[ float , Meta( ge=-180 , le=180 ) ]


class RouteService( Reply ):
    id: str
    name: str


class ServicesReply( Reply ):
    services: Annotated[ list[ RouteService ] , Meta( description="The default one first." ) ]


def _google_key( request: Request ) -> str:
    return roads.access_for( request ).keys.get( "google" , "" )


@route(
    "GET /api/glare/services" , summary="Route services you can use" ,
    tag="Glare" ,
    description="The services that can plan a drive for you now: those that need no key, and those with a key of yours or a shared one." ,
    mcp="glare_services" , read_only=True ,
)
def list_services( request: Request , body: NoInput ) -> ServicesReply:
    mine = roads.access_for( request )
    usable = [ RouteService( id=engine.id , name=engine.name ) for engine in ENGINES.values() if mine.usable( engine.id ) ]
    usable.sort( key=lambda each: each.id != mine.default() )
    return ServicesReply( services=usable )


class MapReply( Reply ):
    google: Annotated[ bool , Meta( description="Whether Google's map can be drawn for you: there is a key for it, and Google lets that key have the Map Tiles API." ) ]


@route(
    "GET /api/glare/map" , summary="Whether the map is Google's" ,
    tag="Glare" , access=SESSION_ONLY ,
    description="The Glare screen draws Google's map when it can, and otherwise the ones that need no key." ,
)
def get_map( request: Request , body: NoInput ) -> MapReply:
    return MapReply( google=bool( google_tiles.session( _google_key( request ) , google_tiles.STREETS ) ) )


MapKind = Literal[ "streets" , "satellite" ]
Zoom = Annotated[ int , Meta( ge=0 , le=google_tiles.ZOOM_MOST ) ]


class MapTile( RequestType ):
    kind: Annotated[ MapKind , PATH ]
    zoom: Annotated[ int , PATH , Meta( ge=0 , le=google_tiles.ZOOM_MOST ) ]
    x: Annotated[ int , PATH , Meta( ge=0 ) ]
    y: Annotated[ int , PATH , Meta( ge=0 ) ]


@route(
    "GET /api/glare/tiles/{kind}/{zoom}/{x}/{y}" , summary="One picture of Google's map" ,
    tag="Glare" , access=SESSION_ONLY , errors=( 404 , 409 ) , reply_type="image/png" ,
    description="Fetched from Google with your key or the shared one. Not in the activity log, as it would say where a drive is." ,
    reply_description="The picture" ,
)
def get_map_tile( request: Request , body: MapTile ) -> Response:
    if max( body.x , body.y ) >= 2 ** body.zoom:
        raise Refused( 404 , "no such picture" )
    try:
        tile = google_tiles.tile( _google_key( request ) , body.kind , body.zoom , body.x , body.y )
    except outbound.FetchError as error:
        if isinstance( error , outbound.StatusError ) and error.status == 404:
            raise Refused( 404 , "no such picture" ) from None
        raise Refused( 409 , "Google's map did not answer" ) from None
    # Only in this person's browser, for as long as Google says.
    kept = re.search( r"max-age=(\d+)" , tile.cache_control )
    return Response( tile.body , media_type=tile.media_type , headers={ "cache-control": f"private, max-age={kept.group( 1 )}" if kept else "private, no-store" } )


class MapView( RequestType ):
    kind: MapKind
    zoom: Zoom
    north: Annotated[ float , Meta( ge=-90 , le=90 ) ]
    south: Annotated[ float , Meta( ge=-90 , le=90 ) ]
    east: Annotated[ float , Meta( ge=-180 , le=180 ) ]
    west: Annotated[ float , Meta( ge=-180 , le=180 ) ]


class MapCreditReply( Reply ):
    credit: Annotated[ str , Meta( description="Empty when Google did not say." ) ]


@route(
    "POST /api/glare/map/credit" , summary="Whose data Google's map shows" ,
    tag="Glare" , access=SESSION_ONLY ,
    description="The words to show on the part of Google's map in view. It changes nothing." ,
)
def get_map_credit( request: Request , body: MapView ) -> MapCreditReply:
    try:
        return MapCreditReply( credit=google_tiles.credit( _google_key( request ) , body.kind , body.zoom , body.north , body.south , body.east , body.west ) )
    except outbound.FetchError as error:
        print( f"[glare] {error}" , flush=True )
        return MapCreditReply( credit="" )


class SearchAddresses( RequestType ):
    q: Annotated[ str , Meta( max_length=200 , description="A street address, a city or a named place. At least 3 characters." ) ]
    near: Annotated[ Spot | None , Meta( description="Matches around here come first. It is rounded to about 10 km before it is sent." ) ] = None


class FoundAddress( Reply ):
    name: str
    lat: float
    lon: float


class SearchAddressesReply( Reply ):
    addresses: list[ FoundAddress ]


@route(
    "POST /api/glare/search" , summary="Search for an address" ,
    tag="Glare" , errors=( 409 , ) ,
    description="Up to 8 addresses or places matching what you type, for either end of a drive. "
    "It changes nothing. What you search for is sent to Google when you have a key for it or a shared one. "
    "Without one, or when Google finds nothing, it is sent to Photon and Nominatim, two public OpenStreetMap searches." ,
    mcp_note="Pass a result's lat and lon to glare_check." ,
    mcp="glare_search_address" , read_only=True ,
)
def search_addresses( request: Request , body: SearchAddresses ) -> SearchAddressesReply:
    words = " ".join( body.q.split() )
    if len( words ) < 3:
        raise Refused( 400 , "type at least 3 characters" )
    try:
        found = geocode.addresses( words , ( body.near.lat , body.near.lon ) if body.near else None , _google_key( request ) )
    except outbound.FetchError as error:
        print( f"[glare] {error}" , flush=True )
        raise Refused( 409 , "the address search did not answer; try again in a moment" ) from None
    return SearchAddressesReply( addresses=[ FoundAddress( name=each.name , lat=each.lat , lon=each.lon ) for each in found ] )


class ImportDrive( RequestType ):
    link: Annotated[ str , Meta( max_length=8000 , description="A Google Maps directions link, long or short, or the link of a My Map that anyone with the link can view." ) ]


class ImportedDrive( Reply ):
    name: Annotated[ str , Meta( description="What the map calls it. Empty for directions." ) ]
    start: FoundAddress
    stops: list[ FoundAddress ]
    end: FoundAddress
    line: Annotated[ str , Meta( description="The roads as a My Map draws them, or as Google plans the directions now, as an encoded polyline with 5 decimals. Empty when there are none." ) ]
    engine: Annotated[ str , Meta( description="The route service that planned line, to plan the way back with. Empty when none did." ) ]
    line_problem: Annotated[ str , Meta( description="Why directions came without Google's roads. Empty when they have them, and for a My Map." ) ]


class ImportDriveReply( Reply ):
    drives: Annotated[ list[ ImportedDrive ] , Meta( description="One for directions. A My Map has one for each of its directions, or without any, one for each layer of places." ) ]


def _google_roads( request: Request , drive: google_maps.Drive ) -> tuple[ list[ tuple[ float , float ] ] , str ]:
    """The roads Google gives for directions, or why there are none. A link to
    directions has only their places in it."""
    mine = roads.access_for( request )
    if not mine.usable( "google" ):
        return [] , f"Google {mine.why_not( 'google' )}"
    points = [ ( each.lat or 0.0 , each.lon or 0.0 ) for each in drive.places ]
    halts = tuple( index for index , each in enumerate( drive.places[ 1:-1 ] , 1 ) if not each.through )
    try:
        found = roads.drive( mine , points , "google" , Ask( freeways=AVOID if drive.no_highways else USE , now=True , halts=halts ) )
    except ProviderError as error:
        print( f"[glare] google planned no route for a link: {re.sub( r'[-+]?[0-9]+[.][0-9]+' , '#' , str( error ) )[ :200 ]}" , flush=True )
        return [] , f"Google did not plan it: {error}"
    line = google_maps.thinned( found[ drive.choice if drive.choice < len( found ) else 0 ].coords )
    if len( line ) < 2 or len( polyline.encode( line ) ) > LINE_CHARACTERS_MOST:
        return [] , "Google's route is too long to follow"
    if any( glare.meters( a , b ) > 2 * google_maps.LINE_END_METERS for a , b in ( ( line[ 0 ] , points[ 0 ] ) , ( line[ -1 ] , points[ -1 ] ) ) ):
        return [] , "Google's route does not reach both ends"
    return line , ""


@route(
    "POST /api/glare/import" , summary="Read a drive from a Google Maps link" ,
    tag="Glare" , errors=( 409 , ) ,
    description="The start, stops and end of the directions in a Google Maps or My Maps link. It changes nothing: check or save the drive with them. "
    "A short link or a My Map is read from Google, and a place the link only names is searched for as in POST /api/glare/search. "
    "A My Map also has the roads it draws. The roads of directions are not in their link, so with a Google key their places are sent to Google, which "
    "answers its route for now: the one picked in the link when it still offers it." ,
    mcp_note="Pass the places, and line if there is one, to glare_check." ,
    mcp="glare_import" , read_only=True ,
)
def import_drive( request: Request , body: ImportDrive ) -> ImportDriveReply:
    google_key = _google_key( request )

    def find( name: str , near: tuple[ float , float ] | None ) -> tuple[ float , float ] | None:
        found = geocode.addresses( name , near , google_key )
        return ( found[ 0 ].lat , found[ 0 ].lon ) if found else None

    def spot( place: google_maps.Place ) -> FoundAddress:
        return FoundAddress( name=place.name , lat=place.lat or 0.0 , lon=place.lon or 0.0 )

    try:
        found = [ google_maps.placed( each , find ) for each in google_maps.drives( body.link ) ]
    except google_maps.LinkError as error:
        raise Refused( 400 , str( error ) ) from None
    except outbound.FetchError as error:
        print( f"[glare] {error}" , flush=True )
        raise Refused( 409 , "Google Maps or the address search did not answer; try again in a moment" ) from None
    usable = [ each for each in found if len( each.places ) <= STOPS_MOST + 2 ]
    if not usable:
        raise Refused( 400 , f"that route has more than {STOPS_MOST} stops" )

    def imported( drive: google_maps.Drive ) -> ImportedDrive:
        line , problem = _google_roads( request , drive ) if drive.directions else ( drive.line , "" )
        return ImportedDrive(
            name=drive.name , start=spot( drive.places[ 0 ] ) , stops=[ spot( stop ) for stop in drive.places[ 1:-1 ] ] , end=spot( drive.places[ -1 ] ) ,
            line=polyline.encode( line ) , engine="google" if drive.directions and line else "" , line_problem=problem ,
        )

    return ImportDriveReply( drives=[ imported( each ) for each in usable ] )


class CheckGlare( RequestType ):
    start: Spot
    end: Spot
    stops: Annotated[ list[ Spot ] , Meta( max_length=STOPS_MOST , description="Places to drive through on the way, in order. With any, there is usually one route. No time is spent at them." ) ] = []
    line: DrawnLine = ""
    date: Annotated[ str , Meta( max_length=10 , description="The day you leave, as YYYY-MM-DD. Left out, today where the drive starts." ) ] = ""
    leave: Annotated[ ClockTime , Meta( description="When you leave, as HH:MM where the drive starts. Left out, now." ) ] = ""
    engine: EngineChoice = ""
    timezone: Annotated[ str , Meta( max_length=64 , description="The start's time zone, such as America/New_York. Left out, it is looked up." ) ] = ""
    with_line: Annotated[ bool , Meta( description="Also answer each route's line, for drawing it on a map, and day_levels." ) ] = False


class GlareStretch( Reply ):
    """Sun height, sun direction and heading are those at its worst moment."""

    begins: str
    ends: str
    level: Annotated[ Literal[ "some" , "strong" ] , Meta( description="strong: the sun within 15 degrees of straight ahead at its worst. some: within 30." ) ]
    strong_seconds: Annotated[ int , Meta( description="How long of it the glare is strong." ) ]
    heading: Annotated[ float , Meta( description="The way you drive, in degrees clockwise from north." ) ]
    sun_direction: float
    sun_height: Annotated[ float , Meta( description="Degrees above the horizon." ) ]
    angle: Annotated[ float , Meta( description="Degrees between straight ahead and the sun." ) ]


class GlareAtTime( Reply ):
    leave_at: str
    strong_seconds: int
    some_seconds: int


class GlareOnDay( Reply ):
    date: str
    strong_seconds: int
    some_seconds: int


class GlareWindow( Reply ):
    """Times are those of leaving."""

    leave_from: str
    leave_to: str
    strong_from: Annotated[ str , Meta( description="The first of them with strong glare. Empty when none has it." ) ]
    strong_to: str
    worst_at: str
    strong_seconds: Annotated[ int , Meta( description="At the worst time." ) ]
    some_seconds: int


class GlareSeason( Reply ):
    """A part of the year in which a leg, or the whole drive, has at least
    half of its worst glare, from one day of every week."""

    first_day: str
    last_day: Annotated[ str , Meta( description="Before first_day when the season goes on over the new year." ) ]
    level: Annotated[ Literal[ "some" , "strong" ] , Meta( description="The glare it is a season of. some only where there is never strong glare." ) ]
    leave_from: Annotated[ ClockTime , Meta( description="The earliest time of leaving that gives it on any of those days, as HH:MM. The times move with the season." ) ]
    leave_to: ClockTime
    worst_at: Annotated[ str , Meta( description="The day and time of leaving with the most glare, and of equals the one with the sun closest to straight ahead." ) ]
    strong_seconds: Annotated[ int , Meta( description="At the worst time." ) ]
    some_seconds: int


class GlareLine( Reply ):
    level: Literal[ "none" , "some" , "strong" ]
    points: Annotated[ list[ tuple[ float , float ] ] , Meta( description="Latitude and longitude, in the order driven." ) ]


class GlareLeg( Reply ):
    """Neighboring roads driven the same way. The sun is where it is closest
    to straight ahead on this leg."""

    roads: Annotated[ list[ str ] , Meta( description="The one or two roads that are most of it. Empty when the route service named none." ) ]
    heading: Annotated[ float , Meta( description="The way you drive, in degrees clockwise from north." ) ]
    begins: str
    ends: str
    seconds: int
    meters: int
    strong_seconds: int
    some_seconds: int
    sun_direction: float
    sun_height: Annotated[ float , Meta( description="Degrees above the horizon. Below 0, the sun is down." ) ]
    angle: Annotated[ float , Meta( description="Degrees between straight ahead and the sun." ) ]
    day: Annotated[ list[ GlareWindow ] , Meta( description="As the route's day, for this leg alone: the times of leaving on the whole drive that put glare on it." ) ]
    year: Annotated[ list[ GlareSeason ] , Meta( description="The parts of the year to avoid on this leg, the worst first. Empty when it has none, or under half a minute." ) ]
    year_levels: Annotated[ list[ str ] , Meta( description="Empty unless with_line. For each day in the route's year, one digit for leaving at every 10 minutes from 00:00: 0 no glare on this leg, 1 some, 2 strong on under half of it, 3 strong on half or more." ) ]
    first_piece: Annotated[ int , Meta( description="Where it starts in line, and in each of day_levels, counting from 0." ) ]
    pieces: Annotated[ int , Meta( description="How many of them it has." ) ]


class GlareRoute( Reply ):
    seconds: int
    meters: int
    arrives: str
    strong_seconds: int
    some_seconds: int
    stretches: list[ GlareStretch ]
    legs: Annotated[ list[ GlareLeg ] , Meta( description="The drive cut where its direction changes, in order. Together they are the whole of it." ) ]
    leave_times: Annotated[ list[ GlareAtTime ] , Meta( description="The same route left up to 3 hours earlier or later, every 15 minutes." ) ]
    day: Annotated[ list[ GlareWindow ] , Meta( description="The times to avoid leaving on that whole day. Leaving at any other time has no glare, or under half a minute." ) ]
    day_levels: Annotated[ list[ str ] , Meta( description="Empty unless with_line. The same route left at every 5 minutes of the day, from 00:00: one digit for each piece of line, 0 none, 1 some, 2 strong." ) ]
    year: Annotated[ list[ GlareOnDay ] , Meta( description="The same route, clock time and weekday, every week of the year." ) ]
    seasons: Annotated[ list[ GlareSeason ] , Meta( description="The parts of the year to avoid on this route, whatever time you leave, the worst first. Empty when it has none, or under half a minute." ) ]
    year_levels: Annotated[ list[ str ] , Meta( description="Empty unless with_line. For each day in year, one digit for leaving at every 10 minutes from 00:00: 0 no glare, 1 some, 2 strong for under half as long as at the route's worst, 3 strong for half as long or more." ) ]
    line: Annotated[ list[ GlareLine ] , Meta( description="Empty unless with_line." ) ]


class CheckGlareReply( Reply ):
    """Times are local to where the drive starts, with their offset from UTC."""

    leaves: str
    timezone: str
    engine: str
    engine_name: str
    clouds: Annotated[ list[ int ] , Meta( description="The forecast share of the sky under cloud where the drive starts, in percent, for each hour of the day. Empty without a forecast. The glare is for a clear sky all the same." ) ]
    routes: Annotated[ list[ GlareRoute ] , Meta( description="The service's own order, best first: one, or up to three." ) ]


def _zone( body: CheckGlare ) -> str:
    if body.timezone:
        if not places.known_timezone( body.timezone ):
            raise Refused( 400 , "unknown time zone" )
        return body.timezone
    try:
        found = geocode.timezone_at( body.start.lat , body.start.lon )
    except outbound.FetchError as error:
        print( f"[glare] {error}" , flush=True )
        found = ""
    if not places.known_timezone( found ):
        raise Refused( 409 , "the time zone search did not answer; try again in a moment" )
    return found


def _clouds( body: CheckGlare , day: Date , zone: ZoneInfo ) -> list[ int ]:
    """None for a day the forecast does not reach. The answer is worth having
    without them, so a forecast that fails is only logged."""
    if not 0 <= ( day - datetime.now( zone ).date() ).days < geocode.CLOUD_DAYS:
        return []
    try:
        return geocode.clouds_on( body.start.lat , body.start.lon , day.isoformat() , zone.key )
    except outbound.FetchError as error:
        print( f"[glare] {error}" , flush=True )
        return []


def _candidates( request: Request , body: CheckGlare , leaving: datetime ) -> list[ Candidate ]:
    mine = roads.access_for( request )
    engine = ENGINES[ body.engine ]
    if not mine.usable( engine.id ):
        raise Refused( 409 , mine.why_not( engine.id ) )
    ends = [ ( each.lat , each.lon ) for each in ( body.start , *body.stops , body.end ) ]
    # Traffic is only known for a departure still to come.
    ahead = leaving > datetime.now( timezone.utc ) + timedelta( minutes=1 )
    ask = Ask( depart=leaving.strftime( "%Y-%m-%dT%H:%M:%SZ" ) if ahead and engine.id == "google" else "" )
    try:
        return roads.drive( mine , ends , engine.id , ask )
    except ProviderError as error:
        # The log keeps no more of an answer than its kind: some services
        # repeat the coordinates in it.
        print( f"[glare] {engine.id} planned no route: {re.sub( r'[-+]?[0-9]+[.][0-9]+' , '#' , str( error ) )[ :200 ]}" , flush=True )
        raise Refused( 409 , f"{engine.name} did not plan this drive: {error}" ) from None


def _followed( request: Request , body: CheckGlare , line: list[ tuple[ float , float ] ] , leaving: datetime ) -> tuple[ str , Candidate ]:
    """The roads of a drawn line, and the engine that timed them. When they
    cannot be told from it, the line itself, at the speed of the planned drive."""
    length = sum( glare.meters( a , b ) for a , b in zip( line , line[ 1: ] ) )
    try:
        found = roads.follow( roads.access_for( request ) , line )
        if abs( found.meters - length ) <= length * LINE_LENGTH_SHARE:
            return "valhalla" , found
        print( "[glare] valhalla found only some of the roads of a drawn line" , flush=True )
    except ProviderError as error:
        print( f"[glare] valhalla did not follow a drawn line: {re.sub( r'[-+]?[0-9]+[.][0-9]+' , '#' , str( error ) )[ :200 ]}" , flush=True )
    planned = _candidates( request , body , leaving )[ 0 ]
    return body.engine , Candidate( coords=line , seconds=planned.seconds * length / max( planned.meters , 1.0 ) , meters=length )


def _route( found: Candidate , leaving: datetime , day: Date , minutes: int , zone: ZoneInfo , with_line: bool ) -> GlareRoute:
    pieces = glare.cut( found.coords , found.times , found.seconds )
    suns = glare.seen( pieces , leaving )
    strong , some = glare.totals( pieces , suns )
    rows = glare.whole_day( pieces , day , zone )

    def clock( at: int | None ) -> str:
        return "" if at is None else glare.leaving_at( day , at , zone ).astimezone( zone ).isoformat( timespec="seconds" )

    def local( after: float ) -> str:
        return ( leaving + timedelta( seconds=round( after ) ) ).astimezone( zone ).isoformat( timespec="seconds" )

    def window( each: glare.Window ) -> GlareWindow:
        return GlareWindow(
            leave_from=clock( each.first ) , leave_to=clock( each.last ) , strong_from=clock( each.strong_first ) , strong_to=clock( each.strong_last ) ,
            worst_at=clock( each.worst ) , strong_seconds=round( each.strong ) , some_seconds=round( each.some ) ,
        )

    def season( each: glare.Season ) -> GlareSeason:
        worst = glare.leaving_at( each.worst.day , each.worst.minutes , zone ).astimezone( zone )
        return GlareSeason(
            first_day=each.first.isoformat() , last_day=each.last.isoformat() , level="strong" if each.level == glare.STRONG else "some" ,
            leave_from=clock_of( each.earliest ) , leave_to=clock_of( each.latest ) , worst_at=worst.isoformat( timespec="seconds" ) ,
            strong_seconds=round( each.worst.strong ) , some_seconds=round( each.worst.some ) ,
        )

    def leg( each: glare.Leg , year: list[ list[ glare.Moment ] ] ) -> GlareLeg:
        last = each.first + each.count
        mine , above = pieces[ each.first:last ] , suns[ each.first:last ]
        closest = glare.leg_sun( above )
        strongly , partly = glare.totals( mine , above )
        begins , ends = mine[ 0 ].after , mine[ -1 ].after + mine[ -1 ].seconds
        return GlareLeg(
            roads=glare.roads_between( found.coords , found.times , found.seconds , found.roads , begins , ends ) ,
            heading=round( each.heading , 1 ) , begins=local( begins ) , ends=local( ends ) , seconds=round( each.seconds ) ,
            meters=round( sum( glare.meters( a , b ) for piece in mine for a , b in zip( piece.line , piece.line[ 1: ] ) ) ) ,
            strong_seconds=strongly , some_seconds=partly ,
            sun_direction=round( closest.direction , 1 ) , sun_height=round( closest.height , 1 ) , angle=round( closest.angle , 1 ) ,
            day=[ window( spell ) for spell in glare.windows( mine , [ row[ each.first:last ] for row in rows ] ) ] ,
            year=[ season( part ) for part in glare.seasons( each , year ) ] ,
            year_levels=glare.year_levels( each , year ) if with_line else [] ,
            first_piece=each.first , pieces=each.count ,
        )

    ways = glare.legs( pieces )
    years = glare.leg_years( pieces , ways , day , zone )
    whole = glare.drive_year( years )
    return GlareRoute(
        seconds=round( found.seconds ) ,
        meters=round( found.meters ) ,
        arrives=local( found.seconds ) ,
        strong_seconds=strong ,
        some_seconds=some ,
        stretches=[
            GlareStretch(
                begins=local( each.start ) , ends=local( each.end ) , level="strong" if each.level == glare.STRONG else "some" , strong_seconds=round( each.strong ) ,
                heading=round( each.heading , 1 ) , sun_direction=round( each.direction , 1 ) , sun_height=round( each.height , 1 ) , angle=round( each.angle , 1 ) ,
            )
            for each in glare.stretches( pieces , suns )
        ] ,
        leave_times=[
            GlareAtTime( leave_at=at.astimezone( zone ).isoformat( timespec="seconds" ) , strong_seconds=strongly , some_seconds=partly )
            for at , strongly , partly in glare.other_times( pieces , leaving )
        ] ,
        legs=[ leg( each , year ) for each , year in zip( ways , years ) ] ,
        day=[ window( each ) for each in glare.windows( pieces , rows ) ] ,
        day_levels=rows if with_line else [] ,
        year=[ GlareOnDay( date=each.isoformat() , strong_seconds=strongly , some_seconds=partly ) for each , strongly , partly in glare.whole_year( pieces , day , minutes , zone ) ] ,
        seasons=[ season( each ) for each in glare.seasons( glare.whole_leg( pieces ) , whole ) ] ,
        year_levels=glare.drive_levels( whole ) if with_line else [] ,
        line=[
            GlareLine( level=LEVELS[ sun.level ] , points=[ ( round( lat , 5 ) , round( lon , 5 ) ) for lat , lon in piece.line ] )
            for piece , sun in zip( pieces , suns )
        ] if with_line else [] ,
    )


@route(
    "POST /api/glare/check" , summary="Check a drive for sun glare" ,
    tag="Glare" , errors=( 409 , ) ,
    description="Plans the drive and says when the sun will be in the driver's eyes on each way there and on each leg of it, which times of the "
    "day to avoid leaving, and which weeks of the year are worst, for the drive and for each leg. It changes nothing. Hills, buildings, trees and "
    "clouds are not counted (the cloud forecast is answered beside it), nor is traffic, except by Google for a drive still to come. The two ends and any stops are sent to the route service, and a line to Valhalla, which names and times its roads." ,
    mcp="glare_check" , read_only=True ,
)
def check_glare( request: Request , body: CheckGlare ) -> CheckGlareReply:
    body.engine = body.engine or roads.access_for( request ).default()
    if body.engine not in ENGINES:
        raise Refused( 400 , "unknown route service" )
    # A round trip is a drive once it has a stop somewhere else.
    if all( glare.meters( ( body.start.lat , body.start.lon ) , ( each.lat , each.lon ) ) < SAME_SPOT_METERS for each in ( *body.stops , body.end ) ):
        raise Refused( 400 , "the start and the end are the same place" )
    line = line_of( body.line , ( body.start.lat , body.start.lon ) , ( body.end.lat , body.end.lon ) )
    name = _zone( body )
    zone = ZoneInfo( name )
    now = datetime.now( zone )
    try:
        day = Date.fromisoformat( body.date ) if body.date else now.date()
    except ValueError:
        raise Refused( 400 , "date must be YYYY-MM-DD" ) from None
    if not FIRST_YEAR <= day.year <= LAST_YEAR:
        raise Refused( 400 , f"the year must be {FIRST_YEAR} to {LAST_YEAR}" )
    minutes = minutes_of( body.leave ) if body.leave else now.hour * 60 + now.minute
    leaving = glare.leaving_at( day , minutes , zone )
    with ThreadPoolExecutor( max_workers=1 ) as pool:
        clouds = pool.submit( _clouds , body , day , zone )
        if line:
            engine , followed = _followed( request , body , line , leaving )
            found = [ followed ]
        else:
            engine , found = body.engine , _candidates( request , body , leaving )[ :ROUTES_MOST ]
    return CheckGlareReply(
        leaves=leaving.astimezone( zone ).isoformat( timespec="seconds" ) ,
        timezone=name ,
        engine=engine ,
        engine_name=ENGINES[ engine ].name ,
        clouds=clouds.result() ,
        routes=[ _route( each , leaving , day , minutes , zone , body.with_line ) for each in found ] ,
    )
