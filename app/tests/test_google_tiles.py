"""Google's map (app/core/google_tiles.py) and its routes. Nothing here
reaches the network."""
from __future__ import annotations

import contextlib
import io
import time
import unittest
from unittest import mock

from app.core import google_tiles , outbound
from app.models import provider_keys
from app.roads.providers.base import ProviderError
from app.tests.route_support import RoutesTestCase

KEY = "g" * 20
VIEW = { "kind": "streets" , "zoom": 5 , "north": 41 , "south": 39 , "east": -83 , "west": -85 }


class GoogleTiles( RoutesTestCase ):
    def setUp( self ) -> None:
        super().setUp()
        google_tiles._sessions.clear()
        self.addCleanup( google_tiles._sessions.clear )
        self.made = self.patch( google_tiles , "request_json" , side_effect=lambda *_ , **__: { "session": "s1" , "expiry": str( int( time.time() ) + 86400 ) } )
        self.pictures = self.patch( outbound , "fetch_bytes" , return_value=( b"png" , { "content-type": "image/png" , "cache-control": "private, max-age=600" } ) )
        self.words = self.patch( outbound , "fetch" , return_value=( '{"copyright": "Map data"}' , "" ) )

    def patch( self , where: object , name: str , **options: object ) -> mock.Mock:
        patcher = mock.patch.object( where , name , **options )
        self.addCleanup( patcher.stop )
        return patcher.start()

    def with_key( self ) -> None:
        provider_keys.set_user_key( self.store , self.user.id , "google" , KEY )

    def get( self , path: str ) -> tuple[ int , object ]:
        return self.call( "GET" , path , cookie=self.user_cookie )

    def test_no_key_no_google( self ) -> None:
        self.assertEqual( self.get( "/api/glare/map" ) , ( 200 , { "google": False } ) )
        self.assertEqual( self.get( "/api/glare/tiles/streets/1/0/0" )[ 0 ] , 409 )
        self.made.assert_not_called()

    def test_one_session_serves_the_map( self ) -> None:
        self.with_key()
        self.assertEqual( self.get( "/api/glare/map" ) , ( 200 , { "google": True } ) )
        client = self.sign_in( self.user.id )
        reply = client.get( "/api/glare/tiles/streets/1/1/0" )
        self.assertEqual( ( reply.status_code , reply.content , reply.headers[ "content-type" ] , reply.headers[ "cache-control" ] ) , ( 200 , b"png" , "image/png" , "private, max-age=600" ) )
        self.assertEqual( self.made.call_count , 1 )
        self.assertTrue( self.pictures.call_args[ 0 ][ 1 ].startswith( "/v1/2dtiles/1/1/0?session=s1&key=" ) )
        self.assertEqual( self.get( "/api/glare/tiles/streets/1/2/0" )[ 0 ] , 404 )
        self.assertEqual( self.get( "/api/glare/tiles/moon/1/0/0" )[ 0 ] , 400 )
        self.assertEqual( self.call( "GET" , "/api/glare/map" , key=self.user_key )[ 0 ] , 403 )
        status , reply = self.call( "POST" , "/api/glare/map/credit" , cookie=self.user_cookie , body={ **VIEW , "csrf_token": self.csrf( self.user_cookie ) } )
        self.assertEqual( ( status , reply ) , ( 200 , { "credit": "Map data" } ) )

    def test_a_refusal_is_remembered_and_then_asked_again( self ) -> None:
        self.made.side_effect = ProviderError( "HTTP 403: Permission denied" )
        printed = io.StringIO()
        with contextlib.redirect_stdout( printed ):
            self.assertEqual( google_tiles.session( KEY , "streets" ) , "" )
            self.assertEqual( google_tiles.session( KEY , "streets" ) , "" )
        self.assertEqual( self.made.call_count , 1 )
        self.assertNotIn( KEY , printed.getvalue() )
        self.made.side_effect = None
        self.made.return_value = { "session": "s2" , "expiry": str( int( time.time() ) + 86400 ) }
        with mock.patch.object( google_tiles.time , "time" , return_value=time.time() + google_tiles.REFUSED_SECONDS + 1 ):
            self.assertEqual( google_tiles.session( KEY , "streets" ) , "s2" )

    def test_a_session_google_ended_is_replaced( self ) -> None:
        self.pictures.side_effect = outbound.StatusError( "refused" , 403 )
        with self.assertRaises( outbound.FetchError ):
            google_tiles.tile( KEY , "streets" , 1 , 0 , 0 )
        self.pictures.side_effect = None
        self.assertEqual( google_tiles.tile( KEY , "streets" , 1 , 0 , 0 ).body , b"png" )
        self.assertEqual( self.made.call_count , 2 )

    def test_only_pictures_are_passed_on( self ) -> None:
        self.pictures.return_value = ( b"<html>" , { "content-type": "text/html" } )
        with self.assertRaises( outbound.FetchError ):
            google_tiles.tile( KEY , "streets" , 1 , 0 , 0 )


if __name__ == "__main__":
    unittest.main()
