"""Sun glare along a drive: when the sun is low and close to straight ahead.

A route is cut into pieces of about a minute. Each has a time, a place and a
heading, and its glare is the angle between straight ahead and the sun. The
road is taken as level and the horizon as flat: hills, buildings, trees and
clouds are not known here.

STRONG_DEGREES and SOME_DEGREES are a rule of thumb, not a standard. Glare
falls off quickly with the angle, and a sun visor covers most of what is
higher.
"""
from __future__ import annotations

import math
from bisect import bisect_right
from dataclasses import dataclass
from datetime import date , datetime , timedelta , timezone
from zoneinfo import ZoneInfo

import astronomy
from astronomy import Body , Observer , Time

from app.core.sun import HORIZON_DEGREES

STRONG_DEGREES = 15.0
SOME_DEGREES = 30.0
NONE , SOME , STRONG = 0 , 1 , 2

PIECE_SECONDS = 60.0
# A drive longer than this many minutes gets longer pieces, not more.
PIECES_MOST = 360
# Points kept to draw one piece.
PIECE_POINTS = 8
# Glare that stops for less than this is one stretch.
GAP_SECONDS = 150.0
# Less movement than this in a piece says nothing about its heading.
STILL_METERS = 5.0
EARTH_METERS = 6371008.8
# How far the sky turns in a second, in degrees.
SKY_DEGREES_PER_SECOND = 360.98564736629 / 86400.0

LEAVE_STEP_MINUTES = 15
LEAVE_STEPS = 12

Point = tuple[ float , float ]


@dataclass
class Piece:
    """seconds is how long it takes, after seconds since leaving. heading is
    in degrees clockwise from north."""

    after: float
    seconds: float
    lat: float
    lon: float
    heading: float
    line: list[ Point ]


@dataclass
class Seen:
    """The sun from a piece: its height and direction, and how far it is from
    straight ahead, all in degrees."""

    height: float
    direction: float
    angle: float
    level: int


@dataclass
class Stretch:
    """Glare without a real break. The sun and the heading are those where it
    is closest to straight ahead."""

    start: float
    end: float
    level: int
    heading: float
    height: float
    direction: float
    angle: float


def meters( a: Point , b: Point ) -> float:
    lat_a , lat_b = math.radians( a[ 0 ] ) , math.radians( b[ 0 ] )
    half_lat = ( lat_b - lat_a ) / 2
    half_lon = math.radians( b[ 1 ] - a[ 1 ] ) / 2
    chord = math.sin( half_lat ) ** 2 + math.cos( lat_a ) * math.cos( lat_b ) * math.sin( half_lon ) ** 2
    return 2 * EARTH_METERS * math.asin( min( 1.0 , math.sqrt( chord ) ) )


def bearing( a: Point , b: Point ) -> float:
    lat_a , lat_b , turn = math.radians( a[ 0 ] ) , math.radians( b[ 0 ] ) , math.radians( b[ 1 ] - a[ 1 ] )
    east = math.sin( turn ) * math.cos( lat_b )
    north = math.cos( lat_a ) * math.sin( lat_b ) - math.sin( lat_a ) * math.cos( lat_b ) * math.cos( turn )
    return math.degrees( math.atan2( east , north ) ) % 360.0


def _clock( coords: list[ Point ] , times: list[ float ] | None , seconds: float ) -> list[ float ]:
    """Seconds since leaving at each point. Without the route service's own
    times, the whole drive is one steady speed."""
    if times is not None and len( times ) == len( coords ) and times[ -1 ] > 0:
        return times
    along = [ 0.0 ]
    for before , after in zip( coords , coords[ 1: ] ):
        along.append( along[ -1 ] + meters( before , after ) )
    whole = along[ -1 ]
    return [ seconds * each / whole for each in along ] if whole > 0 else []


def _between( a: Point , b: Point , share: float ) -> Point:
    # The short way round, for a road across the 180th meridian.
    turn = ( b[ 1 ] - a[ 1 ] + 540.0 ) % 360.0 - 180.0
    return a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * share , ( a[ 1 ] + turn * share + 540.0 ) % 360.0 - 180.0


def cut( coords: list[ Point ] , times: list[ float ] | None , seconds: float ) -> list[ Piece ]:
    """The route in pieces of equal time. Empty when it goes nowhere."""
    if len( coords ) < 2:
        return []
    clock = _clock( coords , times , seconds )
    if not clock or clock[ -1 ] <= 0:
        return []
    whole = clock[ -1 ]
    count = max( 1 , min( PIECES_MOST , math.ceil( whole / PIECE_SECONDS ) ) )
    step = whole / count

    def at( moment: float ) -> tuple[ Point , int ]:
        index = min( bisect_right( clock , moment ) , len( clock ) - 1 )
        opens , closes = clock[ index - 1 ] , clock[ index ]
        share = ( moment - opens ) / ( closes - opens ) if closes > opens else 1.0
        return _between( coords[ index - 1 ] , coords[ index ] , max( 0.0 , min( 1.0 , share ) ) ) , index

    pieces: list[ Piece ] = []
    waiting: list[ Piece ] = []
    start , index = coords[ 0 ] , 1
    for number in range( count ):
        end , following = ( coords[ -1 ] , len( coords ) ) if number == count - 1 else at( step * ( number + 1 ) )
        inner = coords[ index:following ]
        if len( inner ) > PIECE_POINTS - 2:
            inner = [ inner[ ( spot * len( inner ) ) // ( PIECE_POINTS - 2 ) ] for spot in range( PIECE_POINTS - 2 ) ]
        middle = _between( start , end , 0.5 )
        piece = Piece( step * number , step , middle[ 0 ] , middle[ 1 ] , 0.0 , [ start , *inner , end ] )
        if meters( start , end ) >= STILL_METERS:
            piece.heading = bearing( start , end )
            # Standing still at the start faces the way it then drives off.
            for earlier in waiting:
                earlier.heading = piece.heading
            waiting = []
        elif pieces and not waiting:
            piece.heading = pieces[ -1 ].heading
        else:
            waiting.append( piece )
        pieces.append( piece )
        start , index = end , following
    return [] if waiting else pieces


class Sky:
    """Where the sun is during one drive. Its place among the stars changes by
    a degree a day, so it is worked out at both ends and the rest is the sky
    turning: thousands of positions for the price of two."""

    def __init__( self , leaving: datetime , seconds: float , lat: float , lon: float ) -> None:
        utc = leaving.astimezone( timezone.utc )
        start = Time.Make( utc.year , utc.month , utc.day , utc.hour , utc.minute , utc.second )
        observer = Observer( lat , lon , 0 )
        first = astronomy.Equator( Body.Sun , start , observer , True , True )
        last = astronomy.Equator( Body.Sun , start.AddDays( seconds / 86400.0 ) , observer , True , True )
        self.turned = astronomy.SiderealTime( start ) * 15.0
        self.across , self.up = first.ra * 15.0 , first.dec
        whole = max( seconds , 1.0 )
        self.across_rate = ( ( last.ra - first.ra ) * 15.0 + 540.0 ) % 360.0 - 180.0
        self.across_rate /= whole
        self.up_rate = ( last.dec - first.dec ) / whole

    def position( self , after: float , lat: float , lon: float ) -> tuple[ float , float ]:
        """The sun's height without refraction, and its direction."""
        hour = math.radians( self.turned + SKY_DEGREES_PER_SECOND * after + lon - self.across - self.across_rate * after )
        dec , here = math.radians( self.up + self.up_rate * after ) , math.radians( lat )
        height = math.asin( max( -1.0 , min( 1.0 , math.sin( here ) * math.sin( dec ) + math.cos( here ) * math.cos( dec ) * math.cos( hour ) ) ) )
        east = -math.cos( dec ) * math.sin( hour )
        north = math.sin( dec ) * math.cos( here ) - math.cos( dec ) * math.cos( hour ) * math.sin( here )
        return math.degrees( height ) , math.degrees( math.atan2( east , north ) ) % 360.0


def seen( pieces: list[ Piece ] , leaving: datetime ) -> list[ Seen ]:
    if not pieces:
        return []
    middle = pieces[ len( pieces ) // 2 ]
    sky = Sky( leaving , pieces[ -1 ].after + pieces[ -1 ].seconds , middle.lat , middle.lon )
    found = []
    for piece in pieces:
        height , direction = sky.position( piece.after + piece.seconds / 2 , piece.lat , piece.lon )
        ahead = math.cos( math.radians( height ) ) * math.cos( math.radians( direction - piece.heading ) )
        angle = math.degrees( math.acos( max( -1.0 , min( 1.0 , ahead ) ) ) )
        level = NONE
        if height > HORIZON_DEGREES:
            level = STRONG if angle <= STRONG_DEGREES else SOME if angle <= SOME_DEGREES else NONE
        found.append( Seen( height , direction , angle , level ) )
    return found


def totals( pieces: list[ Piece ] , suns: list[ Seen ] ) -> tuple[ int , int ]:
    """Seconds of strong glare, and of some."""
    strong = sum( piece.seconds for piece , sun in zip( pieces , suns ) if sun.level == STRONG )
    some = sum( piece.seconds for piece , sun in zip( pieces , suns ) if sun.level == SOME )
    return round( strong ) , round( some )


def stretches( pieces: list[ Piece ] , suns: list[ Seen ] ) -> list[ Stretch ]:
    found: list[ Stretch ] = []
    for piece , sun in zip( pieces , suns ):
        if sun.level == NONE:
            continue
        end = piece.after + piece.seconds
        if found and piece.after - found[ -1 ].end <= GAP_SECONDS:
            last = found[ -1 ]
            last.end = end
            last.level = max( last.level , sun.level )
            if sun.angle < last.angle:
                last.heading , last.height , last.direction , last.angle = piece.heading , sun.height , sun.direction , sun.angle
        else:
            found.append( Stretch( piece.after , end , sun.level , piece.heading , sun.height , sun.direction , sun.angle ) )
    return found


def leaving_at( day: date , minutes: int , zone: ZoneInfo ) -> datetime:
    """A clock time at a place, in UTC. One the clocks skip becomes the time
    an hour later; one they repeat is its first."""
    local = datetime( day.year , day.month , day.day , minutes // 60 , minutes % 60 , tzinfo=zone )
    return local.astimezone( timezone.utc )


def other_times( pieces: list[ Piece ] , leaving: datetime ) -> list[ tuple[ datetime , int , int ] ]:
    """The same drive left earlier and later: when, strong and some seconds."""
    moments = [ leaving + timedelta( minutes=LEAVE_STEP_MINUTES * step ) for step in range( -LEAVE_STEPS , LEAVE_STEPS + 1 ) ]
    return [ ( moment , *totals( pieces , seen( pieces , moment ) ) ) for moment in moments ]


def whole_year( pieces: list[ Piece ] , day: date , minutes: int , zone: ZoneInfo ) -> list[ tuple[ date , int , int ] ]:
    """The same drive at the same clock time on the same weekday, every week
    of the year: the day, strong and some seconds."""
    first = date( day.year , 1 , 1 )
    weekday = first + timedelta( days=( day - first ).days % 7 )
    days = [ weekday + timedelta( days=7 * week ) for week in range( 53 ) ]
    return [ ( each , *totals( pieces , seen( pieces , leaving_at( each , minutes , zone ) ) ) ) for each in days if each.year == day.year ]
