"""The addresses a person used before, for the Glare screen. Everyone has
their own; someone else's answers 404."""
from __future__ import annotations

from typing import Annotated

from msgspec import Meta
from starlette.requests import Request

from app.apidocs import PATH , NoInput , Reply , route
from app.apidocs import Request as RequestType
from app.core.security import actor_from
from app.models import addresses as models
from app.models import to_iso
from app.routes.admin import OkReply
from app.routes.helpers import DateTime , Refused , get_store


class SavedAddress( Reply ):
    id: str
    name: str
    lat: float
    lon: float
    used_at: DateTime


class AddressesReply( Reply ):
    addresses: Annotated[ list[ SavedAddress ] , Meta( description="The last one used first, up to 30." ) ]


def _row( address: models.Address ) -> SavedAddress:
    return SavedAddress( id=address.id , name=address.name , lat=address.lat , lon=address.lon , used_at=to_iso( address.used_at ) )


@route(
    "GET /api/addresses" , summary="List your addresses" ,
    tag="Addresses" ,
    description="The addresses you used for a drive before, the last one used first." ,
    mcp_note="Pass one's lat and lon to glare_check." ,
    mcp="addresses_list" , read_only=True ,
)
def list_addresses( request: Request , body: NoInput ) -> AddressesReply:
    return AddressesReply( addresses=[ _row( each ) for each in models.list_addresses( get_store( request ) , actor_from( request ).user.id ) ] )


class SaveAddress( RequestType ):
    name: Annotated[ str , Meta( min_length=1 , max_length=models.NAME_MAX ) ]
    lat: Annotated[ float , Meta( ge=-90 , le=90 ) ]
    lon: Annotated[ float , Meta( ge=-180 , le=180 ) ]


@route(
    "POST /api/addresses" , summary="Save an address" ,
    tag="Addresses" , status=201 ,
    description="Puts an address at the top of your list. One already there moves up and takes the new name. Past 30, the one unused longest goes." ,
    reply_description="Saved" ,
    mcp="addresses_save" ,
)
def save_address( request: Request , body: SaveAddress ) -> SavedAddress:
    try:
        return _row( models.save_address( get_store( request ) , actor_from( request ).user.id , body.name , body.lat , body.lon ) )
    except models.BadAddressError as refusal:
        raise Refused( 400 , str( refusal ) ) from None


class AddressIDPath( RequestType ):
    address_id: Annotated[ str , PATH , Meta( description="The address's id, from GET /api/addresses (addresses_list over MCP)." ) ]


@route(
    "POST /api/addresses/{address_id}/delete" , summary="Delete an address" ,
    tag="Addresses" , errors=( 404 , ) ,
    description="Takes an address off your list. Saved drives keep theirs." ,
    mcp_note="addresses_save puts it back." ,
    mcp="addresses_delete" , destructive=True ,
)
def delete_address( request: Request , body: AddressIDPath ) -> OkReply:
    if not models.delete_address( get_store( request ) , actor_from( request ).user.id , body.address_id ):
        raise Refused( 404 , "no such address" )
    return OkReply( ok=True )
