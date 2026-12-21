"""Bringing route service API keys over from Backroad Route Finder, once
(manage import-provider-keys, fed by scripts/backroad_keys.py).

Nobody gains the use of a key they could not use there: a shared key stays
shared, under the same rule about who may use it, and a person's own key goes
only to their own account. The owner is one person, so the owner's keys go to
the owner's account in every instance; anyone else is matched by the
instance's name and their own. A key already here is never replaced.
"""
from __future__ import annotations

import re
from typing import Any

from app.core import config_live
from app.core.instances import CONTROL_SCOPE , Manager
from app.models import provider_keys , users
from app.roads.providers import ENGINES

_KEY = re.compile( r"[\x21-\x7e]{8,%d}" % provider_keys.MAX_KEY_LENGTH )


def _keys( value: Any ) -> dict[ str , str ]:
    """The usable keys in one of the file's objects."""
    if not isinstance( value , dict ):
        return {}
    return { engine: key.strip() for engine , key in value.items() if engine in ENGINES and isinstance( key , str ) and _KEY.fullmatch( key.strip() ) }


def import_keys( manager: Manager , holder: config_live.Holder , data: Any ) -> list[ str ]:
    """data is { "shared": keys , "policy": { service: "shared" or "own" } ,
    "accounts": [ { "instance" , "name" , "owner" , "keys" } ] }, instance ""
    being the owner's control account. Answers what it did, a line each."""
    if not isinstance( data , dict ) or not isinstance( data.get( "accounts" ) , list ):
        raise ValueError( "that is not what scripts/backroad_keys.py writes" )
    lines: list[ str ] = []

    have = provider_keys.get_all( manager.control , holder.get().file )
    shared = _keys( data.get( "shared" ) )
    fresh = { engine: key for engine , key in shared.items() if engine not in have }
    if fresh:
        # Who may use a key is settled before the key is there to use.
        policy = data.get( "policy" ) if isinstance( data.get( "policy" ) , dict ) else {}
        provider_keys.set_policy( manager.control , { engine: policy.get( engine , provider_keys.SHARED ) for engine in fresh } )
        holder.set_secret_values( { f"provider_keys.{engine}": key for engine , key in fresh.items() } )
    lines += [ f"shared: {engine} {'added' if engine in fresh else 'kept, already set'}" for engine in sorted( shared ) ]

    rows = [ row for row in data[ "accounts" ] if isinstance( row , dict ) and _keys( row.get( "keys" ) ) ]
    owners = [ row for row in rows if row.get( "owner" ) ]
    others = [ row for row in rows if not row.get( "owner" ) ]
    placed: set[ int ] = set()

    def give( store: Any , user_id: int , keys: dict[ str , str ] , where: str ) -> None:
        own = provider_keys.get_user_keys( store , user_id )
        for engine in sorted( keys ):
            if engine not in own:
                provider_keys.set_user_key( store , user_id , engine , keys[ engine ] )
            lines.append( f"{where}: {engine} {'kept, already set' if engine in own else 'added'}" )

    places = [ ( CONTROL_SCOPE , "" ) , *( ( row.iid , row.name ) for row in manager.active() ) ]
    for iid , name in places:
        store , release = ( manager.control , lambda: None ) if iid == CONTROL_SCOPE else manager.acquire( iid )
        try:
            owner_id = users.get_owner_id( store )
            if owner_id is not None:
                merged: dict[ str , str ] = {}
                # The same instance's key wins where the owner has several.
                for row in sorted( owners , key=lambda row: row.get( "instance" ) != name ):
                    merged = { **_keys( row[ "keys" ] ) , **merged }
                give( store , owner_id , merged , f"{name or 'control'} / owner" )
            for index , row in enumerate( others ):
                if not name or row.get( "instance" ) != name:
                    continue
                found = [ user for user in users.list_users( store ) if user.display_name == row.get( "name" ) and not user.disabled and not user.is_service and user.id != owner_id ]
                if len( found ) == 1:
                    placed.add( index )
                    give( store , found[ 0 ].id , _keys( row[ "keys" ] ) , f"{name} / {found[ 0 ].display_name}" )
        finally:
            release()
    for index , row in enumerate( others ):
        if index not in placed:
            lines.append( f"{row.get( 'instance' )} / {row.get( 'name' )}: skipped, no one account of that name here ({', '.join( sorted( _keys( row[ 'keys' ] ) ) )})" )
    return lines
