"""Saved places, and searching for one. Everyone has their own; someone else's
answers 404."""
from __future__ import annotations

from typing import Annotated

from msgspec import Meta
from starlette.requests import Request

from app.apidocs import PATH , QUERY , Reply , route
from app.apidocs import Request as RequestType
from app.core import geocode , outbound
from app.core.security import actor_from
from app.models import RestoreError , to_iso
from app.models import places as models
from app.routes.admin import OkReply
from app.routes.helpers import DateTime , Page , Paged , Refused , cut_page , get_store , restore_refusal

NO_SUCH_PLACE = "no such place"


class Place( Reply ):
    id: str
    name: str
    region: str
    country: str
    lat: float
    lon: float
    timezone: Annotated[ str , Meta( description="IANA name, such as America/New_York." ) ]
    is_default: Annotated[ bool , Meta( description="The place the app opens on." ) ]
    created_at: DateTime


def _row( place: models.Place , default: models.Place | None ) -> Place:
    return Place(
        id=place.id ,
        name=place.name ,
        region=place.region ,
        country=place.country ,
        lat=place.lat ,
        lon=place.lon ,
        timezone=place.timezone ,
        is_default=default is not None and default.id == place.id ,
        created_at=to_iso( place.created_at ) ,
    )


def _reply( request: Request , place: models.Place ) -> Place:
    mine = models.list_places( get_store( request ) , place.user_id )
    return _row( place , models.default_of( mine ) )


class ListPlaces( Page ):
    pass


class PlacesReply( Paged ):
    places: list[ Place ]


@route(
    "GET /api/places" , summary="List your places" ,
    tag="Places" ,
    description="The places you saved, by name, a page at a time." ,
    mcp="places_list" , read_only=True ,
)
def list_places( request: Request , body: ListPlaces ) -> PlacesReply:
    places = models.list_places( get_store( request ) , actor_from( request ).user.id )
    default = models.default_of( places )
    page = cut_page( [ _row( place , default ) for place in places ] , body )
    return PlacesReply( places=page.pop( "rows" ) , **page )


class SearchPlaces( RequestType ):
    q: Annotated[ str , QUERY , Meta( max_length=120 , description="A city, a postal code, or a city and region: Portland, Oregon. At least 2 characters." ) ] = ""


class FoundPlace( Reply ):
    name: str
    region: str
    country: str
    lat: float
    lon: float
    timezone: str


class SearchPlacesReply( Reply ):
    places: list[ FoundPlace ]


@route(
    "GET /api/places/search" , summary="Search for a place" ,
    tag="Places" , errors=( 409 , ) ,
    description="Up to 8 cities matching a name or postal code, with their coordinates and time zones. "
    "What you search for is sent to Open-Meteo's place search." ,
    mcp_note="Save one with places_save to get its sun times." ,
    mcp="places_search" , read_only=True ,
)
def search_places( request: Request , body: SearchPlaces ) -> SearchPlacesReply:
    if len( body.q.strip() ) < 2:
        raise Refused( 400 , "type at least 2 characters" )
    try:
        found = geocode.search( body.q.strip() )
    except outbound.FetchError as error:
        print( f"[places] {error}" , flush=True )
        raise Refused( 409 , "the place search did not answer; try again in a moment" ) from None
    return SearchPlacesReply( places=[ FoundPlace( name=each.name , region=each.region , country=each.country , lat=each.lat , lon=each.lon , timezone=each.timezone ) for each in found ] )


class SavePlace( RequestType ):
    name: Annotated[ str , Meta( min_length=1 , max_length=models.NAME_MAX ) ]
    lat: Annotated[ float , Meta( ge=-90 , le=90 ) ]
    lon: Annotated[ float , Meta( ge=-180 , le=180 ) ]
    timezone: Annotated[ str , Meta( max_length=64 , description="IANA name, such as America/New_York." ) ]
    region: Annotated[ str , Meta( max_length=80 , description="State or province." ) ] = ""
    country: Annotated[ str , Meta( max_length=80 ) ] = ""


@route(
    "POST /api/places" , summary="Save a place" ,
    tag="Places" , status=201 , errors=( 409 , ) ,
    description="Adds a place to your list, up to 50. Saving one you already have is a 409." ,
    reply_description="Created" ,
    mcp="places_save" ,
)
def save_place( request: Request , body: SavePlace ) -> Place:
    try:
        place = models.save_place( get_store( request ) , actor_from( request ).user.id , body.name , body.region , body.country , body.lat , body.lon , body.timezone )
    except models.BadPlaceError as refusal:
        raise Refused( 400 , str( refusal ) ) from None
    except models.PlaceClashError as refusal:
        raise Refused( 409 , str( refusal ) ) from None
    return _reply( request , place )


class PlaceIDPath( RequestType ):
    place_id: Annotated[ str , PATH , Meta( description="The place's id, from GET /api/places (places_list over MCP)." ) ]


def _mine( request: Request , place_id: str ) -> models.Place:
    place = models.get_place( get_store( request ) , actor_from( request ).user.id , place_id )
    if place is None:
        raise Refused( 404 , NO_SUCH_PLACE )
    return place


class RenamePlace( PlaceIDPath ):
    name: Annotated[ str , Meta( min_length=1 , max_length=models.NAME_MAX ) ]


@route(
    "POST /api/places/{place_id}/rename" , summary="Rename a place" ,
    tag="Places" , errors=( 404 , ) ,
    description="Changes what you call it. Where it is stays the same." ,
    mcp="places_rename" ,
)
def rename_place( request: Request , body: RenamePlace ) -> Place:
    _mine( request , body.place_id )
    try:
        place = models.rename_place( get_store( request ) , body.place_id , body.name )
    except models.BadPlaceError as refusal:
        raise Refused( 400 , str( refusal ) ) from None
    if place is None:
        raise Refused( 404 , NO_SUCH_PLACE )
    return _reply( request , place )


@route(
    "POST /api/places/{place_id}/default" , summary="Make a place the default" ,
    tag="Places" , errors=( 404 , ) ,
    description="The app opens on this place from now on." ,
    mcp="places_set_default" ,
)
def set_default_place( request: Request , body: PlaceIDPath ) -> Place:
    _mine( request , body.place_id )
    place = models.make_default( get_store( request ) , body.place_id )
    if place is None:
        raise Refused( 404 , NO_SUCH_PLACE )
    return _reply( request , place )


@route(
    "POST /api/places/{place_id}/delete" , summary="Delete a place" ,
    bulk=True ,
    tag="Places" , errors=( 404 , ) ,
    description="Takes a place off your list. It can be restored for ten minutes; after that it is gone." ,
    mcp_note="places_restore brings it back." ,
    mcp="places_delete" , destructive=True ,
)
def delete_place( request: Request , body: PlaceIDPath ) -> OkReply:
    place = _mine( request , body.place_id )
    models.delete_place( get_store( request ) , place.id , place.user_id )
    return OkReply( ok=True )


@route(
    "POST /api/places/{place_id}/restore" , summary="Restore a deleted place" ,
    bulk=True ,
    tag="Places" , errors=( 403 , 404 , 409 ) ,
    description="Puts back a place you deleted in the last ten minutes." ,
    mcp="places_restore" ,
)
def restore_place( request: Request , body: PlaceIDPath ) -> Place:
    try:
        place = models.restore_place( get_store( request ) , body.place_id , actor_from( request ).user.id )
    except RestoreError as refused:
        raise restore_refusal( refused ) from None
    return _reply( request , place )
