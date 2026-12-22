"""Drives read from Google Maps links (app/core/google_maps.py). Nothing here
reaches the network."""
from __future__ import annotations

import contextlib
import io
from unittest import mock

from app.core import geocode , google_maps , outbound
from app.core.google_maps import LinkError
from app.roads import access as roads_access
from app.roads.providers import Candidate , ProviderError , polyline
from app.roads.providers.base import AVOID , Ask
from app.tests.route_support import RoutesTestCase

LONG = (
    "https://www.google.com/maps/dir/1+Main+St,+Columbus,+OH+43085/40.1,-83.1/Oak+Hall,+Dayton,+OH/@40.05,-83.2,1389m/data=!3m1!1e3!4m15!4m14"
    "!1m5!1m1!1s0x88:0x26!2m2!1d-83.0!2d40.0!1m0!1m5!1m1!1s0x88:0x4a!2m2!1d-83.4!2d40.2!3e0?entry=tts"
)
KML = """<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Trips</name>{}</Document></kml>"""
POINT = "<Placemark><name>{}</name><Point><coordinates> {},{},0 </coordinates></Point></Placemark>"
LINE = "<Placemark><name>Way</name><LineString><coordinates>-83,40,0 -83.1,40,0</coordinates></LineString></Placemark>"
MAP = "https://www.google.com/maps/d/u/0/edit?mid=1abcDEF_ghi-jklmnop&usp=sharing"


def folder( name: str , points: str , line: str = "" ) -> str:
    return f"<Folder><name>{name}</name>{line}{points}</Folder>"


def points( *names: str ) -> str:
    return "".join( POINT.format( name , -83 - index / 10 , 40 ) for index , name in enumerate( names ) )


class GoogleMaps( RoutesTestCase ):
    def fetches( self , answer: object ) -> mock.Mock:
        patcher = mock.patch.object( outbound , "fetch" , **( { "side_effect": answer } if isinstance( answer , Exception ) else { "return_value": ( answer , "" ) } ) )
        self.addCleanup( patcher.stop )
        return patcher.start()

    def ask( self , link: str ) -> tuple[ int , dict ]:
        return self.call( "POST" , "/api/glare/import" , key=self.user_key , body={ "link": link } )

    def test_directions_with_a_stop( self ) -> None:
        status , reply = self.ask( LONG )
        self.assertEqual( status , 200 , reply )
        self.assertEqual( reply[ "drives" ] , [ {
            "name": "" ,
            "start": { "name": "1 Main St, Columbus, OH 43085" , "lat": 40.0 , "lon": -83.0 } ,
            "stops": [ { "name": "40.10000 -83.10000" , "lat": 40.1 , "lon": -83.1 } ] ,
            "end": { "name": "Oak Hall, Dayton, OH" , "lat": 40.2 , "lon": -83.4 } ,
            "line": "" ,
            "engine": "" ,
            "line_problem": reply[ "drives" ][ 0 ][ "line_problem" ] ,
        } ] )
        self.assertIn( "no API key" , reply[ "drives" ][ 0 ][ "line_problem" ] )

    def test_directions_follow_the_route_google_gives( self ) -> None:
        roads = [ Candidate( coords=[ ( 40.0 , -83.0 ) , ( 40.1 , middle ) , ( 40.2 , -83.4 ) ] , seconds=60 , meters=100 ) for middle in ( -83.1 , -83.3 ) ]
        first , second = ( polyline.encode( each.coords ) for each in roads )
        access = roads_access.Access( keys={ "google": "google-key-000001" } , urls={} , timeout=5.0 )
        dragged = "https://www.google.com/maps/dir/A/B/data=!4m16!4m15!1m8!2m2!1d-83.0!2d40.0!3m4!1m2!1d-83.2!2d40.05!3s0x88:0x1!1m3!2m2!1d-83.4!2d40.2!2m1!1b1!3e0!5i"
        for link , line , ask in (
            ( LONG , first , Ask( now=True , halts=( 1 , ) ) ) ,
            ( dragged.replace( "!4m16!4m15" , "!4m18!4m17" ) + "1" , second , Ask( now=True , freeways=AVOID ) ) ,
            ( dragged.replace( "!4m16!4m15" , "!4m18!4m17" ) + "7" , first , Ask( now=True , freeways=AVOID ) ) ,
        ):
            with self.subTest( link ) , mock.patch.object( roads_access , "access_for" , return_value=access ) , mock.patch.object( roads_access , "drive" , return_value=roads ) as drive:
                status , reply = self.ask( link )
                self.assertEqual( status , 200 , reply )
                found = reply[ "drives" ][ 0 ]
                self.assertEqual( ( found[ "line" ] , found[ "engine" ] , found[ "line_problem" ] ) , ( line , "google" , "" ) )
                self.assertEqual( drive.call_args.args[ 2: ] , ( "google" , ask ) )
        with mock.patch.object( roads_access , "access_for" , return_value=access ) , mock.patch.object( roads_access , "drive" , side_effect=ProviderError( "HTTP 403: no" ) ) , contextlib.redirect_stdout( io.StringIO() ):
            status , reply = self.ask( LONG )
        self.assertEqual( ( status , reply[ "drives" ][ 0 ][ "line" ] , reply[ "drives" ][ 0 ][ "engine" ] ) , ( 200 , "" , "" ) )
        self.assertIn( "403" , reply[ "drives" ][ 0 ][ "line_problem" ] )

    def test_a_short_link_is_followed_once( self ) -> None:
        with mock.patch.object( outbound , "redirect" , return_value=LONG ) as redirect:
            self.assertEqual( len( google_maps.drives( "maps.app.goo.gl/abcDEF123?g_st=ic" )[ 0 ].places ) , 3 )
        redirect.assert_called_once_with( "maps.app.goo.gl" , "/abcDEF123" )
        for elsewhere in ( "" , "https://example.com/maps/dir/a/b" , "https://maps.app.goo.gl/again" ):
            with mock.patch.object( outbound , "redirect" , return_value=elsewhere ) , self.assertRaises( LinkError ):
                google_maps.drives( "https://maps.app.goo.gl/abcDEF123" )

    def test_a_dragged_route_keeps_its_points( self ) -> None:
        link = "https://www.google.com/maps/dir/A/B/data=!4m12!4m11!1m8!2m2!1d-83.0!2d40.0!3m4!1m2!1d-83.2!2d40.05!3s0x88:0x1!1m1!4e1!3e0"
        self.assertEqual( [ ( each.name , each.lat ) for each in google_maps.drives( link )[ 0 ].places ] , [ ( "A" , 40.0 ) , ( "40.05000 -83.20000" , 40.05 ) , ( "B" , None ) ] )

    def test_places_only_named_are_searched_for( self ) -> None:
        found = [ geocode.Address( name="Found" , lat=40.0 , lon=-83.0 , number="" ) ]
        for link in ( "https://www.google.com/maps/dir/?api=1&origin=Oak&destination=Elm&waypoints=Ash%7CFir" , "https://maps.google.com/?saddr=Oak&daddr=Ash+to:Fir+to:Elm" ):
            with mock.patch.object( geocode , "addresses" , return_value=found ):
                status , reply = self.ask( link )
            self.assertEqual( status , 200 , reply )
            drive = reply[ "drives" ][ 0 ]
            self.assertEqual( [ each[ "name" ] for each in ( drive[ "start" ] , *drive[ "stops" ] , drive[ "end" ] ) ] , [ "Oak" , "Ash" , "Fir" , "Elm" ] )
        with mock.patch.object( geocode , "addresses" , return_value=[] ):
            self.assertEqual( self.ask( "https://www.google.com/maps/dir/Oak/Elm" )[ 0 ] , 400 )

    def test_a_my_map_with_directions( self ) -> None:
        body = KML.format( folder( "Pins" , points( "P" , "Q" ) ) + folder( "Out" , points( "A" , "B" , "C" ) , LINE ) + folder( "Home" , points( "C" , "A" ) , LINE ) )
        fetch = self.fetches( body )
        status , reply = self.ask( MAP )
        self.assertEqual( status , 200 , reply )
        self.assertEqual( [ ( each[ "name" ] , each[ "start" ][ "name" ] , len( each[ "stops" ] ) , each[ "end" ][ "name" ] ) for each in reply[ "drives" ] ] , [ ( "Out" , "A" , 1 , "C" ) , ( "Home" , "C" , 0 , "A" ) ] )
        fetch.assert_called_once_with( "www.google.com" , "/maps/d/kml?mid=1abcDEF_ghi-jklmnop&forcekml=1" )

    def test_a_my_map_keeps_the_roads_it_draws( self ) -> None:
        def drawn( *spots: str ) -> str:
            return "<Placemark><LineString><coordinates>" + " ".join( spots ) + "</coordinates></LineString></Placemark>"

        def line( extra: str ) -> str:
            self.fetches( KML.format( folder( "Out" , points( "A" , "B" ) , extra ) ) )
            return self.ask( MAP )[ 1 ][ "drives" ][ 0 ][ "line" ]

        road = drawn( "-83,40,0" , "-83.05,40.01,0" , "-83.05,40.01,0" , "-83.1,40,0" )
        self.assertEqual( polyline.decode( line( road ) ) , [ ( 40.0 , -83.0 ) , ( 40.01 , -83.05 ) , ( 40.0 , -83.1 ) ] )
        for other in ( drawn( "-83.1,40" , "-83,40" ) , drawn( "-83,40" , "-83.2,40" ) , drawn( "-83,40" , "x,y" , "-83.1,40" ) , drawn( "-83,40" ) , drawn() , road + road ):
            with self.subTest( other ):
                self.assertEqual( line( other ) , "" )
        with mock.patch.object( google_maps , "LINE_POINTS_MOST" , 3 ):
            found = polyline.decode( line( drawn( *( f"{-83 - step / 100},40" for step in range( 11 ) ) ) ) )
        self.assertEqual( found , [ ( 40.0 , -83.0 ) , ( 40.0 , -83.05 ) , ( 40.0 , -83.1 ) ] )

    def test_a_my_map_without_directions( self ) -> None:
        self.fetches( KML.format( folder( "Pins" , points( "P" , "Q" ) ) ) )
        self.assertEqual( [ each.name for each in google_maps.drives( "https://drive.google.com/open?id=1abcDEF_ghi-jklmnop" ) ] , [ "Pins" ] )

    def test_maps_that_cannot_be_read( self ) -> None:
        entity = '<!DOCTYPE k [<!ENTITY a "aa">]>' + KML.format( "" )
        for answer in ( KML.format( "" ) , "<html>sign in" , entity , outbound.StatusError( "no" , 403 ) , outbound.StatusError( "away" , 302 , True ) ):
            with self.subTest( answer=answer ) , mock.patch.object( outbound , "fetch" , **( { "side_effect": answer } if isinstance( answer , Exception ) else { "return_value": ( answer , "" ) } ) ):
                self.assertEqual( self.ask( MAP )[ 0 ] , 400 )
        self.fetches( outbound.FetchError( "down" ) )
        with contextlib.redirect_stdout( io.StringIO() ):
            self.assertEqual( self.ask( MAP )[ 0 ] , 409 )

    def test_other_links_are_refused_unasked( self ) -> None:
        fetch = self.fetches( "" )
        for link in (
            "" , "hello" , "https://example.com/maps/dir/a/b" , "https://google.com.example.com/maps/dir/a/b" , "https://google.com@example.com/maps/dir/a/b" ,
            "https://www.google.com/maps/place/Oak" , "https://www.google.com/maps/dir//Oak" , "https://www.google.com/maps/d/edit" , "https://www.google.com/maps/d/edit?mid=a/../../b" ,
            "https://[bad/maps/dir/a/b" , "https://goo.gl/a/b/c" ,
        ):
            with self.subTest( link=link ):
                self.assertEqual( self.ask( link )[ 0 ] , 400 )
        fetch.assert_not_called()

    def test_too_many_stops( self ) -> None:
        self.assertEqual( self.ask( "https://www.google.com/maps/dir/" + "/".join( f"40.{index},-83" for index in range( 13 ) ) )[ 0 ] , 400 )
        self.assertEqual( self.ask( "https://www.google.com/maps/dir/" + "/".join( f"40.{index},-83" for index in range( 12 ) ) )[ 0 ] , 200 )
