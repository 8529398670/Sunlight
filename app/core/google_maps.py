"""Drives read from Google Maps links: directions, whose places are in the
link itself, and My Maps, which Google also answers as KML.

Only a short link and a My Map are fetched, each from a fixed Google host. A
link is taken apart and asked for again from its id, never fetched as given.
"""
from __future__ import annotations

import re
import xml.etree.ElementTree as ElementTree
from collections.abc import Callable
from dataclasses import dataclass , field , replace
from urllib.parse import parse_qs , unquote_plus , urlsplit

from app.core import outbound
from app.core.glare import meters

SHORT_HOSTS = ( "maps.app.goo.gl" , "goo.gl" )
MAP_HOST = "www.google.com"
GOOGLE_HOST = re.compile( r"(?:(?:www|maps|drive)\.)?google\.(?:com|[a-z]{2}|com?\.[a-z]{2})" )
MAP_ID = re.compile( r"[A-Za-z0-9_-]{10,100}" )
SPOT = re.compile( r"\s*([-+]?\d{1,2}(?:\.\d+)?)\s*,\s*([-+]?\d{1,3}(?:\.\d+)?)\s*" )
NAME_MOST = 200
DRIVES_MOST = 20
# A longer line is thinned to this many points.
LINE_POINTS_MOST = 5000
# A line that ends farther than this from the ends of the drive is not its road.
LINE_END_METERS = 1000.0

KML = "{http://www.opengis.net/kml/2.2}"


class LinkError( Exception ):
    """The link holds no drive that can be used. The message is for the user."""


@dataclass( frozen=True )
class Place:
    """lat and lon are None for a place the link only names. through is a point
    the route was dragged through, where nobody stops."""

    name: str
    lat: float | None = None
    lon: float | None = None
    through: bool = False


@dataclass( frozen=True )
class Drive:
    """line is the road as the map draws it, (lat, lon) in the order driven.
    Empty when the link does not have it. directions is a link to directions,
    whose roads Google can be asked for: choice is which of its routes was
    picked, counting from 0, and no_highways that it was told to avoid them."""

    name: str
    places: list[ Place ]
    line: list[ tuple[ float , float ] ] = field( default_factory=list )
    directions: bool = False
    choice: int = 0
    no_highways: bool = False


def drives( link: str ) -> list[ Drive ]:
    """Every drive the link holds, each with at least two places."""
    link = link.strip()
    if "://" not in link:
        link = "https://" + link
    host , path , query = _parts( link )
    if host in SHORT_HOSTS:
        if not re.fullmatch( r"/(?:maps/)?[A-Za-z0-9_-]{4,64}" , path ):
            raise LinkError( "that short link is not a Google Maps link" )
        found = outbound.redirect( host , path )
        if not found:
            raise LinkError( "that short link leads nowhere; copy it again from Google Maps" )
        host , path , query = _parts( found )
    if not GOOGLE_HOST.fullmatch( host ):
        raise LinkError( "that is not a Google Maps link" )
    if map_id := _map_id( host , path , query ):
        return _my_map( map_id )
    return [ _directions( path , query ) ]


def _parts( link: str ) -> tuple[ str , str , dict[ str , list[ str ] ] ]:
    try:
        parts = urlsplit( link )
        return ( parts.hostname or "" ).lower() , parts.path , parse_qs( parts.query )
    except ValueError:
        raise LinkError( "that is not a Google Maps link" ) from None


def _map_id( host: str , path: str , query: dict[ str , list[ str ] ] ) -> str:
    """A My Map is a file in Drive too, under the same id."""
    found = ""
    if re.match( r"/maps/d/" , path ):
        found = query.get( "mid" , [ "" ] )[ 0 ]
        if not found:
            raise LinkError( "that My Maps link does not say which map it is" )
    elif host.startswith( "drive." ):
        inside = re.match( r"/file/d/([^/]+)" , path )
        found = inside.group( 1 ) if inside else query.get( "id" , [ "" ] )[ 0 ]
    if found and not MAP_ID.fullmatch( found ):
        raise LinkError( "that My Maps link does not say which map it is" )
    return found


# --- directions -------------------------------------------------------------


def _directions( path: str , query: dict[ str , list[ str ] ] ) -> Drive:
    after = re.match( r"/maps/dir/(.*)" , path )
    choice , no_highways = 0 , False
    if after and after.group( 1 ).strip( "/" ):
        places = _from_path( after.group( 1 ) )
        choice , no_highways = _options( unquote_plus( after.group( 1 ).partition( "/data=" )[ 2 ] ) )
    else:
        # The two kinds of link that carry the places in the query.
        start = query.get( "origin" ) or query.get( "saddr" ) or [ "" ]
        stops = query.get( "waypoints" , [ "" ] )[ 0 ].split( "|" )
        ends = ( query.get( "destination" ) or query.get( "daddr" ) or [ "" ] )[ 0 ].split( " to:" )
        if not start[ 0 ] and not ends[ 0 ]:
            raise LinkError( "that link has no directions in it; open the route in Google Maps and share that" )
        places = [ _place( start[ 0 ] ) , *( _place( each ) for each in stops if each.strip() ) , *( _place( each ) for each in ends ) ]
    if len( places ) < 2:
        raise LinkError( "that link has only one place in it" )
    if any( not each.name for each in places ):
        raise LinkError( "that route starts or ends at \"your location\", which the link does not give; put an address there in Google Maps and share it again" )
    return Drive( name="" , places=places , directions=True , choice=choice , no_highways=no_highways )


def _place( words: str ) -> Place:
    words = " ".join( words.split() )[ :NAME_MOST ]
    spot = SPOT.fullmatch( words )
    if spot and _on_earth( float( spot[ 1 ] ) , float( spot[ 2 ] ) ):
        return _nameless( float( spot[ 1 ] ) , float( spot[ 2 ] ) )
    return Place( name=words )


def _nameless( lat: float , lon: float ) -> Place:
    # No comma: a place is shown by what its name has before the first one.
    return Place( name=f"{lat:.5f} {lon:.5f}" , lat=lat , lon=lon )


def _on_earth( lat: float , lon: float ) -> bool:
    return -90 <= lat <= 90 and -180 <= lon <= 180


def _from_path( rest: str ) -> list[ Place ]:
    """A/B/C/@view/data=…: the names, and in data where each of them is."""
    named: list[ Place ] = []
    data = ""
    for part in rest.split( "/" ):
        if part.startswith( "data=" ):
            data = part[ 5: ]
        elif part.startswith( ( "@" , "am=" ) ) or data:
            continue
        else:
            named.append( _place( unquote_plus( part ) ) )
    while named and not named[ -1 ].name:
        named.pop()
    points = _waypoints( unquote_plus( data ) )
    if len( points ) != len( named ):
        return named
    places: list[ Place ] = []
    for place , ( spot , through ) in zip( named , points ):
        if place.lat is None and place.name and spot:
            place = Place( name=place.name , lat=spot[ 0 ] , lon=spot[ 1 ] )
        # Points the route was dragged through come after the place before them.
        places += [ place , *( replace( _nameless( *each ) , through=True ) for each in through ) ]
    return places


Node = tuple[ str , str , "str | list[ Node ]" ]
Spot = tuple[ float , float ]


def _tree( data: str ) -> list[ Node ]:
    """Google's nested notation: !<field><kind><value>, where the value of
    kind m is how many of the entries after it are inside it."""
    entries = re.findall( r"!(\d+)([a-z])([^!]*)" , data )

    def take( at: int , end: int , depth: int ) -> list[ Node ]:
        nodes: list[ Node ] = []
        while at < end:
            field , kind , value = entries[ at ]
            at += 1
            if kind == "m" and value.isdecimal() and depth < 20:
                inside = min( end , at + int( value ) )
                nodes.append( ( field , kind , take( at , inside , depth + 1 ) ) )
                at = inside
            else:
                nodes.append( ( field , kind , value ) )
        return nodes

    return take( 0 , len( entries ) , 0 )


def _inside( nodes: object , field: str ) -> list[ list[ Node ] ]:
    return [ value for name , kind , value in nodes if name == field and kind == "m" ] if isinstance( nodes , list ) else []


def _options( data: str ) -> tuple[ int , bool ]:
    """Which of Google's routes was picked, and whether it avoids highways."""
    for outer in _inside( _tree( data ) , "4" ):
        for route in _inside( outer , "4" ):
            picked = next( ( value for name , kind , value in route if name == "5" and kind == "i" ) , "" )
            avoid = any( ( "1" , "b" , "1" ) in options for options in _inside( route , "2" ) )
            return ( int( picked ) if isinstance( picked , str ) and re.fullmatch( r"[0-9]" , picked ) else 0 ) , avoid
    return 0 , False


def _waypoints( data: str ) -> list[ tuple[ Spot | None , list[ Spot ] ] ]:
    """Where each place of the directions is, if data says, and the points the
    route was dragged through after it."""
    def spot( nodes: list[ Node ] ) -> Spot | None:
        values = { name: value for name , kind , value in nodes if kind == "d" }
        try:
            lon , lat = float( values[ "1" ] ) , float( values[ "2" ] )
        except ( KeyError , ValueError , TypeError ):
            return None
        return ( lat , lon ) if _on_earth( lat , lon ) else None

    for outer in _inside( _tree( data ) , "4" ):
        for route in _inside( outer , "4" ):
            found = []
            for waypoint in _inside( route , "1" ):
                at = next( ( spot( each ) for each in _inside( waypoint , "2" ) ) , None )
                through = [ spot( each ) for via in _inside( waypoint , "3" ) for each in _inside( via , "1" ) ]
                found.append( ( at , [ each for each in through if each ] ) )
            if found:
                return found
    return []


# --- My Maps ----------------------------------------------------------------


def _my_map( map_id: str ) -> list[ Drive ]:
    try:
        body , _ = outbound.fetch( MAP_HOST , f"/maps/d/kml?mid={map_id}&forcekml=1" )
    except outbound.StatusError as error:
        if error.status in ( 401 , 403 , 404 ) or error.elsewhere:
            raise LinkError( "Google did not share that map; in My Maps, set Share to \"Anyone with this link can view\"" ) from None
        raise
    # A map has no use for either, and an entity can grow without end.
    if "<!DOCTYPE" in body or "<!ENTITY" in body:
        raise LinkError( "that map could not be read" )
    try:
        document = ElementTree.fromstring( body )
    except ElementTree.ParseError:
        raise LinkError( "Google did not share that map; in My Maps, set Share to \"Anyone with this link can view\"" ) from None
    title = _text( document.find( f"{KML}Document" ) , "name" )
    routes: list[ Drive ] = []
    layers: list[ Drive ] = []
    for folder in document.iter( f"{KML}Folder" ):
        marks = folder.findall( f"{KML}Placemark" )
        places = [ place for mark in marks if ( place := _mark( mark ) ) ]
        if len( places ) < 2:
            continue
        # A layer of directions is a line with its places after it, in order.
        lines = [ line for mark in marks if ( line := mark.findtext( f"{KML}LineString/{KML}coordinates" ) ) is not None ]
        drawn = _line( lines[ 0 ] , places ) if len( lines ) == 1 else []
        ( routes if lines else layers ).append( Drive( name=_text( folder , "name" ) or title , places=places , line=drawn ) )
    # Without directions, the places of a layer in the order it lists them.
    found = ( routes or layers )[ :DRIVES_MOST ]
    if not found:
        raise LinkError( "that map has no directions and no list of places in it" )
    return found


def _text( node: ElementTree.Element | None , tag: str ) -> str:
    return " ".join( ( node.findtext( f"{KML}{tag}" ) or "" ).split() )[ :NAME_MOST ] if node is not None else ""


def _line( words: str , places: list[ Place ] ) -> list[ Spot ]:
    """The points of a line, or none unless it goes from the first place to
    the last."""
    line: list[ Spot ] = []
    for each in words.split():
        spot = _coordinates( each )
        if spot is None:
            return []
        if not line or line[ -1 ] != spot:
            line.append( spot )
    if len( line ) < 2:
        return []
    for point , place in ( ( line[ 0 ] , places[ 0 ] ) , ( line[ -1 ] , places[ -1 ] ) ):
        if place.lat is None or place.lon is None or meters( point , ( place.lat , place.lon ) ) > LINE_END_METERS:
            return []
    return thinned( line )


def thinned( line: list[ Spot ] ) -> list[ Spot ]:
    if len( line ) <= LINE_POINTS_MOST:
        return line
    return [ line[ index * ( len( line ) - 1 ) // ( LINE_POINTS_MOST - 1 ) ] for index in range( LINE_POINTS_MOST ) ]


def _coordinates( words: str ) -> Spot | None:
    """KML has the longitude first, and may have a height after the latitude."""
    parts = words.strip().split( "," )
    try:
        lon , lat = float( parts[ 0 ] ) , float( parts[ 1 ] )
    except ( IndexError , ValueError ):
        return None
    return ( lat , lon ) if _on_earth( lat , lon ) else None


def _mark( mark: ElementTree.Element ) -> Place | None:
    spot = _coordinates( mark.findtext( f"{KML}Point/{KML}coordinates" ) or "" )
    if spot is None:
        return None
    lat , lon = spot
    name = _text( mark , "name" )
    return Place( name=name , lat=lat , lon=lon ) if name else _nameless( lat , lon )


def placed( drive: Drive , find: Callable[ [ str , Spot | None ] , Spot | None ] ) -> Drive:
    """The drive with every place found that the link only named. find gets a
    name and somewhere it is likely to be near."""
    known = next( ( ( each.lat , each.lon ) for each in drive.places if each.lat is not None and each.lon is not None ) , None )
    places = []
    for place in drive.places:
        if place.lat is None:
            spot = find( place.name , known )
            if not spot:
                raise LinkError( f"\"{place.name}\" was not found; type its address instead" )
            place = Place( name=place.name , lat=spot[ 0 ] , lon=spot[ 1 ] )
            known = known or spot
        places.append( place )
    return replace( drive , places=places )
