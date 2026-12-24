"""Google's map for the Glare screen, from the Map Tiles API
(https://developers.google.com/maps/documentation/tile). The server fetches
the pictures, so the key never reaches a browser.

Tiles are asked for within a session, which Google keeps for about two weeks.
Sessions are held in memory, and so is a refusal, for REFUSED_SECONDS: a key
without the Map Tiles API falls back to the other maps without asking Google
each time, and is noticed soon after the API is switched on for it. The
pictures are kept only by the browser, as long as Google's own header says.
"""
from __future__ import annotations

import json
import threading
import time
from dataclasses import dataclass
from urllib.parse import quote , urlencode

from app.core import outbound
from app.roads.providers.base import ProviderError , request_json

HOST = "tile.googleapis.com"
STREETS = "streets"
SATELLITE = "satellite"
KINDS = {
    STREETS: { "mapType": "roadmap" } ,
    # With the names and roads drawn over the pictures.
    SATELLITE: { "mapType": "satellite" , "layerTypes": [ "layerRoadmap" ] } ,
}
ZOOM_MOST = 22
REFUSED_SECONDS = 300.0
# A session is replaced this long before it ends.
SPARE_SECONDS = 3600.0


@dataclass
class _Session:
    # Empty when Google refused, until ends.
    token: str
    ends: float


@dataclass
class Tile:
    body: bytes
    media_type: str
    cache_control: str


_sessions: dict[ tuple[ str , str ] , _Session ] = {}
_lock = threading.Lock()


def session( key: str , kind: str ) -> str:
    """The session for a kind of map, "" when this key gets none."""
    if not key:
        return ""
    # One at a time: a map asks for many tiles at once.
    with _lock:
        held = _sessions.get( ( key , kind ) )
        if held and time.time() < held.ends:
            return held.token
        query = { **KINDS[ kind ] , "language": "en-US" , "region": "US" , "scale": "scaleFactor2x" , "highDpi": True }
        try:
            answer = request_json( f"https://{HOST}/v1/createSession" , body=query , headers={ "X-Goog-Api-Key": key } , timeout=outbound.TIMEOUT_SECONDS )
            made = _Session( str( answer[ "session" ] ) , float( answer[ "expiry" ] ) - SPARE_SECONDS )
        except ( ProviderError , KeyError , TypeError , ValueError ) as error:
            print( f"[glare] Google gave no {kind} map: {str( error )[ :200 ]}" , flush=True )
            made = _Session( "" , time.time() + REFUSED_SECONDS )
        _sessions[ ( key , kind ) ] = made
        return made.token


def tile( key: str , kind: str , zoom: int , x: int , y: int ) -> Tile:
    """One picture. Raises outbound.FetchError, a StatusError when Google
    answered with something else."""
    token = session( key , kind )
    if not token:
        raise outbound.FetchError( "Google's map is not available" )
    try:
        body , headers = outbound.fetch_bytes( HOST , f"/v1/2dtiles/{zoom}/{x}/{y}?{_query( key , token )}" )
    except outbound.StatusError as error:
        if error.status in ( 400 , 401 , 403 ):
            # The session may have ended early: the next tile makes another.
            _forget( key , kind , token )
        raise
    media_type = headers.get( "content-type" , "" )
    if media_type not in ( "image/png" , "image/jpeg" , "image/webp" ):
        raise outbound.FetchError( f"{HOST} sent something other than a picture" )
    return Tile( body , media_type , headers.get( "cache-control" , "" ) )


def credit( key: str , kind: str , zoom: int , north: float , south: float , east: float , west: float ) -> str:
    """Whose data the map shows there, which Google wants said on it."""
    token = session( key , kind )
    if not token:
        return ""
    bounds = urlencode( { "zoom": zoom , "north": north , "south": south , "east": east , "west": west } )
    body , _ = outbound.fetch( HOST , f"/tile/v1/viewport?{_query( key , token )}&{bounds}" )
    try:
        return str( json.loads( body ).get( "copyright" ) or "" )[ :300 ]
    except ( ValueError , AttributeError ):
        return ""


def _query( key: str , token: str ) -> str:
    return f"session={quote( token , safe='' )}&key={quote( key , safe='' )}"


def _forget( key: str , kind: str , token: str ) -> None:
    with _lock:
        held = _sessions.get( ( key , kind ) )
        if held and held.token == token:
            del _sessions[ ( key , kind ) ]
