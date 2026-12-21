"""Sun glare along a drive: when the sun is low and close to straight ahead.

A route is cut into pieces of about 20 seconds, short enough that a turn in
town is not averaged into the street after it. Each has a time, a place and a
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

PIECE_SECONDS = 20.0
# A drive longer than two hours gets longer pieces, not more.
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

# A whole day is worked out at every this many minutes of the clock.
DAY_STEP_MINUTES = 5
# Less glare than this is a glimpse at a turn, not a time to avoid.
WINDOW_SECONDS = 30.0
# Two spells of leaving times closer than this are one.
WINDOW_GAP_MINUTES = 15

# Neighbors whose headings differ by no more than this are one leg.
LEG_TURN_DEGREES = 30.0
# A shorter leg joins the neighbor closest to its way, as does one shorter
# than a LEGS_MOST-th of the drive.
LEG_SECONDS = 60.0
LEGS_MOST = 20
# A second road is named when it is this much of a leg.
ROAD_SHARE = 0.25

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
    is closest to straight ahead. strong is how many seconds of it are, level
    the worst there is."""

    start: float
    end: float
    level: int
    heading: float
    height: float
    direction: float
    angle: float
    strong: float = 0.0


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
        if sun.level == STRONG:
            found[ -1 ].strong += piece.seconds
    return found


@dataclass
class Leg:
    """Neighboring pieces driven one way: those from first, count of them.
    east and north are the seconds driven toward each."""

    first: int
    count: int
    seconds: float
    east: float
    north: float
    heading: float = 0.0

    def __post_init__( self ) -> None:
        self.heading = math.degrees( math.atan2( self.east , self.north ) ) % 360.0

    def joined( self , after: "Leg" ) -> "Leg":
        return Leg( self.first , self.count + after.count , self.seconds + after.seconds , self.east + after.east , self.north + after.north )


def _apart( a: Leg , b: Leg ) -> float:
    return abs( ( a.heading - b.heading + 180.0 ) % 360.0 - 180.0 )


def legs( pieces: list[ Piece ] ) -> list[ Leg ]:
    """The drive as the ways it goes: the most alike neighbors are joined
    until each differs from the next, then the short ones are taken in."""
    found = [
        Leg( index , 1 , each.seconds , each.seconds * math.sin( math.radians( each.heading ) ) , each.seconds * math.cos( math.radians( each.heading ) ) )
        for index , each in enumerate( pieces )
    ]
    least = max( LEG_SECONDS , sum( each.seconds for each in pieces ) / LEGS_MOST )

    def bend( index: int ) -> float:
        # A short piece bends a long leg less than another long one would.
        a , b = found[ index ] , found[ index + 1 ]
        return apart[ index ] ** 2 * a.seconds * b.seconds / ( a.seconds + b.seconds )

    while len( found ) > 1:
        apart = [ _apart( before , after ) for before , after in zip( found , found[ 1: ] ) ]
        alike = [ index for index , degrees in enumerate( apart ) if degrees <= LEG_TURN_DEGREES ]
        if alike:
            at = min( alike , key=bend )
        else:
            short = min( range( len( found ) ) , key=lambda index: found[ index ].seconds )
            # The hair allows for 60 seconds added up from thirds.
            if found[ short ].seconds >= least - 0.01:
                break
            at = min( ( index for index in ( short - 1 , short ) if 0 <= index < len( apart ) ) , key=apart.__getitem__ )
        found[ at:at + 2 ] = [ found[ at ].joined( found[ at + 1 ] ) ]
    return found


def leg_sun( suns: list[ Seen ] ) -> Seen:
    """The sun where it is closest to straight ahead on a leg, with it up if
    it is up on any of it."""
    return min( suns , key=lambda sun: ( sun.height <= HORIZON_DEGREES , sun.angle ) )


def roads_between( coords: list[ Point ] , times: list[ float ] | None , seconds: float , roads: list[ str ] | None , begins: float , ends: float ) -> list[ str ]:
    """The one or two roads most of that time is spent on, in the order
    driven. Empty when the route service named none."""
    clock = _clock( coords , times , seconds )
    if not roads or len( roads ) != len( clock ) - 1:
        return []
    spent: dict[ str , float ] = {}
    for index , road in enumerate( roads ):
        inside = min( ends , clock[ index + 1 ] ) - max( begins , clock[ index ] )
        if road and inside > 0:
            spent[ road ] = spent.get( road , 0.0 ) + inside
    most = sorted( spent , key=lambda road: -spent[ road ] )[ :2 ]
    return [ road for road in spent if road == most[ 0 ] or ( road in most and spent[ road ] >= ROAD_SHARE * ( ends - begins ) ) ]


def leaving_at( day: date , minutes: int , zone: ZoneInfo ) -> datetime:
    """A clock time at a place, in UTC. One the clocks skip becomes the time
    an hour later; one they repeat is its first."""
    local = datetime( day.year , day.month , day.day , minutes // 60 , minutes % 60 , tzinfo=zone )
    return local.astimezone( timezone.utc )


def other_times( pieces: list[ Piece ] , leaving: datetime ) -> list[ tuple[ datetime , int , int ] ]:
    """The same drive left earlier and later: when, strong and some seconds."""
    moments = [ leaving + timedelta( minutes=LEAVE_STEP_MINUTES * step ) for step in range( -LEAVE_STEPS , LEAVE_STEPS + 1 ) ]
    return [ ( moment , *totals( pieces , seen( pieces , moment ) ) ) for moment in moments ]


def whole_day( pieces: list[ Piece ] , day: date , zone: ZoneInfo ) -> list[ str ]:
    """The same drive left at every DAY_STEP_MINUTES of a day: for each, one
    digit a piece, its level. The same sums as seen(), as vectors and with one
    Sky for the day, because this is hundreds of drives."""
    clock = range( 0 , 24 * 60 , DAY_STEP_MINUTES )
    if not pieces:
        return [ "" for _ in clock ]
    begins = leaving_at( day , 0 , zone )
    middle = pieces[ len( pieces ) // 2 ]
    sky = Sky( begins , 86400.0 + pieces[ -1 ].after + pieces[ -1 ].seconds , middle.lat , middle.lon )
    horizon = math.sin( math.radians( HORIZON_DEGREES ) )
    strong , some = math.cos( math.radians( STRONG_DEGREES ) ) , math.cos( math.radians( SOME_DEGREES ) )
    sin , cos , radians = math.sin , math.cos , math.radians
    ready = [
        ( each.after + each.seconds / 2 , each.lon , sin( radians( each.lat ) ) , cos( radians( each.lat ) ) , sin( radians( each.heading ) ) , cos( radians( each.heading ) ) )
        for each in pieces
    ]
    rows = []
    for minutes in clock:
        later = ( leaving_at( day , minutes , zone ) - begins ).total_seconds()
        up = radians( sky.up + sky.up_rate * later )
        sin_up , cos_up = sin( up ) , cos( up )
        levels = []
        for after , lon , sin_lat , cos_lat , sin_way , cos_way in ready:
            moment = later + after
            hour = radians( sky.turned + SKY_DEGREES_PER_SECOND * moment + lon - sky.across - sky.across_rate * moment )
            west = cos_up * cos( hour )
            if sin_lat * sin_up + cos_lat * west <= horizon:
                levels.append( "0" )
                continue
            ahead = ( sin_up * cos_lat - west * sin_lat ) * cos_way - cos_up * sin( hour ) * sin_way
            levels.append( "2" if ahead >= strong else "1" if ahead >= some else "0" )
        rows.append( "".join( levels ) )
    return rows


@dataclass
class Window:
    """Leaving times with glare, in minutes of the clock, both ends included.
    The strong ones among them are strong_first to strong_last, or None. The
    seconds are those of the worst time."""

    first: int
    last: int
    strong_first: int | None
    strong_last: int | None
    worst: int
    strong: float
    some: float


def windows( pieces: list[ Piece ] , rows: list[ str ] ) -> list[ Window ]:
    """What whole_day says, as the spells of leaving times to avoid."""
    found: list[ Window ] = []
    if not pieces:
        return found
    each = pieces[ 0 ].seconds
    for index , levels in enumerate( rows ):
        minutes = index * DAY_STEP_MINUTES
        strong , some = levels.count( "2" ) * each , levels.count( "1" ) * each
        # A drive shorter than that glimpse counts when half of it has glare.
        if strong + some < min( WINDOW_SECONDS , each * len( pieces ) / 2 ):
            continue
        if not found or minutes - found[ -1 ].last > WINDOW_GAP_MINUTES:
            found.append( Window( minutes , minutes , None , None , minutes , strong , some ) )
        window = found[ -1 ]
        window.last = minutes
        if strong > 0:
            window.strong_first = minutes if window.strong_first is None else window.strong_first
            window.strong_last = minutes
        if strong * 2 + some > window.strong * 2 + window.some:
            window.worst , window.strong , window.some = minutes , strong , some
    return found


def whole_year( pieces: list[ Piece ] , day: date , minutes: int , zone: ZoneInfo ) -> list[ tuple[ date , int , int ] ]:
    """The same drive at the same clock time on the same weekday, every week
    of the year: the day, strong and some seconds."""
    first = date( day.year , 1 , 1 )
    weekday = first + timedelta( days=( day - first ).days % 7 )
    days = [ weekday + timedelta( days=7 * week ) for week in range( 53 ) ]
    return [ ( each , *totals( pieces , seen( pieces , leaving_at( each , minutes , zone ) ) ) ) for each in days if each.year == day.year ]
