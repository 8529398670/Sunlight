"""How sunny a place really is (geocode.climate_at) and its route. Nothing here
reaches the network."""
from __future__ import annotations

import contextlib
import io
import json
from datetime import date , timedelta
from unittest import mock

from app.core import geocode , outbound
from app.tests.route_support import RoutesTestCase


def weather( missing: str = "" ) -> str:
    """Five years with as many hours of sun a day as the month's number, and
    3.6 MJ. Every day starting with missing has no value."""
    last = date.today().year - 1
    days = [ date( last - 4 , 1 , 1 ) + timedelta( days=index ) for index in range( 1826 ) ]
    known = [ not missing or not day.isoformat().startswith( missing ) for day in days ]
    return json.dumps( { "daily": {
        "time": [ day.isoformat() for day in days ] ,
        "sunshine_duration": [ day.month * 3600 if there else None for day , there in zip( days , known ) ] ,
        "shortwave_radiation_sum": [ 3.6 if there else None for there in known ] ,
    } } )


class Climate( RoutesTestCase ):
    def setUp( self ) -> None:
        super().setUp()
        geocode._climates.clear()
        self.addCleanup( geocode._climates.clear )
        zone = mock.patch.object( geocode , "timezone_at" , return_value="America/Phoenix" )
        self.zone = zone.start()
        self.addCleanup( zone.stop )

    def ask( self , query: str = "lat=33.4484&lon=-112.0740" ) -> tuple[ int , dict ]:
        with contextlib.redirect_stdout( io.StringIO() ):
            return self.call( "GET" , "/api/sun/climate?" + query , key=self.user_key )

    def test_a_typical_year( self ) -> None:
        with mock.patch.object( outbound , "fetch" , return_value=( weather() , "" ) ) as fetch:
            status , reply = self.ask()
            self.ask()
        self.assertEqual( status , 200 , reply )
        self.assertEqual( ( reply[ "state" ] , reply[ "timezone" ] ) , ( "ok" , "America/Phoenix" ) )
        self.assertEqual( reply[ "sun_hours" ] , [ float( month ) for month in range( 1 , 13 ) ] )
        self.assertEqual( reply[ "energy_kwh" ] , [ 1.0 ] * 12 )
        self.assertEqual( reply[ "energy_kwh_year" ] , 365 )
        self.assertEqual( reply[ "last_year" ] - reply[ "first_year" ] , 4 )
        fetch.assert_called_once()
        host , target = fetch.call_args[ 0 ]
        self.assertEqual( host , geocode.CLIMATE_HOST )
        self.assertIn( "latitude=33.4&longitude=-112.1&" , target )

    def test_missing_days_are_left_out( self ) -> None:
        with mock.patch.object( outbound , "fetch" , return_value=( weather( f"{date.today().year - 2}-03" ) , "" ) ):
            _ , reply = self.ask()
        self.assertEqual( reply[ "sun_hours" ][ 2 ] , 3.0 )

    def test_a_failure_keeps_the_time_zone_and_is_remembered( self ) -> None:
        for answer in ( { "side_effect": outbound.FetchError( "down" ) } , { "return_value": ( "{}" , "" ) } ):
            geocode._climates.clear()
            with mock.patch.object( outbound , "fetch" , **answer ) as fetch:
                for _ in range( 2 ):
                    status , reply = self.ask()
                    self.assertEqual( ( status , reply[ "state" ] , reply[ "timezone" ] ) , ( 200 , "failed" , "America/Phoenix" ) )
            fetch.assert_called_once()

    def test_no_time_zone_is_a_409( self ) -> None:
        self.zone.side_effect = outbound.FetchError( "down" )
        self.assertEqual( self.ask()[ 0 ] , 409 )

    def test_only_points_on_earth( self ) -> None:
        for query in ( "lat=91&lon=0" , "lat=0&lon=181" , "lat=nan&lon=0" , "lat=5" ):
            self.assertEqual( self.ask( query )[ 0 ] , 400 , query )
