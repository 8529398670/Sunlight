"""Saved drives, for the Glare screen. Everyone has their own; someone else's
answers 404."""
from __future__ import annotations

from typing import Annotated

from msgspec import Meta
from starlette.requests import Request

from app.apidocs import PATH , Reply , route
from app.apidocs import Request as RequestType
from app.core.security import actor_from
from app.models import RestoreError , to_iso
from app.models import drives as models
from app.roads import access as roads
from app.roads.providers import ENGINES
from app.routes.admin import OkReply
from app.routes.glare import STOPS_MOST , ClockTime , DrawnLine , EngineChoice , clock_of , line_of , minutes_of
from app.routes.helpers import DateTime , Page , Paged , Refused , cut_page , get_store , restore_refusal

NO_SUCH_DRIVE = "no such drive"


class DriveEnd( Reply ):
    name: str
    lat: float
    lon: float


class Drive( Reply ):
    id: str
    name: str
    start: DriveEnd
    end: DriveEnd
    stops: Annotated[ list[ DriveEnd ] , Meta( description="Driven through in this order." ) ]
    line: Annotated[ str , Meta( description="The roads it follows, as an encoded polyline with 5 decimals. Empty when the route service chooses them." ) ]
    leave: Annotated[ str , Meta( description="The usual time to leave, as HH:MM where the drive starts." ) ]
    engine: str
    created_at: DateTime


def _row( drive: models.Drive ) -> Drive:
    return Drive(
        id=drive.id ,
        name=drive.name ,
        start=DriveEnd( name=drive.start.name , lat=drive.start.lat , lon=drive.start.lon ) ,
        end=DriveEnd( name=drive.end.name , lat=drive.end.lat , lon=drive.end.lon ) ,
        stops=[ DriveEnd( name=stop.name , lat=stop.lat , lon=stop.lon ) for stop in drive.stops ] ,
        line=drive.line ,
        leave=clock_of( drive.leave_minutes ) ,
        engine=drive.engine ,
        created_at=to_iso( drive.created_at ) ,
    )


class ListDrives( Page ):
    pass


class DrivesReply( Paged ):
    drives: list[ Drive ]


@route(
    "GET /api/drives" , summary="List your drives" ,
    tag="Drives" ,
    description="The drives you saved, by name, a page at a time." ,
    mcp_note="Pass a drive's start, end, stops, line, leave and engine to glare_check; its places take lat and lon only." ,
    mcp="drives_list" , read_only=True ,
)
def list_drives( request: Request , body: ListDrives ) -> DrivesReply:
    page = cut_page( [ _row( drive ) for drive in models.list_drives( get_store( request ) , actor_from( request ).user.id ) ] , body )
    return DrivesReply( drives=page.pop( "rows" ) , **page )


class NamedSpot( RequestType ):
    name: Annotated[ str , Meta( min_length=1 , max_length=models.SPOT_NAME_MAX ) ]
    lat: Annotated[ float , Meta( ge=-90 , le=90 ) ]
    lon: Annotated[ float , Meta( ge=-180 , le=180 ) ]


class SaveDrive( RequestType ):
    name: Annotated[ str , Meta( min_length=1 , max_length=models.NAME_MAX ) ]
    start: NamedSpot
    end: NamedSpot
    leave: Annotated[ ClockTime , Meta( min_length=5 ) ]
    engine: EngineChoice = ""
    stops: Annotated[ list[ NamedSpot ] , Meta( max_length=STOPS_MOST , description="Driven through in this order." ) ] = []
    line: DrawnLine = ""


@route(
    "POST /api/drives" , summary="Save a drive" ,
    tag="Drives" , status=201 , errors=( 409 , ) ,
    description="Adds a drive to your list, up to 50." ,
    reply_description="Created" ,
    mcp="drives_save" ,
)
def save_drive( request: Request , body: SaveDrive ) -> Drive:
    engine = body.engine or roads.access_for( request ).default()
    if engine not in ENGINES:
        raise Refused( 400 , "unknown route service" )
    line_of( body.line , ( body.start.lat , body.start.lon ) , ( body.end.lat , body.end.lon ) )
    start , end = ( models.Spot( each.name , each.lat , each.lon ) for each in ( body.start , body.end ) )
    stops = [ models.Spot( each.name , each.lat , each.lon ) for each in body.stops ]
    try:
        return _row( models.save_drive( get_store( request ) , actor_from( request ).user.id , body.name , start , end , minutes_of( body.leave ) , engine , stops , body.line ) )
    except models.BadDriveError as refusal:
        raise Refused( 400 , str( refusal ) ) from None
    except models.TooManyDrivesError as refusal:
        raise Refused( 409 , str( refusal ) ) from None


class DriveIDPath( RequestType ):
    drive_id: Annotated[ str , PATH , Meta( description="The drive's id, from GET /api/drives (drives_list over MCP)." ) ]


def _mine( request: Request , drive_id: str ) -> models.Drive:
    drive = models.get_drive( get_store( request ) , actor_from( request ).user.id , drive_id )
    if drive is None:
        raise Refused( 404 , NO_SUCH_DRIVE )
    return drive


class RenameDrive( DriveIDPath ):
    name: Annotated[ str , Meta( min_length=1 , max_length=models.NAME_MAX ) ]


@route(
    "POST /api/drives/{drive_id}/rename" , summary="Rename a drive" ,
    tag="Drives" , errors=( 404 , ) ,
    description="Changes what you call it." ,
    mcp="drives_rename" ,
)
def rename_drive( request: Request , body: RenameDrive ) -> Drive:
    _mine( request , body.drive_id )
    try:
        drive = models.rename_drive( get_store( request ) , body.drive_id , body.name )
    except models.BadDriveError as refusal:
        raise Refused( 400 , str( refusal ) ) from None
    if drive is None:
        raise Refused( 404 , NO_SUCH_DRIVE )
    return _row( drive )


@route(
    "POST /api/drives/{drive_id}/delete" , summary="Delete a drive" ,
    bulk=True ,
    tag="Drives" , errors=( 404 , ) ,
    description="Takes a drive off your list. It can be restored for ten minutes; after that it is gone." ,
    mcp_note="drives_restore brings it back." ,
    mcp="drives_delete" , destructive=True ,
)
def delete_drive( request: Request , body: DriveIDPath ) -> OkReply:
    drive = _mine( request , body.drive_id )
    models.delete_drive( get_store( request ) , drive.id , drive.user_id )
    return OkReply( ok=True )


@route(
    "POST /api/drives/{drive_id}/restore" , summary="Restore a deleted drive" ,
    bulk=True ,
    tag="Drives" , errors=( 403 , 404 , 409 ) ,
    description="Puts back a drive you deleted in the last ten minutes." ,
    mcp="drives_restore" ,
)
def restore_drive( request: Request , body: DriveIDPath ) -> Drive:
    try:
        return _row( models.restore_drive( get_store( request ) , body.drive_id , actor_from( request ).user.id ) )
    except RestoreError as refused:
        raise restore_refusal( refused ) from None
