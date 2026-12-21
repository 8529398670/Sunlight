"""The addresses a person chose for the ends of a drive, newest first, so the
Glare screen can offer them again without a search. Choosing one again moves
it to the top; past ADDRESSES_MOST the oldest one goes.

Deleting is final: an undo saves the address again.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime

from app.core import encryption
from app.core.db import BUCKET_ADDRESSES , Record , Store
from app.models import from_iso , to_iso , utc_now
from app.models.user_data import register_user_data_records

NAME_MAX = 200
ADDRESSES_MOST = 30
# Closer together than this, in degrees, two addresses are the same one:
# about 10 m.
SAME_ADDRESS = 0.0001


class BadAddressError( Exception ):
    """The message is safe to show."""


@dataclass
class Address:
    id: str
    user_id: int
    name: str
    lat: float
    lon: float
    used_at: datetime

    def to_record( self ) -> Record:
        return { "id": self.id , "user_id": self.user_id , "name": self.name , "lat": self.lat , "lon": self.lon , "used_at": to_iso( self.used_at ) }

    @classmethod
    def from_record( cls , record: Record ) -> "Address":
        return cls(
            id=record[ "id" ] ,
            user_id=record[ "user_id" ] ,
            name=record[ "name" ] ,
            lat=record[ "lat" ] ,
            lon=record[ "lon" ] ,
            used_at=from_iso( record[ "used_at" ] ) ,
        )


def _of( records: list[ Record ] , user_id: int ) -> list[ Address ]:
    found = [ Address.from_record( record ) for record in records if record[ "user_id" ] == user_id ]
    found.sort( key=lambda address: address.used_at , reverse=True )
    return found


def list_addresses( store: Store , user_id: int ) -> list[ Address ]:
    """One account's addresses, the last one used first."""
    return _of( [ record for _ , record in store.all( BUCKET_ADDRESSES ) ] , user_id )


def save_address( store: Store , user_id: int , name: str , lat: float , lon: float ) -> Address:
    name = " ".join( name.split() )
    if not name or len( name ) > NAME_MAX:
        raise BadAddressError( f"an address needs a name of 1-{NAME_MAX} characters" )
    if not ( math.isfinite( lat ) and math.isfinite( lon ) ):
        raise BadAddressError( "that is not a place on Earth" )
    address = Address( encryption.url_token( 12 ) , user_id , name , round( lat , 5 ) , round( lon , 5 ) , utc_now() )
    with store.transaction() as transaction:
        mine = _of( [ record for _ , record in transaction.all( BUCKET_ADDRESSES ) ] , user_id )
        same = [ each for each in mine if abs( each.lat - address.lat ) < SAME_ADDRESS and abs( each.lon - address.lon ) < SAME_ADDRESS ]
        if same:
            address.id = same[ 0 ].id
        others = [ each for each in mine if each not in same ]
        for dropped in same[ 1: ] + others[ ADDRESSES_MOST - 1: ]:
            transaction.delete( BUCKET_ADDRESSES , dropped.id )
        transaction.put( BUCKET_ADDRESSES , address.id , address.to_record() )
    return address


def delete_address( store: Store , user_id: int , address_id: str ) -> bool:
    """False when the account has no such address."""
    with store.transaction() as transaction:
        record = transaction.get( BUCKET_ADDRESSES , address_id )
        if record is None or record[ "user_id" ] != user_id:
            return False
        transaction.delete( BUCKET_ADDRESSES , address_id )
    return True


register_user_data_records( "addresses" , BUCKET_ADDRESSES , name_max=NAME_MAX )
