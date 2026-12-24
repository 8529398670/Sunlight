"""The routing engines (app/roads), their keys (app/models/provider_keys.py)
and the Providers routes (app/routes/providers.py). No test reaches the
network: every engine's HTTP is mocked, and urlopen is made to fail."""
from __future__ import annotations

import json
import tempfile
import unittest
from dataclasses import fields
from pathlib import Path
from typing import Any
from unittest import mock

from app.core import db , encryption , outbound
from app.core.config import ProviderKeysSection
from app.models import provider_keys , sealed
from app.roads import access as roads_access
from app.roads.providers import ENGINES , Candidate , ProviderError , base , google , graphhopper , here , mapbox , ors , osrm , polyline , tomtom , valhalla
from app.roads.providers.base import AVOID , NEVER , Ask
from app.tests.route_support import RoutesTestCase

encode = polyline.encode
KEY_ONE = "abcd1234efgh5678"
KEY_TWO = "zyxw9876vuts5432"
POINTS = [ ( 39.9612 , -82.9988 ) , ( 40.2987 , -83.0680 ) ]


def access( keys: dict[ str , str ] | None = None , urls: dict[ str , str ] | None = None ) -> roads_access.Access:
    urls_all = { "valhalla": "https://valhalla.example" , "osrm": "https://osrm.example" , "ors": "https://ors.example" , "graphhopper": "https://graphhopper.com/api/1" }
    urls_all.update( urls or {} )
    return roads_access.Access( keys=keys or {} , urls=urls_all , timeout=5.0 )


class NoNetwork( unittest.TestCase ):
    def setUp( self ) -> None:
        patcher = mock.patch( "urllib.request.urlopen" , side_effect=AssertionError( "a test reached the network" ) )
        patcher.start()
        self.addCleanup( patcher.stop )
        base.clear_cache()
        self.addCleanup( base.clear_cache )


class Generic( NoNetwork ):
    def test_the_user_agent_is_the_generic_one( self ) -> None:
        self.assertEqual( base.USER_AGENT , outbound.USER_AGENT )
        seen: list[ Any ] = []

        class Reply:
            def __enter__( self ) -> "Reply":
                return self

            def __exit__( self , *error: Any ) -> None:
                return None

            def read( self ) -> bytes:
                return b"{}"

        def urlopen( request: Any , timeout: float = 0 ) -> Reply:
            seen.append( request )
            return Reply()

        with mock.patch( "urllib.request.urlopen" , urlopen ):
            base.request_json( "https://example.test/x" , body={ "a": 1 } )
        self.assertEqual( seen[ 0 ].get_header( "User-agent" ) , outbound.USER_AGENT )
        self.assertNotIn( "Planner" , seen[ 0 ].get_header( "User-agent" ) )

    def test_the_cache_key_holds_the_departure( self ) -> None:
        calls: list[ Ask ] = []

        def fetch( points: Any , ask: Ask , key: str , url: str , timeout: float ) -> list[ Candidate ]:
            calls.append( ask )
            return [ Candidate( coords=POINTS , seconds=60 , meters=900 ) ]

        engine = base.Engine( id="x" , name="X" , needs_key=False , url_key="" , signup_url="" , free_tier="" , fetch=fetch )
        for ask in ( Ask() , Ask() , Ask( depart="2026-07-01T13:30:00Z" ) , Ask( depart="2026-07-01T13:30:00Z" ) , Ask( depart="2026-07-01T14:00:00Z" ) ):
            base.cached_fetch( engine , POINTS , ask , "" , "" , 5.0 )
        self.assertEqual( [ ask.depart for ask in calls ] , [ "" , "2026-07-01T13:30:00Z" , "2026-07-01T14:00:00Z" ] )

    def test_there_are_exactly_these_engines( self ) -> None:
        self.assertEqual( list( ENGINES ) , [ "valhalla" , "osrm" , "ors" , "graphhopper" , "tomtom" , "here" , "mapbox" , "google" ] )


class PlainAskAvoidsNothing( NoNetwork ):
    """Ask() is the fastest route: no engine is told to avoid anything."""

    def sent( self , module: Any , key: str = KEY_ONE , url: str = "https://engine.example" ) -> tuple[ str , Any ]:
        captured: dict[ str , Any ] = {}

        def request_json( address: str , body: Any = None , headers: Any = None , timeout: float = 0 ) -> Any:
            captured[ "url" ] , captured[ "body" ] = address , body
            return {}

        with mock.patch.object( module , "request_json" , request_json ):
            try:
                module.fetch( POINTS , Ask() , key , url , 5.0 )
            except ProviderError:
                pass
        return captured[ "url" ] , captured[ "body" ]

    def test_valhalla( self ) -> None:
        _ , body = self.sent( valhalla )
        auto = body[ "costing_options" ][ "auto" ]
        self.assertNotIn( "use_highways" , auto )
        self.assertNotIn( "exclude_unpaved" , auto )
        self.assertEqual( auto[ "use_tracks" ] , 0.5 )

    def test_osrm( self ) -> None:
        address , _ = self.sent( osrm )
        self.assertNotIn( "exclude" , address )

    def test_ors( self ) -> None:
        _ , body = self.sent( ors )
        self.assertNotIn( "options" , body )

    def test_ors_is_asked_for_geojson( self ) -> None:
        seen: dict = {}

        def request_json( url: str , * , body: Any = None , headers: dict | None = None , timeout: float = 0 ) -> Any:
            seen.update( headers or {} )
            return {}

        with mock.patch.object( ors , "request_json" , request_json ) , self.assertRaises( ProviderError ):
            ors.fetch( [ ( 39.96 , -83.0 ) , ( 40.3 , -83.07 ) ] , base.Ask() , KEY_ONE , "https://ors.example" , 5.0 )
        self.assertEqual( seen[ "Accept" ] , "application/geo+json" )

    def test_graphhopper( self ) -> None:
        _ , body = self.sent( graphhopper , url="https://graphhopper.com/api/1" )
        self.assertNotIn( "custom_model" , body )

    def test_tomtom( self ) -> None:
        address , _ = self.sent( tomtom )
        self.assertNotIn( "avoid=" , address )

    def test_here( self ) -> None:
        address , _ = self.sent( here )
        self.assertNotIn( "avoid" , address )

    def test_mapbox( self ) -> None:
        address , _ = self.sent( mapbox )
        self.assertNotIn( "exclude" , address )

    def test_google( self ) -> None:
        _ , body = self.sent( google )
        self.assertNotIn( "routeModifiers" , body )

    def test_an_avoid_still_reaches_an_engine_that_is_asked( self ) -> None:
        captured: dict[ str , Any ] = {}

        def request_json( address: str , body: Any = None , headers: Any = None , timeout: float = 0 ) -> Any:
            captured[ "body" ] = body
            return {}

        with mock.patch.object( google , "request_json" , request_json ):
            try:
                google.fetch( POINTS , Ask( freeways=NEVER , tracks=AVOID ) , KEY_ONE , "" , 5.0 )
            except ProviderError:
                pass
        self.assertEqual( captured[ "body" ][ "routeModifiers" ] , { "avoidHighways": True } )


class OSRM( NoNetwork ):
    LINE = [ ( 39.96 , -82.99 ) , ( 40.0 , -83.0 ) , ( 40.1 , -83.02 ) , ( 40.29 , -83.06 ) ]

    def answer( self , legs: list[ dict ] , line: list[ tuple[ float , float ] ] | None = None ) -> dict:
        return { "code": "Ok" , "routes": [ { "geometry": encode( line or self.LINE , 6 ) , "duration": 100.0 , "distance": 5000.0 , "legs": legs } ] }

    def fetch( self , answer: dict ) -> tuple[ list[ Candidate ] , str ]:
        captured: dict[ str , str ] = {}

        def request_json( address: str , body: Any = None , headers: Any = None , timeout: float = 0 ) -> Any:
            captured[ "url" ] = address
            return answer

        with mock.patch.object( osrm , "request_json" , request_json ):
            found = osrm.fetch( POINTS , Ask() , "" , "https://osrm.example" , 5.0 )
        return found , captured[ "url" ]

    def test_the_request_asks_for_durations( self ) -> None:
        _ , address = self.fetch( self.answer( [ { "annotation": { "duration": [ 10 , 20 , 70 ] } } ] ) )
        self.assertIn( "annotations=duration" , address )

    def test_times_run_along_the_line( self ) -> None:
        found , _ = self.fetch( self.answer( [ { "annotation": { "duration": [ 10 , 20.5 , 69.5 ] } } ] ) )
        self.assertEqual( found[ 0 ].times , [ 0.0 , 10.0 , 30.5 , 100.0 ] )
        self.assertEqual( len( found[ 0 ].times ) , len( found[ 0 ].coords ) )
        self.assertEqual( found[ 0 ].seconds , 100.0 )

    def test_legs_are_added_up( self ) -> None:
        legs = [ { "annotation": { "duration": [ 10 , 20 ] } } , { "annotation": { "duration": [ 70 ] } } ]
        found , _ = self.fetch( self.answer( legs ) )
        self.assertEqual( found[ 0 ].times , [ 0.0 , 10.0 , 30.0 , 100.0 ] )

    def test_a_count_that_does_not_match_gives_none( self ) -> None:
        found , _ = self.fetch( self.answer( [ { "annotation": { "duration": [ 10 , 90 ] } } ] ) )
        self.assertIsNone( found[ 0 ].times )
        self.assertEqual( len( found[ 0 ].coords ) , 4 )

    def test_the_steps_name_the_roads( self ) -> None:
        steps = [
            { "name": "High Street" , "ref": "US 23; SR 3" , "geometry": encode( self.LINE[ :3 ] , 6 ) , "maneuver": { "type": "depart" } } ,
            { "name": "" , "geometry": encode( self.LINE[ 2: ] , 6 ) , "maneuver": { "type": "turn" } } ,
            { "name": "" , "geometry": encode( [ self.LINE[ -1 ] ] * 2 , 6 ) , "maneuver": { "type": "arrive" } } ,
        ]
        found , address = self.fetch( self.answer( [ { "steps": steps } ] ) )
        self.assertIn( "steps=true" , address )
        self.assertEqual( found[ 0 ].roads , [ "High Street (US 23)" , "High Street (US 23)" , "" ] )
        self.assertIsNone( self.fetch( self.answer( [ { "steps": steps[ :1 ] } ] ) )[ 0 ][ 0 ].roads )

    def test_no_annotation_gives_none( self ) -> None:
        found , _ = self.fetch( self.answer( [ { } ] ) )
        self.assertIsNone( found[ 0 ].times )


class Valhalla( NoNetwork ):
    def test_the_maneuvers_name_the_roads( self ) -> None:
        line = [ ( 39.96 , -82.99 ) , ( 40.0 , -83.0 ) , ( 40.1 , -83.02 ) , ( 40.29 , -83.06 ) ]
        maneuvers = [ { "street_names": [ "Broad Street" , "US 40" ] , "begin_shape_index": 0 , "end_shape_index": 2 } , { "begin_shape_index": 2 , "end_shape_index": 3 } , { "begin_shape_index": 3 , "end_shape_index": 3 } ]
        answer = { "trip": { "summary": { "time": 100 , "length": 5 } , "legs": [ { "shape": encode( line , 6 ) , "maneuvers": maneuvers } ] } }
        with mock.patch.object( valhalla , "request_json" , return_value=answer ):
            found = valhalla.fetch( POINTS , Ask() , "" , "https://valhalla.example" , 5.0 )
        self.assertEqual( found[ 0 ].roads , [ "Broad Street" , "Broad Street" , "" ] )

    def test_valhalla_times_the_roads_under_a_line( self ) -> None:
        line = [ ( 39.96 , -83.0 ) , ( 39.97 , -83.0 ) , ( 39.98 , -83.0 ) , ( 39.98 , -82.98 ) ]
        legs = [
            { "shape": encode( line[ :3 ] , 6 ) , "maneuvers": [ { "street_names": [ "High Street" ] , "time": 60 , "begin_shape_index": 0 , "end_shape_index": 2 } , { "time": 0 , "begin_shape_index": 2 , "end_shape_index": 2 } ] } ,
            { "shape": encode( line[ 2: ] , 6 ) , "maneuvers": [ { "time": 30 , "begin_shape_index": 0 , "end_shape_index": 1 } ] } ,
        ]
        with mock.patch.object( valhalla , "request_json" , return_value={ "trip": { "legs": legs , "summary": { "length": 3.9 , "time": 90 } } } ):
            [ found ] = valhalla.trace( line , Ask() , "" , "https://valhalla.example" , 5.0 )
        self.assertEqual( ( found.coords , found.times , found.seconds , found.meters ) , ( line , [ 0.0 , 30.0 , 60.0 , 90.0 ] , 90.0 , 3900.0 ) )
        self.assertEqual( found.roads , [ "High Street" , "High Street" , "" ] )
        with mock.patch.object( valhalla , "request_json" , return_value={} ) , self.assertRaises( ProviderError ):
            valhalla.trace( line , Ask() , "" , "https://valhalla.example" , 5.0 )


class Google( NoNetwork ):
    STEP_ONE = [ ( 39.96 , -83.0 ) , ( 39.97 , -83.0 ) , ( 39.98 , -83.0 ) ]
    STEP_TWO = [ ( 39.98 , -83.0 ) , ( 39.98 , -82.98 ) ]

    def step( self , line: list[ tuple[ float , float ] ] , seconds: str | None ) -> dict:
        step: dict = { "polyline": { "encodedPolyline": encode( line , 5 ) } }
        if seconds is not None:
            step[ "staticDuration" ] = seconds
        return step

    def route( self , steps: list[ dict ] , duration: str = "300s" ) -> dict:
        overview = self.STEP_ONE + self.STEP_TWO[ 1: ]
        return { "duration": duration , "distanceMeters": 4000 , "polyline": { "encodedPolyline": encode( overview , 5 ) } , "legs": [ { "steps": steps } ] }

    def fetch( self , routes: list[ dict ] , ask: Ask | None = None ) -> tuple[ list[ Candidate ] , dict , dict ]:
        captured: dict[ str , Any ] = {}

        def request_json( address: str , body: Any = None , headers: Any = None , timeout: float = 0 ) -> Any:
            captured[ "body" ] , captured[ "headers" ] = body , headers
            return { "routes": routes }

        with mock.patch.object( google , "request_json" , request_json ):
            found = google.fetch( POINTS , ask or Ask() , KEY_ONE , "" , 5.0 )
        return found , captured[ "body" ] , captured[ "headers" ]

    def test_the_field_mask_asks_for_the_steps( self ) -> None:
        _ , _ , headers = self.fetch( [ self.route( [] ) ] )
        mask = headers[ "X-Goog-FieldMask" ].split( "," )
        for name in ( "routes.legs.steps.staticDuration" , "routes.legs.steps.polyline.encodedPolyline" , "routes.duration" , "routes.polyline.encodedPolyline" ):
            self.assertIn( name , mask )

    def test_coords_and_times_come_from_the_steps( self ) -> None:
        steps = [ self.step( self.STEP_ONE , "100s" ) , self.step( self.STEP_TWO , "100s" ) ]
        found , _ , _ = self.fetch( [ self.route( steps , "300s" ) ] )
        candidate = found[ 0 ]
        self.assertEqual( len( candidate.coords ) , 4 )
        self.assertEqual( candidate.coords[ 2 ] , ( 39.98 , -83.0 ) )
        self.assertEqual( len( candidate.times ) , len( candidate.coords ) )
        self.assertEqual( candidate.times[ 0 ] , 0 )
        # Scaled up from the steps' 200 s to the route's 300 s.
        self.assertEqual( candidate.times[ -1 ] , 300.0 )
        self.assertEqual( candidate.times[ 2 ] , 150.0 )
        # The first step's middle point is halfway along it, by distance.
        self.assertAlmostEqual( candidate.times[ 1 ] , 75.0 , places=1 )
        self.assertEqual( candidate.times , sorted( candidate.times ) )
        self.assertEqual( candidate.seconds , 300.0 )

    def test_a_step_without_its_line_or_duration_keeps_the_overview( self ) -> None:
        for steps in (
            [ self.step( self.STEP_ONE , "100s" ) , self.step( self.STEP_TWO , None ) ] ,
            [ self.step( self.STEP_ONE , "100s" ) , { "staticDuration": "100s" } ] ,
            [] ,
        ):
            found , _ , _ = self.fetch( [ self.route( steps ) ] )
            self.assertIsNone( found[ 0 ].times )
            self.assertEqual( found[ 0 ].coords , polyline.decode( encode( self.STEP_ONE + self.STEP_TWO[ 1: ] , 5 ) , 5 ) )

    def test_the_instructions_name_the_roads( self ) -> None:
        steps = [ self.step( self.STEP_ONE , "100s" ) , self.step( self.STEP_TWO , "100s" ) ]
        steps[ 0 ][ "navigationInstruction" ] = { "instructions": "Head north on N High St toward E Gay St" }
        steps[ 1 ][ "navigationInstruction" ] = { "instructions": "Turn right onto E Broad St\nDestination will be on the left" }
        self.assertEqual( self.fetch( [ self.route( steps ) ] )[ 0 ][ 0 ].roads , [ "N High St" , "N High St" , "E Broad St" ] )
        for words in ( "Take exit 9 toward Dayton" , "Destination will be on the right" , "" ):
            self.assertEqual( google._road( { "navigationInstruction": { "instructions": words } } ) , "" )

    def test_plain_asks_are_traffic_unaware( self ) -> None:
        _ , body , _ = self.fetch( [ self.route( [] ) ] )
        self.assertEqual( body[ "routingPreference" ] , "TRAFFIC_UNAWARE" )
        self.assertNotIn( "departureTime" , body )

    def test_a_departure_makes_it_traffic_aware( self ) -> None:
        _ , body , _ = self.fetch( [ self.route( [] ) ] , Ask( depart="2026-07-01T13:30:00Z" ) )
        self.assertEqual( body[ "routingPreference" ] , "TRAFFIC_AWARE" )
        self.assertEqual( body[ "departureTime" ] , "2026-07-01T13:30:00Z" )

    def test_nothing_back_is_an_error( self ) -> None:
        with self.assertRaises( ProviderError ):
            self.fetch( [] )


class Usable( unittest.TestCase ):
    def test_google_is_the_default_with_a_key_and_osrm_without( self ) -> None:
        self.assertEqual( access( { "google": KEY_ONE } ).default() , "google" )
        self.assertEqual( access( { "ors": KEY_ONE } ).default() , "osrm" )
        self.assertTrue( access().usable( "osrm" ) )
        self.assertFalse( ENGINES[ "osrm" ].needs_key )

    def test_free_engines_come_first( self ) -> None:
        ready = access( { "ors": KEY_ONE , "google": KEY_ONE } ).usable_ids()
        self.assertEqual( ready[ :2 ] , [ "valhalla" , "osrm" ] )
        self.assertEqual( set( ready ) , { "valhalla" , "osrm" , "ors" , "google" } )

    def test_an_empty_address_switches_an_engine_off( self ) -> None:
        self.assertNotIn( "osrm" , access( urls={ "osrm": "" } ).usable_ids() )
        self.assertIn( "providers.osrm_url" , access( urls={ "osrm": "" } ).why_not( "osrm" ) )

    def test_a_keyed_engine_says_why_it_is_not_usable( self ) -> None:
        self.assertIn( "no API key" , access().why_not( "google" ) )
        self.assertEqual( access( { "google": KEY_ONE } ).why_not( "google" ) , "" )
        owned = roads_access.Access( keys={} , urls={} , timeout=5.0 , own_required=frozenset( { "google" } ) )
        self.assertIn( "your own API key" , owned.why_not( "google" ) )

    def test_the_keys_are_not_in_the_repr( self ) -> None:
        self.assertNotIn( KEY_ONE , repr( access( { "ors": KEY_ONE } ) ) )

    def test_drive_asks_the_default_unless_told_otherwise( self ) -> None:
        good = Candidate( coords=POINTS , seconds=60 , meters=900 )
        asked: list[ str ] = []

        def cached_fetch( engine: Any , points: Any , ask: Ask , key: str , url: str , timeout: float ) -> list[ Candidate ]:
            asked.append( engine.id )
            return [ good ]

        with mock.patch.object( roads_access , "cached_fetch" , cached_fetch ):
            self.assertEqual( roads_access.drive( access() , POINTS ) , [ good ] )
            roads_access.drive( access( { "google": KEY_ONE } ) , POINTS )
            roads_access.drive( access( { "google": KEY_ONE } ) , POINTS , "osrm" )
            with self.assertRaises( ProviderError ):
                roads_access.drive( access() , POINTS , "google" )
            with self.assertRaises( ProviderError ):
                roads_access.drive( access() , POINTS[ :1 ] )
            with self.assertRaises( ProviderError ):
                roads_access.drive( access() , POINTS , "nope" )
        self.assertEqual( asked , [ "osrm" , "google" , "osrm" ] )


class Policy( unittest.TestCase ):
    def test_own_keys_win_and_the_policy_gates_the_shared_one( self ) -> None:
        shared = { "ors": KEY_ONE , "google": KEY_ONE }
        own = { "google": KEY_TWO }
        keys , origin = provider_keys.effective( shared , own , { "ors": "own" , "google": "shared" } , False )
        self.assertEqual( keys , { "google": KEY_TWO } )
        self.assertEqual( origin , { "google": "yours" } )
        keys , origin = provider_keys.effective( shared , {} , { "ors": "own" , "google": "shared" } , False )
        self.assertEqual( keys , { "google": KEY_ONE } )
        self.assertEqual( origin , { "google": "shared" } )

    def test_the_owner_always_has_the_shared_keys( self ) -> None:
        keys , _ = provider_keys.effective( { "ors": KEY_ONE } , {} , { "ors": "own" } , True )
        self.assertEqual( keys , { "ors": KEY_ONE } )

    def test_every_keyed_engine_has_a_config_field( self ) -> None:
        self.assertEqual( { item.name for item in fields( ProviderKeysSection ) } , { engine_id for engine_id , engine in ENGINES.items() if engine.needs_key } )


class Sealed( unittest.TestCase ):
    def setUp( self ) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup( directory.cleanup )
        self.path = Path( directory.name ) / "app.db"
        self.key = encryption.generate_key_hex()

    def test_a_user_key_is_sealed_in_the_record( self ) -> None:
        store = db.open_store( self.path , self.key , False )
        store.put( db.BUCKET_USERS , 1 , { "name": "owner" } )
        self.assertTrue( provider_keys.set_user_key( store , 1 , "ors" , KEY_ONE ) )
        record = store.get( db.BUCKET_USERS , 1 )
        self.assertNotIn( KEY_ONE , json.dumps( record ) )
        self.assertEqual( provider_keys.get_user_keys( store , 1 ) , { "ors": KEY_ONE } )
        self.assertEqual( provider_keys.hint( KEY_ONE ) , "…" + KEY_ONE[ -4: ] )
        self.assertNotIn( KEY_ONE , provider_keys.hint( KEY_ONE ) )
        self.assertTrue( provider_keys.delete_user_key( store , 1 , "ors" ) )
        self.assertEqual( provider_keys.get_user_keys( store , 1 ) , {} )

    def test_the_sealed_fields_are_registered_for_rotation( self ) -> None:
        for engine_id in ENGINES:
            self.assertEqual( sealed.SEALED_FIELDS[ db.BUCKET_USERS ][ provider_keys.FIELD_PREFIX + engine_id ] , encryption.PURPOSE_PROVIDERS )
            self.assertEqual( sealed.SEALED_FIELDS[ db.BUCKET_META ][ provider_keys.FIELD_PREFIX + engine_id ] , encryption.PURPOSE_PROVIDERS )

    def test_a_rotation_re_seals_user_and_shared_keys( self ) -> None:
        store = db.open_store( self.path , self.key , False )
        store.put( db.BUCKET_USERS , 1 , { "name": "owner" } )
        provider_keys.set_user_key( store , 1 , "ors" , KEY_ONE )
        provider_keys.set_key( store , "google" , KEY_TWO )
        before = store.get( db.BUCKET_USERS , 1 )[ provider_keys.FIELD_PREFIX + "ors" ]
        new_key = encryption.generate_key_hex()
        db.rekey( self.path , self.key , new_key , False , sealed.rekey_record( self.key , new_key ) )
        again = db.open_store( self.path , new_key , False )
        self.assertNotEqual( again.get( db.BUCKET_USERS , 1 )[ provider_keys.FIELD_PREFIX + "ors" ] , before )
        self.assertEqual( provider_keys.get_user_keys( again , 1 ) , { "ors": KEY_ONE } )
        self.assertEqual( provider_keys.get_all( again ) , { "google": KEY_TWO } )


class Routes( RoutesTestCase ):
    def setUp( self ) -> None:
        super().setUp()
        base.clear_cache()
        self.addCleanup( base.clear_cache )
        patcher = mock.patch( "urllib.request.urlopen" , side_effect=AssertionError( "a test reached the network" ) )
        patcher.start()
        self.addCleanup( patcher.stop )

    def post( self , cookie: str , path: str , **body: Any ) -> tuple[ int , Any ]:
        return self.call( "POST" , path , cookie=cookie , body={ **body , "csrf_token": self.csrf( cookie ) } )

    def rows( self , cookie: str ) -> dict[ str , dict ]:
        status , reply = self.call( "GET" , "/api/providers" , cookie=cookie )
        self.assertEqual( status , 200 , reply )
        return { row[ "id" ]: row for row in reply[ "engines" ] }

    def test_osrm_is_listed_ready_and_the_default_without_a_google_key( self ) -> None:
        rows = self.rows( self.user_cookie )
        self.assertEqual( list( rows ) , list( ENGINES ) )
        self.assertTrue( rows[ "osrm" ][ "usable" ] )
        self.assertTrue( rows[ "osrm" ][ "default" ] )
        self.assertFalse( rows[ "google" ][ "usable" ] )
        self.assertIn( "no API key" , rows[ "google" ][ "why_not" ] )
        self.post( self.user_cookie , "/api/providers/google/key" , key=KEY_ONE )
        rows = self.rows( self.user_cookie )
        self.assertEqual( [ engine_id for engine_id , row in rows.items() if row[ "default" ] ] , [ "google" ] )

    def test_a_key_is_kept_sealed_and_never_sent_back( self ) -> None:
        status , reply = self.post( self.user_cookie , "/api/providers/ors/key" , key=KEY_ONE )
        self.assertEqual( status , 200 , reply )
        row = { engine[ "id" ]: engine for engine in reply[ "engines" ] }[ "ors" ]
        self.assertTrue( row[ "key_set" ] )
        self.assertTrue( row[ "usable" ] )
        self.assertEqual( row[ "using" ] , "yours" )
        self.assertEqual( row[ "key_hint" ] , provider_keys.hint( KEY_ONE ) )
        self.assertNotIn( KEY_ONE , json.dumps( reply ) )
        self.assertNotIn( KEY_ONE , self.call( "GET" , "/api/providers" , cookie=self.user_cookie )[ 1 ].__repr__() )
        self.assertNotIn( KEY_ONE , self.call( "GET" , "/api/me" , cookie=self.user_cookie )[ 1 ].__repr__() )
        raw = json.dumps( self.store.get( db.BUCKET_USERS , self.user.id ) )
        self.assertNotIn( KEY_ONE , raw )
        # Another account of the same instance does not have it.
        self.assertFalse( self.rows( self.admin_cookie )[ "ors" ][ "key_set" ] )

    def test_a_key_must_look_like_one( self ) -> None:
        self.assertEqual( self.post( self.user_cookie , "/api/providers/ors/key" , key="short" )[ 0 ] , 400 )
        self.assertEqual( self.post( self.user_cookie , "/api/providers/ors/key" , key="has a space in it" )[ 0 ] , 400 )
        self.assertEqual( self.post( self.user_cookie , "/api/providers/nope/key" , key=KEY_ONE )[ 0 ] , 400 )

    def test_removing_a_key( self ) -> None:
        self.post( self.user_cookie , "/api/providers/ors/key" , key=KEY_ONE )
        status , reply = self.post( self.user_cookie , "/api/providers/ors/key/delete" )
        self.assertEqual( status , 200 , reply )
        self.assertFalse( self.rows( self.user_cookie )[ "ors" ][ "key_set" ] )
        self.assertEqual( self.post( self.user_cookie , "/api/providers/ors/key/delete" )[ 0 ] , 404 )

    def test_a_key_may_not_set_a_key( self ) -> None:
        status , _ = self.call( "POST" , "/api/providers/ors/key" , key=self.user_key , body={ "key": KEY_ONE } )
        self.assertIn( status , ( 401 , 403 , 404 ) )
        self.assertFalse( self.rows( self.user_cookie )[ "ors" ][ "key_set" ] )

    def test_a_non_owner_cannot_set_shared_keys_or_the_policy( self ) -> None:
        for cookie in ( self.user_cookie , self.admin_cookie , self.instance_admin_cookie ):
            self.assertEqual( self.post( cookie , "/api/owner/providers/ors/key" , key=KEY_ONE )[ 0 ] , 404 )
            self.assertEqual( self.post( cookie , "/api/owner/providers/policy" , engines={ "ors": "own" } )[ 0 ] , 404 )
            self.assertEqual( self.post( cookie , "/api/owner/providers/ors/key/delete" )[ 0 ] , 404 )
            self.assertEqual( self.post( cookie , "/api/owner/providers/copy-mine" )[ 0 ] , 404 )
            self.assertEqual( self.call( "GET" , "/api/owner/providers" , cookie=cookie )[ 0 ] , 404 )
        self.assertEqual( self.call( "POST" , "/api/owner/providers/ors/key" , key=self.admin_key , body={ "key": KEY_ONE } )[ 0 ] , 404 )
        self.assertEqual( provider_keys.get_all( self.control , self.holder.get().file ) , {} )

    def test_the_owner_shares_a_key_through_config_yaml( self ) -> None:
        status , reply = self.post( self.owner_cookie , "/api/owner/providers/ors/key" , key=KEY_ONE )
        self.assertEqual( status , 200 , reply )
        self.assertNotIn( KEY_ONE , json.dumps( reply ) )
        shared = { row[ "id" ]: row for row in reply[ "engines" ] }
        self.assertTrue( shared[ "ors" ][ "key_set" ] )
        self.assertNotIn( "osrm" , shared )
        self.assertIn( KEY_ONE , self.path.read_text( encoding="utf-8" ) )
        self.assertEqual( provider_keys.get_all( self.control , self.holder.get().file ) , { "ors": KEY_ONE } )
        # Everyone can use it, and nobody is shown it.
        row = self.rows( self.user_cookie )[ "ors" ]
        self.assertEqual( ( row[ "usable" ] , row[ "using" ] , row[ "key_set" ] , row[ "shared_key_set" ] ) , ( True , "shared" , False , True ) )
        self.assertNotIn( KEY_ONE , json.dumps( self.call( "GET" , "/api/providers" , cookie=self.user_cookie )[ 1 ] ) )
        # The Settings screen never shows the section either.
        status , settings = self.call( "GET" , "/api/owner/settings" , cookie=self.owner_cookie )
        self.assertEqual( status , 200 )
        self.assertNotIn( KEY_ONE , json.dumps( settings ) )
        names = [ section[ "name" ] for section in settings[ "sections" ] ]
        self.assertIn( "providers" , names )
        self.assertNotIn( "provider_keys" , names )

    def test_the_policy_decides_who_may_use_the_shared_key( self ) -> None:
        self.post( self.owner_cookie , "/api/owner/providers/ors/key" , key=KEY_ONE )
        status , reply = self.post( self.owner_cookie , "/api/owner/providers/policy" , engines={ "ors": "own" } )
        self.assertEqual( status , 200 , reply )
        self.assertEqual( { row[ "id" ]: row[ "policy" ] for row in reply[ "engines" ] }[ "ors" ] , "own" )
        row = self.rows( self.user_cookie )[ "ors" ]
        self.assertEqual( ( row[ "usable" ] , row[ "using" ] ) , ( False , "none" ) )
        self.assertIn( "your own API key" , row[ "why_not" ] )
        # The owner keeps using it, and the user's own key works again.
        self.assertTrue( self.rows( self.owner_cookie )[ "ors" ][ "usable" ] )
        self.post( self.user_cookie , "/api/providers/ors/key" , key=KEY_TWO )
        self.assertEqual( self.rows( self.user_cookie )[ "ors" ][ "using" ] , "yours" )
        self.assertEqual( self.post( self.owner_cookie , "/api/owner/providers/policy" , engines={ "nope": "own" } )[ 0 ] , 400 )
        self.assertEqual( self.post( self.owner_cookie , "/api/owner/providers/policy" , engines={ "ors": "maybe" } )[ 0 ] , 400 )

    def test_the_owner_removes_a_shared_key( self ) -> None:
        self.post( self.owner_cookie , "/api/owner/providers/ors/key" , key=KEY_ONE )
        status , _ = self.post( self.owner_cookie , "/api/owner/providers/ors/key/delete" )
        self.assertEqual( status , 200 )
        self.assertNotIn( KEY_ONE , self.path.read_text( encoding="utf-8" ) )
        self.assertEqual( self.post( self.owner_cookie , "/api/owner/providers/ors/key/delete" )[ 0 ] , 404 )

    def test_a_shared_key_goes_to_the_database_when_config_cannot_be_written( self ) -> None:
        from app.core.config import ConfigError

        with mock.patch( "app.core.config_live.Holder.set_secret_values" , side_effect=ConfigError( "read only" ) ):
            status , reply = self.post( self.owner_cookie , "/api/owner/providers/google/key" , key=KEY_ONE )
        self.assertEqual( status , 200 , reply )
        self.assertNotIn( KEY_ONE , json.dumps( self.control.get( db.BUCKET_META , provider_keys.META_KEY ) ) )
        self.assertEqual( provider_keys.get_all( self.control , self.holder.get().file ) , { "google": KEY_ONE } )

    def test_the_test_button_drives_columbus_to_delaware( self ) -> None:
        seen: dict[ str , Any ] = {}

        def request_json( address: str , body: Any = None , headers: Any = None , timeout: float = 0 ) -> Any:
            seen[ "url" ] = address
            return { "code": "Ok" , "routes": [ { "geometry": encode( POINTS , 6 ) , "duration": 1500.0 , "distance": 40000.0 , "legs": [ { "annotation": { "duration": [ 1500 ] } } ] } ] }

        with mock.patch.object( osrm , "request_json" , request_json ):
            status , reply = self.post( self.user_cookie , "/api/providers/osrm/test" )
        self.assertEqual( status , 200 , reply )
        self.assertTrue( reply[ "ok" ] )
        self.assertEqual( ( reply[ "routes" ] , reply[ "seconds" ] , reply[ "meters" ] ) , ( 1 , 1500.0 , 40000.0 ) )
        self.assertTrue( seen[ "url" ].startswith( self.holder.get().file.providers.osrm_url ) )
        self.assertIn( "-82.998800,39.961200;-83.068000,40.298700" , seen[ "url" ] )
        self.assertNotIn( "exclude" , seen[ "url" ] )

    def test_the_test_button_says_why_an_engine_cannot_be_asked( self ) -> None:
        status , reply = self.post( self.user_cookie , "/api/providers/google/test" )
        self.assertEqual( status , 200 , reply )
        self.assertFalse( reply[ "ok" ] )
        self.assertIn( "no API key" , reply[ "message" ] )

    def test_a_failing_engine_shows_its_message_without_the_key( self ) -> None:
        self.post( self.user_cookie , "/api/providers/google/key" , key=KEY_ONE )

        def request_json( *args: Any , **kwargs: Any ) -> Any:
            raise ProviderError( "HTTP 403: nope" )

        with mock.patch.object( google , "request_json" , request_json ):
            status , reply = self.post( self.user_cookie , "/api/providers/google/test" )
        self.assertEqual( status , 200 )
        self.assertFalse( reply[ "ok" ] )
        self.assertNotIn( KEY_ONE , json.dumps( reply ) )

    def test_the_resolver_gives_the_signed_in_persons_view( self ) -> None:
        self.post( self.owner_cookie , "/api/owner/providers/ors/key" , key=KEY_ONE )
        self.post( self.owner_cookie , "/api/owner/providers/policy" , engines={ "ors": "own" } )
        self.post( self.user_cookie , "/api/providers/google/key" , key=KEY_TWO )
        seen: dict[ str , roads_access.Access ] = {}

        from app.core.security import actor_from

        original = roads_access.access_for

        def probe( request: Any ) -> roads_access.Access:
            found = original( request )
            seen[ str( actor_from( request ).user.id ) ] = found
            return found

        with mock.patch( "app.routes.providers.access_for" , probe ):
            self.rows( self.user_cookie )
            self.rows( self.owner_cookie )
        mine = seen[ str( self.user.id ) ]
        self.assertEqual( mine.keys , { "google": KEY_TWO } )
        self.assertIn( "ors" , mine.own_required )
        self.assertEqual( mine.timeout , float( self.holder.get().file.providers.timeout_s ) )
        self.assertEqual( mine.urls[ "osrm" ] , self.holder.get().file.providers.osrm_url )
        self.assertEqual( seen[ str( self.owner.id ) ].keys , { "ors": KEY_ONE } )
        self.assertNotIn( KEY_TWO , repr( mine ) )


if __name__ == "__main__":
    unittest.main()
