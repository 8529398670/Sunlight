"""The places a person saved: where they are, and each one's time zone. Every
sun screen works from one of them.

Deleting is soft, with the usual undo window; the purge job drops the rest.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime
from zoneinfo import ZoneInfo

from app.core import encryption
from app.core.db import BUCKET_PLACES , Record , Store
from app.models import RestoreGoneError , deleted_long_ago , from_iso , mark_deleted , to_iso , unmark_deleted , utc_now
from app.models import users
from app.models.user_data import register_user_data_records

NAME_MAX = 80
PLACES_MOST = 50
# Closer together than this, in degrees, two places are the same one.
SAME_PLACE = 0.005


class BadPlaceError( Exception ):
    """The message is safe to show."""


class PlaceClashError( Exception ):
    """The message is safe to show."""


@dataclass
class Place:
    id: str
    user_id: int
    name: str
    region: str
    country: str
    lat: float
    lon: float
    timezone: str
    # When it was last made the default. The newest one wins, so choosing a
    # default writes one record and there is never a second one to clear.
    default_at: str
    created_at: datetime
    deleted_at: datetime | None = None
    deleted_by: int | None = None

    def to_record( self ) -> Record:
        return {
            "id": self.id ,
            "user_id": self.user_id ,
            "name": self.name ,
            "region": self.region ,
            "country": self.country ,
            "lat": self.lat ,
            "lon": self.lon ,
            "timezone": self.timezone ,
            "default_at": self.default_at ,
            "created_at": to_iso( self.created_at ) ,
            "deleted_at": to_iso( self.deleted_at ) ,
            "deleted_by": self.deleted_by ,
        }

    @classmethod
    def from_record( cls , record: Record ) -> "Place":
        return cls(
            id=record[ "id" ] ,
            user_id=record[ "user_id" ] ,
            name=record[ "name" ] ,
            region=record[ "region" ] ,
            country=record[ "country" ] ,
            lat=record[ "lat" ] ,
            lon=record[ "lon" ] ,
            timezone=record[ "timezone" ] ,
            default_at=record.get( "default_at" , "" ) ,
            created_at=from_iso( record[ "created_at" ] ) ,
            deleted_at=from_iso( record.get( "deleted_at" ) ) ,
            deleted_by=record.get( "deleted_by" ) ,
        )


def known_timezone( name: str ) -> bool:
    try:
        ZoneInfo( name )
    except ( ValueError , OSError , KeyError ):
        return False
    return name != ""


def clean_name( name: str ) -> str:
    name = " ".join( name.split() )
    if not name or len( name ) > NAME_MAX:
        raise BadPlaceError( f"a place needs a name of 1-{NAME_MAX} characters" )
    return name


def _live( records: list[ Record ] , user_id: int ) -> list[ Place ]:
    return [ Place.from_record( record ) for record in records if record[ "user_id" ] == user_id and record.get( "deleted_at" ) is None ]


def list_places( store: Store , user_id: int ) -> list[ Place ]:
    """One account's places, by name."""
    places = _live( [ record for _ , record in store.all( BUCKET_PLACES ) ] , user_id )
    places.sort( key=lambda place: ( place.name.casefold() , place.created_at ) )
    return places


def default_of( places: list[ Place ] ) -> Place | None:
    """The one made the default last, or the first saved when none ever was."""
    if not places:
        return None
    chosen = max( places , key=lambda place: place.default_at )
    return chosen if chosen.default_at else min( places , key=lambda place: place.created_at )


def get_place( store: Store , user_id: int , place_id: str ) -> Place | None:
    """One of the account's own, not deleted. Anything else is None."""
    record = store.get( BUCKET_PLACES , place_id )
    if record is None or record[ "user_id" ] != user_id or record.get( "deleted_at" ) is not None:
        return None
    return Place.from_record( record )


def save_place( store: Store , user_id: int , name: str , region: str , country: str , lat: float , lon: float , timezone: str ) -> Place:
    if not ( math.isfinite( lat ) and math.isfinite( lon ) ):
        raise BadPlaceError( "that is not a place on Earth" )
    if not known_timezone( timezone ):
        raise BadPlaceError( "unknown time zone" )
    place = Place(
        id=encryption.url_token( 12 ) ,
        user_id=user_id ,
        name=clean_name( name ) ,
        region=" ".join( region.split() ) ,
        country=" ".join( country.split() ) ,
        lat=round( lat , 5 ) ,
        lon=round( lon , 5 ) ,
        timezone=timezone ,
        default_at="" ,
        created_at=utc_now() ,
    )
    with store.transaction() as transaction:
        mine = _live( [ record for _ , record in transaction.all( BUCKET_PLACES ) ] , user_id )
        if any( abs( each.lat - place.lat ) < SAME_PLACE and abs( each.lon - place.lon ) < SAME_PLACE for each in mine ):
            raise PlaceClashError( "you already saved that place" )
        if len( mine ) >= PLACES_MOST:
            raise PlaceClashError( f"you can save {PLACES_MOST} places; delete one first" )
        transaction.put( BUCKET_PLACES , place.id , place.to_record() )
    return place


def rename_place( store: Store , place_id: str , name: str ) -> Place | None:
    name = clean_name( name )

    def mutate( record: Record ) -> None:
        record[ "name" ] = name

    record = store.update_value( BUCKET_PLACES , place_id , mutate )
    return None if record is None else Place.from_record( record )


def make_default( store: Store , place_id: str ) -> Place | None:
    def mutate( record: Record ) -> None:
        record[ "default_at" ] = to_iso( utc_now() )

    record = store.update_value( BUCKET_PLACES , place_id , mutate )
    return None if record is None else Place.from_record( record )


def delete_place( store: Store , place_id: str , actor_id: int ) -> None:
    store.update_value( BUCKET_PLACES , place_id , lambda record: mark_deleted( record , actor_id ) )


def restore_place( store: Store , place_id: str , actor_id: int ) -> Place:
    """Undo delete_place, for its own owner. Raises a RestoreError when it may
    not happen."""
    with store.transaction() as transaction:
        record = transaction.get( BUCKET_PLACES , place_id )
        if record is None or record[ "user_id" ] != actor_id:
            raise RestoreGoneError()
        unmark_deleted( record , actor_id , False , users.owner_id_tx( transaction ) )
        transaction.put( BUCKET_PLACES , place_id , record )
    return Place.from_record( record )


def purge_deleted_places( store: Store ) -> int:
    return store.delete_where( BUCKET_PLACES , lambda _key , record: deleted_long_ago( record ) )


register_user_data_records( "places" , BUCKET_PLACES , name_max=NAME_MAX )
