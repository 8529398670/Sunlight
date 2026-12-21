"""The Glare screen's routes: checking a drive, and the saved ones. Nothing
here reaches the network: the route service, the address search and the time
zone search are replaced."""
from __future__ import annotations

import contextlib
import io
import json
import unittest
from unittest import mock

from app.core import geocode , outbound
from app.core.db import BUCKET_DRIVES
from app.models import drives , users
from app.roads.providers.base import Candidate , ProviderError
from app.tests.route_support import RoutesTestCase

START , END = { "lat": 40.0 , "lon": -83.0 } , { "lat": 40.0 , "lon": -83.4 }
DRIVE = {
    "name": "Work" , "leave": "17:45" ,
    "start": { "name": "1 Main Street" , **START } ,
    "end": { "name": "2 Oak Avenue" , **END } ,
}


def west( _engine: object , points: list , ask: object , *_rest: object ) -> list[ Candidate ]:
    line = [ ( 40.0 , -83.0 - 0.02 * step ) for step in range( 21 ) ]
    return [ Candidate( coords=line , seconds=1800.0 , meters=34000.0 ) , Candidate( coords=line[ ::-1 ] , seconds=1900.0 , meters=35000.0 ) ]


class Check( RoutesTestCase ):
    def setUp( self ) -> None:
        super().setUp()
        self.fetch = self.patch( "app.roads.access.cached_fetch" , side_effect=west )
        self.zone = self.patch( "app.core.geocode.timezone_at" , return_value="America/New_York" )

    def patch( self , name: str , **options: object ) -> mock.Mock:
        patcher = mock.patch( name , **options )
        self.addCleanup( patcher.stop )
        return patcher.start()

    def check( self , key: str = "" , **changes: object ) -> tuple[ int , dict ]:
        body = { "start": START , "end": END , "date": "2026-09-22" , "leave": "18:50" , **changes }
        return self.call( "POST" , "/api/glare/check" , key=key or self.user_key , body=body )

    def test_into_the_sunset( self ) -> None:
        status , reply = self.check( with_line=True )
        self.assertEqual( status , 200 , reply )
        self.assertEqual( reply[ "leaves" ] , "2026-09-22T18:50:00-04:00" )
        self.assertEqual( reply[ "engine" ] , "osrm" )
        there , back = reply[ "routes" ]
        self.assertGreater( there[ "strong_seconds" ] , 1500 )
        self.assertEqual( back[ "strong_seconds" ] + back[ "some_seconds" ] , 0 )
        self.assertEqual( back[ "stretches" ] , [] )
        self.assertEqual( there[ "stretches" ][ 0 ][ "level" ] , "strong" )
        self.assertAlmostEqual( there[ "stretches" ][ 0 ][ "heading" ] , 270 , delta=1 )
        self.assertEqual( there[ "leave_times" ][ 12 ][ "leave_at" ] , reply[ "leaves" ] )
        self.assertEqual( there[ "leave_times" ][ 12 ][ "strong_seconds" ] , there[ "strong_seconds" ] )
        self.assertIn( { "date": "2026-09-22" , "strong_seconds": there[ "strong_seconds" ] , "some_seconds": there[ "some_seconds" ] } , there[ "year" ] )
        self.assertEqual( len( there[ "line" ] ) , 30 )

    def test_the_line_is_left_out_unless_asked_for( self ) -> None:
        self.assertEqual( self.check()[ 1 ][ "routes" ][ 0 ][ "line" ] , [] )

    def test_a_known_time_zone_is_not_looked_up( self ) -> None:
        status , reply = self.check( timezone="Europe/London" )
        self.assertEqual( ( status , reply[ "timezone" ] ) , ( 200 , "Europe/London" ) )
        self.zone.assert_not_called()

    def test_refusals( self ) -> None:
        for changes , words in (
            ( { "date": "tomorrow" } , "YYYY-MM-DD" ) ,
            ( { "date": "1850-01-01" } , "year" ) ,
            ( { "leave": "25:00" } , "HH:MM" ) ,
            ( { "engine": "horse" } , "unknown route service" ) ,
            ( { "timezone": "Mars/Base" } , "time zone" ) ,
            ( { "end": START } , "same place" ) ,
        ):
            with self.subTest( changes ):
                status , reply = self.check( **changes )
                self.assertEqual( status , 400 , reply )
                self.assertIn( words , reply[ "error" ] )
        status , reply = self.check( engine="google" )
        self.assertEqual( status , 409 , reply )
        self.fetch.assert_not_called()

    def test_a_service_that_fails_says_so_and_logs_no_coordinates( self ) -> None:
        self.fetch.side_effect = ProviderError( "no road near -83.40000,40.00000" )
        printed = io.StringIO()
        with contextlib.redirect_stdout( printed ):
            status , reply = self.check()
        self.assertEqual( status , 409 )
        self.assertIn( "OSRM did not plan this drive" , reply[ "error" ] )
        self.assertNotIn( "83.4" , printed.getvalue() )
        self.zone.side_effect = outbound.FetchError( "down" )
        self.assertEqual( self.check()[ 0 ] , 409 )

    def test_a_viewer_may_check_but_not_save( self ) -> None:
        viewer = users.create_user( self.store , "Vee" , users.ROLE_VIEWER )
        client = self.sign_in( viewer.id )
        self.assertEqual( self.send( client , "/api/glare/check" , start=START , end=END )[ 0 ] , 200 )
        self.assertEqual( self.send( client , "/api/drives" , **DRIVE )[ 0 ] , 403 )

    def test_services( self ) -> None:
        status , reply = self.call( "GET" , "/api/glare/services" , key=self.user_key )
        self.assertEqual( status , 200 )
        ids = [ each[ "id" ] for each in reply[ "services" ] ]
        self.assertEqual( ids[ 0 ] , "osrm" )
        self.assertNotIn( "google" , ids )


class Addresses( RoutesTestCase ):
    def test_search( self ) -> None:
        def row( name: str , *spot: float ) -> dict:
            return { "properties": { "name": name , "housenumber": "1" , "street": "Main Street" , "city": "Columbus" , "state": "Ohio" } , "geometry": { "coordinates": spot } }

        answer = json.dumps( { "features": [ row( "Hall" , -83.0 , 40.0 ) , row( "Hall" , -83.1 , 40.1 ) , { "properties": None } ] } )
        with mock.patch.object( outbound , "fetch" , return_value=( answer , "" ) ) as fetch:
            status , reply = self.call( "POST" , "/api/glare/search" , key=self.user_key , body={ "q": " 1  Main Street " } )
        self.assertEqual( status , 200 )
        self.assertEqual( reply[ "addresses" ] , [ { "name": "Hall, 1 Main Street, Columbus, Ohio" , "lat": 40.0 , "lon": -83.0 } ] )
        self.assertIn( "q=1+Main+Street&" , fetch.call_args[ 0 ][ 1 ] )
        self.assertEqual( self.call( "POST" , "/api/glare/search" , key=self.user_key , body={ "q": "ab" } )[ 0 ] , 400 )

    def test_the_time_zone_search_gets_a_rounded_point( self ) -> None:
        geocode._zones.clear()
        with mock.patch.object( outbound , "fetch" , return_value=( '{"timezone":"Europe/Paris"}' , "" ) ) as fetch:
            self.assertEqual( geocode.timezone_at( 48.85837 , 2.29448 ) , "Europe/Paris" )
            geocode.timezone_at( 48.86 , 2.31 )
        fetch.assert_called_once()
        self.assertIn( "latitude=48.9&longitude=2.3&" , fetch.call_args[ 0 ][ 1 ] )


class Saved( RoutesTestCase ):
    def test_save_rename_delete_restore( self ) -> None:
        status , saved = self.call( "POST" , "/api/drives" , key=self.user_key , body=DRIVE )
        self.assertEqual( status , 201 , saved )
        self.assertEqual( ( saved[ "leave" ] , saved[ "engine" ] , saved[ "end" ][ "name" ] ) , ( "17:45" , "osrm" , "2 Oak Avenue" ) )
        path = "/api/drives/" + saved[ "id" ]
        self.assertEqual( self.call( "POST" , path + "/rename" , key=self.user_key , body={ "name": " To  work " } )[ 1 ][ "name" ] , "To work" )
        self.assertEqual( self.call( "POST" , path + "/delete" , key=self.user_key , body={} )[ 0 ] , 200 )
        self.assertEqual( self.call( "GET" , "/api/drives" , key=self.user_key )[ 1 ][ "drives" ] , [] )
        self.assertEqual( self.call( "POST" , path + "/restore" , key=self.user_key , body={} )[ 0 ] , 200 )
        self.assertEqual( len( self.call( "GET" , "/api/drives" , key=self.user_key )[ 1 ][ "drives" ] ) , 1 )

    def test_they_are_their_owners_alone( self ) -> None:
        saved = drives.save_drive( self.store , self.user.id , "Theirs" , drives.Spot( "a" , 1 , 2 ) , drives.Spot( "b" , 3 , 4 ) , 60 , "osrm" )
        self.assertEqual( self.call( "GET" , "/api/drives" , key=self.admin_key )[ 1 ][ "drives" ] , [] )
        for action , body in ( ( "rename" , { "name": "x" } ) , ( "delete" , {} ) , ( "restore" , {} ) ):
            self.assertEqual( self.call( "POST" , f"/api/drives/{saved.id}/{action}" , key=self.admin_key , body=body )[ 0 ] , 404 )

    def test_refusals( self ) -> None:
        for changes in ( { "leave": "" } , { "leave": "7:00" } , { "name": "  " } , { "engine": "horse" } ):
            with self.subTest( changes ):
                self.assertEqual( self.call( "POST" , "/api/drives" , key=self.user_key , body={ **DRIVE , **changes } )[ 0 ] , 400 )
        with mock.patch.object( drives , "DRIVES_MOST" , 0 ):
            self.assertEqual( self.call( "POST" , "/api/drives" , key=self.user_key , body=DRIVE )[ 0 ] , 409 )

    def test_addresses_are_unreadable_on_disk( self ) -> None:
        self.call( "POST" , "/api/drives" , key=self.user_key , body=DRIVE )
        self.assertEqual( len( self.store.all( BUCKET_DRIVES ) ) , 1 )
        for path in self.cfg.app_dir.rglob( "*" ):
            if path.is_file():
                self.assertNotIn( b"2 Oak Avenue" , path.read_bytes() , path.name )


if __name__ == "__main__":
    unittest.main()
