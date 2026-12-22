"""The drives a person saved for the Glare screen: where from and to, the
stops on the way, the usual time to leave, and which route service plans it. The route itself is
not kept: it is asked for again when the drive is opened. Only a line drawn
elsewhere, for the drive to follow, is.

Deleting is soft, with the usual undo window; the purge job drops the rest.
"""
from __future__ import annotations

import math
from dataclasses import asdict , dataclass , field
from datetime import datetime

from app.core import encryption
from app.core.db import BUCKET_DRIVES , Record , Store
from app.models import RestoreGoneError , deleted_long_ago , from_iso , mark_deleted , to_iso , unmark_deleted , utc_now
from app.models import users
from app.models.user_data import register_user_data_records

NAME_MAX = 80
SPOT_NAME_MAX = 200
DRIVES_MOST = 50


class BadDriveError( Exception ):
    """The message is safe to show."""


class TooManyDrivesError( Exception ):
    """The message is safe to show."""


@dataclass
class Spot:
    name: str
    lat: float
    lon: float


@dataclass
class Drive:
    id: str
    user_id: int
    name: str
    start: Spot
    end: Spot
    # Minutes after midnight, on the clock where the drive starts.
    leave_minutes: int
    engine: str
    created_at: datetime
    deleted_at: datetime | None = None
    deleted_by: int | None = None
    # Driven through in this order.
    stops: list[ Spot ] = field( default_factory=list )
    # The roads to follow, as an encoded polyline. Empty when they are planned.
    line: str = ""

    def to_record( self ) -> Record:
        return {
            "id": self.id ,
            "user_id": self.user_id ,
            "name": self.name ,
            "start": asdict( self.start ) ,
            "end": asdict( self.end ) ,
            "stops": [ asdict( stop ) for stop in self.stops ] ,
            "line": self.line ,
            "leave_minutes": self.leave_minutes ,
            "engine": self.engine ,
            "created_at": to_iso( self.created_at ) ,
            "deleted_at": to_iso( self.deleted_at ) ,
            "deleted_by": self.deleted_by ,
        }

    @classmethod
    def from_record( cls , record: Record ) -> "Drive":
        return cls(
            id=record[ "id" ] ,
            user_id=record[ "user_id" ] ,
            name=record[ "name" ] ,
            start=Spot( **record[ "start" ] ) ,
            end=Spot( **record[ "end" ] ) ,
            leave_minutes=record[ "leave_minutes" ] ,
            engine=record[ "engine" ] ,
            created_at=from_iso( record[ "created_at" ] ) ,
            deleted_at=from_iso( record.get( "deleted_at" ) ) ,
            deleted_by=record.get( "deleted_by" ) ,
            # Drives saved before stops existed have none.
            stops=[ Spot( **stop ) for stop in record.get( "stops" , [] ) ] ,
            line=record.get( "line" , "" ) ,
        )


def clean_name( name: str ) -> str:
    name = " ".join( name.split() )
    if not name or len( name ) > NAME_MAX:
        raise BadDriveError( f"a drive needs a name of 1-{NAME_MAX} characters" )
    return name


def _clean_spot( spot: Spot ) -> Spot:
    if not ( math.isfinite( spot.lat ) and math.isfinite( spot.lon ) ):
        raise BadDriveError( "that is not a place on Earth" )
    return Spot( " ".join( spot.name.split() )[ :SPOT_NAME_MAX ] , round( spot.lat , 5 ) , round( spot.lon , 5 ) )


def _live( records: list[ Record ] , user_id: int ) -> list[ Drive ]:
    return [ Drive.from_record( record ) for record in records if record[ "user_id" ] == user_id and record.get( "deleted_at" ) is None ]


def list_drives( store: Store , user_id: int ) -> list[ Drive ]:
    """One account's drives, by name."""
    drives = _live( [ record for _ , record in store.all( BUCKET_DRIVES ) ] , user_id )
    drives.sort( key=lambda drive: ( drive.name.casefold() , drive.created_at ) )
    return drives


def get_drive( store: Store , user_id: int , drive_id: str ) -> Drive | None:
    """One of the account's own, not deleted. Anything else is None."""
    record = store.get( BUCKET_DRIVES , drive_id )
    if record is None or record[ "user_id" ] != user_id or record.get( "deleted_at" ) is not None:
        return None
    return Drive.from_record( record )


def save_drive( store: Store , user_id: int , name: str , start: Spot , end: Spot , leave_minutes: int , engine: str , stops: list[ Spot ] | None = None , line: str = "" ) -> Drive:
    drive = Drive(
        id=encryption.url_token( 12 ) ,
        user_id=user_id ,
        name=clean_name( name ) ,
        start=_clean_spot( start ) ,
        end=_clean_spot( end ) ,
        leave_minutes=leave_minutes ,
        engine=engine ,
        created_at=utc_now() ,
        stops=[ _clean_spot( stop ) for stop in stops or [] ] ,
        line=line ,
    )
    with store.transaction() as transaction:
        if len( _live( [ record for _ , record in transaction.all( BUCKET_DRIVES ) ] , user_id ) ) >= DRIVES_MOST:
            raise TooManyDrivesError( f"you can save {DRIVES_MOST} drives; delete one first" )
        transaction.put( BUCKET_DRIVES , drive.id , drive.to_record() )
    return drive


def rename_drive( store: Store , drive_id: str , name: str ) -> Drive | None:
    name = clean_name( name )

    def mutate( record: Record ) -> None:
        record[ "name" ] = name

    record = store.update_value( BUCKET_DRIVES , drive_id , mutate )
    return None if record is None else Drive.from_record( record )


def delete_drive( store: Store , drive_id: str , actor_id: int ) -> None:
    store.update_value( BUCKET_DRIVES , drive_id , lambda record: mark_deleted( record , actor_id ) )


def restore_drive( store: Store , drive_id: str , actor_id: int ) -> Drive:
    """Undo delete_drive, for its own owner. Raises a RestoreError when it may
    not happen."""
    with store.transaction() as transaction:
        record = transaction.get( BUCKET_DRIVES , drive_id )
        if record is None or record[ "user_id" ] != actor_id:
            raise RestoreGoneError()
        unmark_deleted( record , actor_id , False , users.owner_id_tx( transaction ) )
        transaction.put( BUCKET_DRIVES , drive_id , record )
    return Drive.from_record( record )


def purge_deleted_drives( store: Store ) -> int:
    return store.delete_where( BUCKET_DRIVES , lambda _key , record: deleted_long_ago( record ) )


register_user_data_records( "drives" , BUCKET_DRIVES , name_max=NAME_MAX )
