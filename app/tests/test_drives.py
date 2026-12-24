"""The Glare screen's routes: checking a drive, and the saved ones. Nothing
here reaches the network: the route service, the address search and the time
zone search are replaced."""
from __future__ import annotations

import contextlib
import io
import json
import unittest
from pathlib import Path
from typing import Any
from unittest import mock
from urllib.parse import parse_qs , urlsplit

from app.core import geocode , outbound
from app.core.db import BUCKET_DRIVES
from app.core.glare import meters
from app.core.static_files import StaticServer
from app.models import addresses , drives , provider_keys , users
from app.roads.providers import polyline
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
        self.clouds = self.patch( "app.core.geocode.clouds_on" , return_value=[ 50 ] * 24 )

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
        self.assertEqual( len( there[ "line" ] ) , 90 )
        self.assertEqual( [ len( levels ) for levels in there[ "day_levels" ] ] , [ 90 ] * 288 )
        self.assertEqual( len( there[ "day" ] ) , 1 )
        self.assertTrue( there[ "day" ][ 0 ][ "leave_from" ] < there[ "day" ][ 0 ][ "strong_from" ] < reply[ "leaves" ] )
        # Its year, whatever time it is left: evenings near the equinoxes.
        self.assertEqual( { each[ "worst_at" ][ 5:7 ] for each in there[ "seasons" ] } , { "03" , "09" } )
        self.assertTrue( all( each[ "leave_from" ] > "15:00" for each in there[ "seasons" ] ) )
        self.assertEqual( [ len( levels ) for levels in there[ "year_levels" ] ] , [ 144 ] * len( there[ "year" ] ) )
        # Driving back is into the sunrise.
        self.assertIn( "T07:" , back[ "day" ][ 0 ][ "worst_at" ] )

    def test_each_leg_has_its_own_glare( self ) -> None:
        # West, north, then back east.
        line = [ ( 40.0 , -83.0 - 0.01 * step ) for step in range( 21 ) ] + [ ( 40.0 + 0.01 * step , -83.2 ) for step in range( 1 , 16 ) ]
        line += [ ( 40.15 , -83.2 + 0.01 * step ) for step in range( 1 , 21 ) ]
        self.fetch.side_effect = lambda *_: [ Candidate( coords=line , seconds=1800.0 , meters=50000.0 , roads=[ "Broad St" ] * 20 + [ "High St" ] * 35 ) ]
        route = self.check( with_line=True )[ 1 ][ "routes" ][ 0 ]
        west , north , east = route[ "legs" ]
        self.assertEqual( ( west[ "roads" ] , east[ "roads" ] ) , ( [ "Broad St" ] , [ "High St" ] ) )
        for leg , heading in ( ( west , 270 ) , ( north , 0 ) , ( east , 90 ) ):
            self.assertLess( abs( ( leg[ "heading" ] - heading + 180 ) % 360 - 180 ) , 5 )
        self.assertGreater( west[ "strong_seconds" ] , 500 )
        self.assertEqual( ( north[ "strong_seconds" ] , east[ "strong_seconds" ] , north[ "day" ] ) , ( 0 , 0 , [] ) )
        self.assertIn( "T07:" , east[ "day" ][ 0 ][ "worst_at" ] )
        self.assertEqual( sum( leg[ "strong_seconds" ] for leg in route[ "legs" ] ) , route[ "strong_seconds" ] )
        self.assertEqual( sum( leg[ "pieces" ] for leg in route[ "legs" ] ) , len( route[ "line" ] ) )
        self.assertEqual( ( west[ "ends" ] , east[ "ends" ] ) , ( north[ "begins" ] , route[ "arrives" ] ) )
        # Its year: sunsets near the equinoxes going west, sunrises going east.
        self.assertEqual( north[ "year" ] , [] )
        self.assertEqual( { each[ "worst_at" ][ 5:7 ] for each in west[ "year" ] + east[ "year" ] } , { "03" , "09" } )
        self.assertTrue( all( each[ "leave_from" ] > "16:00" for each in west[ "year" ] ) )
        self.assertTrue( all( each[ "leave_to" ] < "10:00" for each in east[ "year" ] ) )
        self.assertEqual( [ len( levels ) for levels in west[ "year_levels" ] ] , [ 144 ] * len( route[ "year" ] ) )

    def test_a_drawn_line_is_followed( self ) -> None:
        road = [ ( 40.0 + ( 0.05 if 0 < step < 20 else 0.0 ) , -83.0 - 0.02 * step ) for step in range( 21 ) ]
        length = sum( meters( a , b ) for a , b in zip( road , road[ 1: ] ) )
        matched = Candidate( coords=road , seconds=2000.0 , meters=length )

        def fetch( engine: Any , points: list , *rest: object ) -> list[ Candidate ]:
            return [ matched ] if engine.id == "valhalla-trace" else west( engine , points , *rest )

        self.fetch.side_effect = fetch
        line = polyline.encode( road )
        status , reply = self.check( line=line )
        self.assertEqual( status , 200 , reply )
        self.assertEqual( ( reply[ "engine" ] , [ each[ "seconds" ] for each in reply[ "routes" ] ] ) , ( "valhalla" , [ 2000 ] ) )
        self.assertEqual( self.fetch.call_count , 1 )
        # Half the line found, or none of it: the line all the same, at the planned speed.
        for answer in ( Candidate( coords=road[ :10 ] , seconds=900.0 , meters=length / 2 ) , ProviderError( "down" ) ):
            def failing( engine: Any , points: list , *rest: object , answer: Any = answer ) -> list[ Candidate ]:
                if engine.id != "valhalla-trace":
                    return west( engine , points , *rest )
                if isinstance( answer , Exception ):
                    raise answer
                return [ answer ]

            self.fetch.side_effect = failing
            with self.subTest( answer=answer ) , contextlib.redirect_stdout( io.StringIO() ):
                status , reply = self.check( line=line )
                self.assertEqual( status , 200 , reply )
                self.assertEqual( reply[ "engine" ] , "osrm" )
                [ route ] = reply[ "routes" ]
                self.assertAlmostEqual( route[ "meters" ] , length , delta=20 )
                self.assertAlmostEqual( route[ "seconds" ] , 1800 * length / 34000 , delta=2 )

    def test_lines_that_are_refused( self ) -> None:
        for line in ( "_" , "hello there" , polyline.encode( [ ( 40.0 , -83.0 ) ] ) , polyline.encode( [ ( 40.0 , -83.4 ) , ( 40.0 , -83.0 ) ] ) , polyline.encode( [ ( 95.0 , -83.0 ) , ( 40.0 , -83.4 ) ] ) ):
            with self.subTest( line ):
                self.assertEqual( self.check( line=line )[ 0 ] , 400 )
        self.fetch.assert_not_called()

    def test_stops_are_driven_through_in_order( self ) -> None:
        stops = [ { "lat": 40.1 , "lon": -83.1 } , { "lat": 40.2 , "lon": -83.2 } ]
        self.assertEqual( self.check( stops=stops )[ 0 ] , 200 )
        self.assertEqual( self.fetch.call_args[ 0 ][ 1 ] , [ ( 40.0 , -83.0 ) , ( 40.1 , -83.1 ) , ( 40.2 , -83.2 ) , ( 40.0 , -83.4 ) ] )
        # There and back is a drive only with somewhere to go.
        self.assertEqual( self.check( stops=stops , end=START )[ 0 ] , 200 )
        self.assertEqual( self.check( stops=[ START ] , end=START )[ 0 ] , 400 )
        self.assertEqual( self.check( stops=stops * 6 )[ 0 ] , 400 )

    def test_clouds_are_only_asked_for_when_forecast( self ) -> None:
        self.assertEqual( self.check( date="2001-09-22" )[ 1 ][ "clouds" ] , [] )
        self.clouds.assert_not_called()
        self.assertEqual( self.check( date="" )[ 1 ][ "clouds" ] , [ 50 ] * 24 )
        self.clouds.side_effect = outbound.FetchError( "down" )
        with contextlib.redirect_stdout( io.StringIO() ):
            status , reply = self.check( date="" )
        self.assertEqual( ( status , reply[ "clouds" ] ) , ( 200 , [] ) )

    def test_the_line_is_left_out_unless_asked_for( self ) -> None:
        route = self.check()[ 1 ][ "routes" ][ 0 ]
        self.assertEqual( ( route[ "line" ] , route[ "day_levels" ] , route[ "year_levels" ] ) , ( [] , [] , [] ) )
        self.assertEqual( { len( leg[ "year_levels" ] ) for leg in route[ "legs" ] } , { 0 } )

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

    def test_google_is_the_default_for_whoever_has_a_key( self ) -> None:
        provider_keys.set_user_key( self.store , self.owner.id , "google" , "g" * 20 )
        reply = self.call( "GET" , "/api/glare/services" , key=self.user_key )[ 1 ]
        self.assertEqual( reply[ "services" ][ 0 ][ "id" ] , "google" )
        self.assertEqual( self.check()[ 1 ][ "engine" ] , "google" )
        self.assertEqual( self.check( engine="osrm" )[ 1 ][ "engine" ] , "osrm" )
        self.assertEqual( self.call( "POST" , "/api/drives" , key=self.user_key , body=DRIVE )[ 1 ][ "engine" ] , "google" )


class Addresses( RoutesTestCase ):
    def setUp( self ) -> None:
        super().setUp()
        geocode._answers.clear()
        patcher = mock.patch.object( geocode , "NUMBER_EVERY_SECONDS" , 0 )
        patcher.start()
        self.addCleanup( patcher.stop )
        geocode._next_turn = 0.0

    def services( self , photon: object , nominatim: object ) -> mock.Mock:
        def answer( host: str , _target: str ) -> tuple[ str , str ]:
            reply = photon if host == geocode.ADDRESS_HOST else nominatim
            if isinstance( reply , Exception ):
                raise reply
            return json.dumps( reply ) , ""

        patcher = mock.patch.object( outbound , "fetch" , side_effect=answer )
        self.addCleanup( patcher.stop )
        return patcher.start()

    @staticmethod
    def asked( fetch: mock.Mock , host: str ) -> list[ dict ]:
        return [ parse_qs( urlsplit( call[ 0 ][ 1 ] ).query ) for call in fetch.call_args_list if call[ 0 ][ 0 ] == host ]

    def test_a_house_number_photon_misses( self ) -> None:
        photon = { "features": [
            { "properties": { "housenumber": "4521" , "street": "Summit Street" , "city": "Kansas City" } , "geometry": { "coordinates": [ -94.59 , 39.04 ] } } ,
            { "properties": { "name": "Oak Cafe" , "city": "Kansas City" } , "geometry": { "coordinates": [ -94.5801 , 39.0401 ] } } ,
        ] }
        nominatim = [
            { "name": "Oak Street" , "lat": "39.1" , "lon": "-94.5" , "address": { "road": "Oak Street" , "city": "Kansas City" } } ,
            { "name": "" , "lat": "39.04" , "lon": "-94.58" , "address": { "house_number": "4521" , "road": "Oak Street" , "city": "Kansas City" } } ,
            { "name": "Broken" , "lat": "x" , "lon": "0" } ,
        ]
        fetch = self.services( photon , nominatim )
        body = { "q": "4521 Oak St Apt 4, Kansas City" , "near": { "lat": 39.0997 , "lon": -94.5786 } }
        for _ in range( 2 ):
            status , reply = self.call( "POST" , "/api/glare/search" , key=self.user_key , body=body )
            self.assertEqual( status , 200 , reply )
            self.assertEqual( [ each[ "name" ] for each in reply[ "addresses" ] ] , [ "4521 Oak Street, Kansas City" , "4521 Summit Street, Kansas City" , "Oak Street, Kansas City" ] )
        self.assertEqual( fetch.call_count , 2 , "an answer is used again" )
        photon_query , nominatim_query = self.asked( fetch , geocode.ADDRESS_HOST )[ 0 ] , self.asked( fetch , geocode.NUMBER_HOST )[ 0 ]
        self.assertEqual( ( photon_query[ "lat" ] , photon_query[ "lon" ] ) , ( [ "39.1" ] , [ "-94.6" ] ) )
        self.assertEqual( nominatim_query[ "q" ] , [ "4521 Oak St, Kansas City" ] )
        self.assertEqual( nominatim_query[ "viewbox" ] , [ "-95.6,40.1,-93.6,38.1" ] )

    def test_a_name_photon_knows_goes_no_further( self ) -> None:
        fetch = self.services( { "features": [ { "properties": { "name": "Oak Cafe" } , "geometry": { "coordinates": [ 1 , 2 ] } } ] } , [] )
        self.assertEqual( [ each.name for each in geocode.addresses( "Oak Cafe" ) ] , [ "Oak Cafe" ] )
        self.assertEqual( self.asked( fetch , geocode.NUMBER_HOST ) , [] )

    def test_one_service_stands_in_for_the_other( self ) -> None:
        down = outbound.FetchError( "down" )
        jordan = [ { "name": "Jordan" , "lat": "31.2" , "lon": "36.9" , "address": { "country": "Jordan" } } ]
        for photon in ( down , { "features": [] } ):
            geocode._answers.clear()
            self.services( photon , jordan )
            self.assertEqual( [ each.name for each in geocode.addresses( "Jordan" ) ] , [ "Jordan" ] )
        geocode._answers.clear()
        self.services( { "features": [ { "properties": { "name": "Hall" } , "geometry": { "coordinates": [ 1 , 2 ] } } ] } , down )
        with contextlib.redirect_stdout( io.StringIO() ):
            self.assertEqual( [ each.name for each in geocode.addresses( "1 Hall Road" ) ] , [ "Hall" ] )
        geocode._answers.clear()
        self.services( down , down )
        with contextlib.redirect_stdout( io.StringIO() ):
            self.assertEqual( self.call( "POST" , "/api/glare/search" , key=self.user_key , body={ "q": "1 Hall Road" } )[ 0 ] , 409 )

    def test_google_is_asked_first_with_a_key( self ) -> None:
        provider_keys.set_user_key( self.store , self.owner.id , "google" , "g" * 20 )
        fetch = self.services( { "features": [ { "properties": { "name": "Hall" } , "geometry": { "coordinates": [ 1 , 2 ] } } ] } , [] )
        google = { "places": [
            { "displayName": { "text": "Union Terminal" } , "formattedAddress": "1301 Western Ave, Cincinnati" , "location": { "latitude": 39.1 , "longitude": -84.5 } } ,
            { "displayName": { "text": "1 Hall Rd" } , "formattedAddress": "1 Hall Rd, Dayton" , "location": { "latitude": 39.7 , "longitude": -84.2 } } ,
            { "displayName": { "text": "Broken" } } ,
        ] }
        near = { "lat": 39.0997 , "lon": -94.5786 }

        def names( words: str ) -> list[ str ]:
            status , reply = self.call( "POST" , "/api/glare/search" , key=self.user_key , body={ "q": words , "near": near } )
            self.assertEqual( status , 200 , reply )
            return [ each[ "name" ] for each in reply[ "addresses" ] ]

        with mock.patch.object( geocode , "request_json" , return_value=google ) as asked:
            self.assertEqual( names( "somewhere" ) , [ "Union Terminal, 1301 Western Ave, Cincinnati" , "1 Hall Rd, Dayton" ] )
        self.assertEqual( asked.call_args[ 1 ][ "headers" ][ "X-Goog-Api-Key" ] , "g" * 20 )
        self.assertEqual( asked.call_args[ 1 ][ "body" ][ "locationBias" ][ "circle" ][ "center" ] , { "latitude": 39.1 , "longitude": -94.6 } )
        fetch.assert_not_called()
        # The others stand in when it finds nothing or fails.
        for options in ( { "return_value": {} } , { "side_effect": ProviderError( "HTTP 403" ) } ):
            geocode._answers.clear()
            with mock.patch.object( geocode , "request_json" , **options ) , contextlib.redirect_stdout( io.StringIO() ):
                self.assertEqual( names( "elsewhere" ) , [ "Hall" ] )

    def test_a_unit_is_left_out( self ) -> None:
        for words , wanted in {
            "350 5th Ave Apt 4, New York": "350 5th Ave, New York" , "350 5th Ave, Suite 200B": "350 5th Ave" ,
            "350 5th Ave #4 New York": "350 5th Ave New York" , "12 Main St, Sault Ste Marie": "12 Main St, Sault Ste Marie" ,
            "12 Unity Road": "12 Unity Road" , "Unit 4": "Unit 4" , "12 Apt Street": "12 Apt Street" ,
        }.items():
            self.assertEqual( geocode.without_unit( words ) , wanted )

    def test_nominatim_is_asked_in_turns( self ) -> None:
        with mock.patch.object( geocode , "NUMBER_EVERY_SECONDS" , 3.0 ) , mock.patch.object( geocode.time , "sleep" ) as sleep:
            geocode._take_turn()
            geocode._take_turn()
            self.assertGreater( sleep.call_args[ 0 ][ 0 ] , 2.5 )
            with self.assertRaises( outbound.FetchError ):
                geocode._take_turn()

    def test_search( self ) -> None:
        def row( name: str , *spot: float ) -> dict:
            return { "properties": { "name": name , "housenumber": "1" , "street": "Main Street" , "city": "Columbus" , "state": "Ohio" } , "geometry": { "coordinates": spot } }

        answer = json.dumps( { "features": [ row( "Hall" , -83.0 , 40.0 ) , row( "Hall" , -83.1 , 40.1 ) , { "properties": None } ] } )
        fetch = self.services( json.loads( answer ) , [] )
        status , reply = self.call( "POST" , "/api/glare/search" , key=self.user_key , body={ "q": " 1  Main Street " } )
        self.assertEqual( status , 200 )
        self.assertEqual( reply[ "addresses" ] , [ { "name": "Hall, 1 Main Street, Columbus, Ohio" , "lat": 40.0 , "lon": -83.0 } ] )
        self.assertEqual( self.asked( fetch , geocode.ADDRESS_HOST )[ 0 ][ "q" ] , [ "1 Main Street" ] )
        self.assertEqual( self.call( "POST" , "/api/glare/search" , key=self.user_key , body={ "q": "ab" } )[ 0 ] , 400 )

    def test_the_time_zone_search_gets_a_rounded_point( self ) -> None:
        geocode._zones.clear()
        with mock.patch.object( outbound , "fetch" , return_value=( '{"timezone":"Europe/Paris"}' , "" ) ) as fetch:
            self.assertEqual( geocode.timezone_at( 48.85837 , 2.29448 ) , "Europe/Paris" )
            geocode.timezone_at( 48.86 , 2.31 )
        fetch.assert_called_once()
        self.assertIn( "latitude=48.9&longitude=2.3&" , fetch.call_args[ 0 ][ 1 ] )


    def test_the_cloud_forecast( self ) -> None:
        geocode._clouds.clear()
        hours = [ hour for hour in range( 24 ) if hour != 2 ]
        body = json.dumps( { "hourly": { "time": [ f"2026-03-08T{hour:02d}:00" for hour in hours ] , "cloud_cover": hours } } )
        with mock.patch.object( outbound , "fetch" , return_value=( body , "" ) ) as fetch:
            for _ in range( 2 ):
                found = geocode.clouds_on( 40.12345 , -83.0 , "2026-03-08" , "America/New_York" )
        self.assertEqual( found , [ 0 , 1 , 1 , *range( 3 , 24 ) ] )
        fetch.assert_called_once()
        self.assertIn( "latitude=40.1&" , fetch.call_args[ 0 ][ 1 ] )
        with mock.patch.object( outbound , "fetch" , return_value=( "{}" , "" ) ) , self.assertRaises( outbound.FetchError ):
            geocode.clouds_on( 1 , 2 , "2026-03-08" , "America/New_York" )


class UsedAddresses( RoutesTestCase ):
    def save( self , name: str , lat: float , key: str = "" ) -> tuple[ int , dict ]:
        return self.call( "POST" , "/api/addresses" , key=key or self.user_key , body={ "name": name , "lat": lat , "lon": 5.0 } )

    def names( self , key: str = "" ) -> list[ str ]:
        return [ each[ "name" ] for each in self.call( "GET" , "/api/addresses" , key=key or self.user_key )[ 1 ][ "addresses" ] ]

    def test_the_last_one_used_comes_first_and_none_twice( self ) -> None:
        for name , lat in ( ( "Home" , 1 ) , ( "Work" , 2 ) , ( "Home again" , 1.00001 ) ):
            self.assertEqual( self.save( name , lat )[ 0 ] , 201 )
        self.assertEqual( self.names() , [ "Home again" , "Work" ] )
        with mock.patch.object( addresses , "ADDRESSES_MOST" , 2 ):
            self.save( "Gym" , 3 )
        self.assertEqual( self.names() , [ "Gym" , "Home again" ] )
        self.assertEqual( self.save( "  " , 4 )[ 0 ] , 400 )

    def test_they_are_their_owners_alone( self ) -> None:
        theirs = addresses.save_address( self.store , self.user.id , "Theirs" , 1 , 2 )
        self.assertEqual( self.names( self.admin_key ) , [] )
        self.assertEqual( self.call( "POST" , f"/api/addresses/{theirs.id}/delete" , key=self.admin_key , body={} )[ 0 ] , 404 )
        self.assertEqual( len( addresses.list_addresses( self.store , self.user.id ) ) , 1 )
        mine = self.save( "Home" , 1 )[ 1 ]
        self.assertEqual( self.call( "POST" , f"/api/addresses/{mine[ 'id' ]}/delete" , key=self.user_key , body={} )[ 0 ] , 200 )
        self.assertEqual( self.names() , [] )


class DriveLinks( unittest.TestCase ):
    def test_only_a_screen_that_opens_things_by_id_has_them( self ) -> None:
        server = StaticServer( Path( __file__ ).resolve().parents[ 2 ] / "static" )
        for page , wanted in {
            "glare": True , "glare/aB3_-xyz12345678": True , "glare/x": False , "glare/aB3xyz12345678/more": False ,
            "today/aB3xyz12345678": False , "aB3xyz12345678": False , "glare/": False ,
        }.items():
            with self.subTest( page ):
                self.assertEqual( server.is_screen( page ) , wanted )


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

    def test_stops_are_kept_in_order( self ) -> None:
        stops = [ { "name": name , "lat": lat , "lon": 5.0 } for name , lat in ( ( "Gym" , 2.0 ) , ( "Bakery" , 1.0 ) ) ]
        self.assertEqual( self.call( "POST" , "/api/drives" , key=self.user_key , body={ **DRIVE , "stops": stops } )[ 0 ] , 201 )
        self.assertEqual( self.call( "GET" , "/api/drives" , key=self.user_key )[ 1 ][ "drives" ][ 0 ][ "stops" ] , stops )

    def test_the_drawn_line_is_kept( self ) -> None:
        line = polyline.encode( [ ( DRIVE[ side ][ "lat" ] , DRIVE[ side ][ "lon" ] ) for side in ( "start" , "end" ) ] )
        self.assertEqual( self.call( "POST" , "/api/drives" , key=self.user_key , body={ **DRIVE , "line": line } )[ 0 ] , 201 )
        [ ( key , record ) ] = self.store.all( BUCKET_DRIVES )
        self.assertEqual( self.call( "GET" , "/api/drives" , key=self.user_key )[ 1 ][ "drives" ][ 0 ][ "line" ] , line )
        # One saved before lines were kept.
        del record[ "line" ]
        self.store.put( BUCKET_DRIVES , key , record )
        self.assertEqual( self.call( "GET" , "/api/drives" , key=self.user_key )[ 1 ][ "drives" ][ 0 ][ "line" ] , "" )
        self.assertEqual( self.call( "POST" , "/api/drives" , key=self.user_key , body={ **DRIVE , "line": "_" } )[ 0 ] , 400 )

    def test_a_drive_saved_before_stops_has_none( self ) -> None:
        self.call( "POST" , "/api/drives" , key=self.user_key , body=DRIVE )
        [ ( key , record ) ] = self.store.all( BUCKET_DRIVES )
        del record[ "stops" ]
        self.store.put( BUCKET_DRIVES , key , record )
        self.assertEqual( self.call( "GET" , "/api/drives" , key=self.user_key )[ 1 ][ "drives" ][ 0 ][ "stops" ] , [] )

    def test_addresses_are_unreadable_on_disk( self ) -> None:
        self.call( "POST" , "/api/drives" , key=self.user_key , body=DRIVE )
        self.assertEqual( len( self.store.all( BUCKET_DRIVES ) ) , 1 )
        for path in self.cfg.app_dir.rglob( "*" ):
            if path.is_file():
                self.assertNotIn( b"2 Oak Avenue" , path.read_bytes() , path.name )


if __name__ == "__main__":
    unittest.main()
