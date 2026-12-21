"""Bringing keys over from Backroad Route Finder (app/models/key_import.py)."""
from __future__ import annotations

import unittest

from app.models import credentials , key_import , provider_keys , users
from app.tests.route_support import RoutesTestCase

GOOGLE , HERE , OTHER = "google-key-000001" , "here-key-00000002" , "another-key-00003"


def account( instance: str , name: str , keys: dict , owner: bool = False ) -> dict:
    return { "instance": instance , "name": name , "owner": owner , "keys": keys }


class Import( RoutesTestCase ):
    def run_import( self , *accounts: dict , shared: dict | None = None , policy: dict | None = None ) -> list[ str ]:
        lines = key_import.import_keys( self.manager , self.holder , { "shared": shared or {} , "policy": policy or {} , "accounts": list( accounts ) } )
        for key in ( GOOGLE , HERE , OTHER ):
            self.assertNotIn( key , "\n".join( lines ) )
        return lines

    def own( self , user_id: int , store: object = None ) -> dict:
        return provider_keys.get_user_keys( store or self.store , user_id )

    def test_shared_keys_come_with_their_rule( self ) -> None:
        self.run_import( shared={ "google": GOOGLE , "here": HERE } , policy={ "google": "own" , "tomtom": "own" } )
        self.assertEqual( provider_keys.get_all( self.control , self.holder.get().file ) , { "google": GOOGLE , "here": HERE } )
        policy = provider_keys.get_policy( self.control )
        self.assertEqual( ( policy[ "google" ] , policy[ "here" ] , policy[ "tomtom" ] ) , ( "own" , "shared" , "shared" ) )

    def test_the_owners_keys_reach_every_instance( self ) -> None:
        other , store , _ = self.second_instance( "Family" )
        self.run_import( account( "" , "Admin" , { "google": GOOGLE } , True ) , account( "Family" , "Owner" , { "google": OTHER , "here": HERE } , True ) )
        self.assertEqual( self.own( self.owner.id ) , { "google": GOOGLE , "here": HERE } )
        self.assertEqual( self.own( self.control_owner.id , self.control )[ "google" ] , GOOGLE )
        self.assertEqual( self.own( users.get_owner_id( store ) , store ) , { "google": OTHER , "here": HERE } )
        self.assertEqual( provider_keys.get_all( self.control , self.holder.get().file ) , {} )

    def test_others_are_matched_by_instance_and_name( self ) -> None:
        lines = self.run_import( account( "Test" , "User" , { "google": GOOGLE } ) , account( "Elsewhere" , "Pia" , { "here": HERE } ) )
        self.assertEqual( self.own( self.user.id ) , { "google": GOOGLE } )
        self.assertEqual( self.own( self.instance_admin.id ) , {} )
        self.assertIn( "Elsewhere / Pia: skipped" , "\n".join( lines ) )

    def test_a_disabled_or_doubled_name_gets_nothing( self ) -> None:
        users.create_user( self.store , "Pia" , users.ROLE_USER )
        credentials.set_user_disabled( self.store , self.user.id , True )
        lines = self.run_import( account( "Test" , "User" , { "google": GOOGLE } ) , account( "Test" , "Pia" , { "here": HERE } ) )
        self.assertEqual( len( [ line for line in lines if "skipped" in line ] ) , 2 )
        self.assertEqual( self.own( self.user.id ) , {} )

    def test_a_key_already_here_is_kept( self ) -> None:
        provider_keys.set_user_key( self.store , self.user.id , "google" , OTHER )
        self.run_import( account( "Test" , "User" , { "google": GOOGLE } ) , shared={ "here": HERE } )
        self.run_import( shared={ "here": GOOGLE } , policy={ "here": "own" } )
        self.assertEqual( self.own( self.user.id ) , { "google": OTHER } )
        self.assertEqual( provider_keys.get_all( self.control , self.holder.get().file ) , { "here": HERE } )
        self.assertEqual( provider_keys.get_policy( self.control )[ "here" ] , "shared" )

    def test_what_is_not_a_key_is_left( self ) -> None:
        self.run_import( account( "Test" , "User" , { "google": "short" , "horse": GOOGLE , "here": 7 } ) )
        self.assertEqual( self.own( self.user.id ) , {} )
        for data in ( [] , {} , { "accounts": 1 } ):
            with self.assertRaises( ValueError ):
                key_import.import_keys( self.manager , self.holder , data )


if __name__ == "__main__":
    unittest.main()
