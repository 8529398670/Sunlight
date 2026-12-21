"""Glare along a drive (app/core/glare.py): the sun's position against
Astronomy Engine's, and drives whose answer is known beforehand."""
from __future__ import annotations

import unittest
from datetime import date , datetime , timedelta , timezone
from zoneinfo import ZoneInfo

import astronomy
from astronomy import Body , Observer , Refraction , Time

from app.core import glare , sun

OHIO = ZoneInfo( "America/New_York" )
LAT , LON = 40.0 , -83.0


def drive( heading: str , minutes: int = 20 , lat: float = LAT , lon: float = LON ) -> list[ glare.Piece ]:
    """A straight drive of about 1.2 km a minute."""
    step = { "west": ( 0.0 , -0.014 ) , "east": ( 0.0 , 0.014 ) , "north": ( 0.011 , 0.0 ) , "south": ( -0.011 , 0.0 ) }[ heading ]
    coords = [ ( lat + step[ 0 ] * index , lon + step[ 1 ] * index ) for index in range( minutes + 1 ) ]
    return glare.cut( coords , None , minutes * 60.0 )


def strong_and_some( pieces: list[ glare.Piece ] , leaving: datetime ) -> tuple[ int , int ]:
    return glare.totals( pieces , glare.seen( pieces , leaving ) )


class SkyPositions( unittest.TestCase ):
    def test_it_agrees_with_astronomy_engine( self ) -> None:
        for lat , lon in ( ( 40.0 , -83.0 ) , ( -33.9 , 151.2 ) , ( 69.6 , 18.9 ) , ( 0.0 , 179.9 ) ):
            for month in ( 3 , 6 , 9 , 12 ):
                leaving = datetime( 2026 , month , 20 , 17 , 30 , tzinfo=timezone.utc )
                sky = glare.Sky( leaving , 10 * 3600 , lat , lon )
                for hour in range( 0 , 11 , 2 ):
                    height , direction = sky.position( hour * 3600 , lat , lon )
                    at = Time.Make( 2026 , month , 20 , 17 , 30 , 0 ).AddDays( hour / 24 )
                    observer = Observer( lat , lon , 0 )
                    place = astronomy.Equator( Body.Sun , at , observer , True , True )
                    want = astronomy.Horizon( at , observer , place.ra , place.dec , Refraction.Airless )
                    self.assertAlmostEqual( height , sun.altitude( observer , at ) , delta=0.1 )
                    if abs( want.altitude ) < 80:
                        self.assertLess( abs( ( direction - want.azimuth + 180 ) % 360 - 180 ) , 0.2 )


class Cutting( unittest.TestCase ):
    def test_pieces_cover_the_drive( self ) -> None:
        pieces = drive( "west" )
        self.assertEqual( len( pieces ) , 60 )
        self.assertAlmostEqual( pieces[ -1 ].after + pieces[ -1 ].seconds , 1200 )
        for piece in pieces:
            self.assertAlmostEqual( piece.heading , 270 , delta=0.1 )
        for before , after in zip( pieces , pieces[ 1: ] ):
            self.assertEqual( before.line[ -1 ] , after.line[ 0 ] )

    def test_the_services_own_times_are_used( self ) -> None:
        # Slow north for ten minutes, then a quick dash west.
        coords = [ ( 40.0 , -83.0 ) , ( 40.01 , -83.0 ) , ( 40.01 , -83.2 ) ]
        pieces = glare.cut( coords , [ 0.0 , 600.0 , 720.0 ] , 720.0 )
        self.assertEqual( [ round( piece.heading ) % 360 for piece in pieces ] , [ 0 ] * 30 + [ 270 ] * 6 )

    def test_a_drive_to_nowhere_has_no_pieces( self ) -> None:
        self.assertEqual( glare.cut( [ ( LAT , LON ) ] , None , 60 ) , [] )
        self.assertEqual( glare.cut( [ ( LAT , LON ) , ( LAT , LON ) ] , None , 60 ) , [] )
        self.assertEqual( glare.cut( [ ( LAT , LON ) , ( LAT , LON + 0.00001 ) ] , [ 0.0 , 30.0 ] , 30 ) , [] )
        self.assertEqual( glare.seen( [] , datetime.now( timezone.utc ) ) , [] )
        self.assertEqual( glare.totals( [] , [] ) , ( 0 , 0 ) )

    def test_standing_still_keeps_the_heading( self ) -> None:
        coords = [ ( 40.0 , -83.0 ) , ( 40.0 , -83.0 ) , ( 40.0 , -83.02 ) , ( 40.0 , -83.02 ) ]
        pieces = glare.cut( coords , [ 0.0 , 180.0 , 300.0 , 420.0 ] , 420 )
        self.assertEqual( { round( piece.heading ) for piece in pieces } , { 270 } )

    def test_a_long_drive_gets_longer_pieces( self ) -> None:
        pieces = drive( "west" , 2000 )
        self.assertEqual( len( pieces ) , glare.PIECES_MOST )

    def test_across_the_180th_meridian( self ) -> None:
        pieces = glare.cut( [ ( -17.0 , 179.95 ) , ( -17.0 , -179.95 ) ] , None , 600 )
        for piece in pieces:
            self.assertAlmostEqual( piece.heading , 90 , delta=0.1 )
            self.assertGreater( abs( piece.lon ) , 179.9 )


class Known( unittest.TestCase ):
    def setUp( self ) -> None:
        # Near an equinox the sun sets due west and rises due east.
        self.day = date( 2026 , 9 , 22 )
        times = sun.sun_day( LAT , LON , OHIO , self.day )
        self.sunrise , self.noon , self.sunset = times.sunrise , times.noon , times.sunset

    def test_west_into_the_sunset( self ) -> None:
        self.assertEqual( strong_and_some( drive( "west" ) , self.sunset - timedelta( minutes=30 ) ) , ( 1200 , 0 ) )

    def test_east_into_the_sunrise( self ) -> None:
        self.assertEqual( strong_and_some( drive( "east" ) , self.sunrise + timedelta( minutes=10 ) ) , ( 1200 , 0 ) )

    def test_no_glare( self ) -> None:
        for name , heading , leaving in (
            ( "sun behind" , "east" , self.sunset - timedelta( minutes=30 ) ) ,
            ( "sun to the side" , "north" , self.sunset - timedelta( minutes=30 ) ) ,
            ( "midday" , "south" , self.noon ) ,
            ( "night" , "west" , self.sunset + timedelta( hours=3 ) ) ,
        ):
            with self.subTest( name ):
                self.assertEqual( strong_and_some( drive( heading ) , leaving ) , ( 0 , 0 ) )

    def test_it_ends_when_the_sun_is_down( self ) -> None:
        pieces = drive( "west" )
        found = glare.stretches( pieces , glare.seen( pieces , self.sunset - timedelta( minutes=10 ) ) )
        self.assertEqual( len( found ) , 1 )
        self.assertEqual( found[ 0 ].level , glare.STRONG )
        self.assertAlmostEqual( found[ 0 ].strong , found[ 0 ].end , delta=1 )
        self.assertAlmostEqual( found[ 0 ].end , 600 , delta=90 )

    def test_polar_day_and_night( self ) -> None:
        midnight = datetime( 2026 , 6 , 21 , 22 , 45 , tzinfo=timezone.utc )
        self.assertEqual( strong_and_some( drive( "north" , 10 , 69.6 , 18.9 ) , midnight )[ 0 ] , 600 )
        dark = drive( "south" , 10 , 69.6 , 18.9 )
        for hour in range( 24 ):
            self.assertEqual( strong_and_some( dark , datetime( 2026 , 12 , 21 , hour , tzinfo=timezone.utc ) ) , ( 0 , 0 ) )

    def test_a_drive_across_midnight( self ) -> None:
        pieces = drive( "east" , 480 )
        leaving = glare.leaving_at( self.day , 23 * 60 , OHIO )
        found = glare.stretches( pieces , glare.seen( pieces , leaving ) )
        self.assertEqual( len( found ) , 1 )
        self.assertGreater( found[ 0 ].start , 7 * 3600 )


class Legs( unittest.TestCase ):
    @staticmethod
    def around( *ways: tuple[ int , int ] ) -> list[ glare.Piece ]:
        """A drive of ( heading , seconds ) after ( heading , seconds )."""
        pieces: list[ glare.Piece ] = []
        for heading , seconds in ways:
            for _ in range( seconds // 20 ):
                pieces.append( glare.Piece( 20.0 * len( pieces ) , 20.0 , LAT , LON , float( heading ) , [] ) )
        return pieces

    def ways( self , *ways: tuple[ int , int ] ) -> list[ tuple[ int , int ] ]:
        pieces = self.around( *ways )
        found = glare.legs( pieces )
        self.assertEqual( sum( leg.count for leg in found ) , len( pieces ) )
        self.assertEqual( [ leg.first for leg in found ] , [ sum( leg.count for leg in found[ :index ] ) for index in range( len( found ) ) ] )
        return [ ( round( leg.heading ) % 360 , round( leg.seconds ) ) for leg in found ]

    def test_a_turn_starts_a_leg( self ) -> None:
        self.assertEqual( self.ways( ( 270 , 300 ) , ( 0 , 200 ) , ( 90 , 60 ) ) , [ ( 270 , 300 ) , ( 0 , 200 ) , ( 90 , 60 ) ] )

    def test_across_north_is_no_turn( self ) -> None:
        self.assertEqual( self.ways( ( 350 , 200 ) , ( 10 , 200 ) ) , [ ( 0 , 400 ) ] )

    def test_a_short_jog_joins_a_neighbor( self ) -> None:
        self.assertEqual( len( self.ways( ( 270 , 300 ) , ( 0 , 40 ) , ( 270 , 300 ) ) ) , 1 )

    def test_a_long_drive_has_no_crowd_of_legs( self ) -> None:
        self.assertLessEqual( len( self.ways( *( ( 90 * ( index % 2 ) , 80 ) for index in range( 80 ) ) ) ) , glare.LEGS_MOST )
        self.assertEqual( glare.legs( [] ) , [] )

    def test_the_glare_is_on_the_west_leg( self ) -> None:
        day = date( 2026 , 9 , 22 )
        pieces = self.around( ( 0 , 300 ) , ( 270 , 300 ) , ( 180 , 300 ) , ( 90 , 300 ) )
        suns = glare.seen( pieces , sun.sun_day( LAT , LON , OHIO , day ).sunset - timedelta( minutes=40 ) )
        strong = [ glare.totals( pieces[ leg.first:leg.first + leg.count ] , suns[ leg.first:leg.first + leg.count ] )[ 0 ] for leg in glare.legs( pieces ) ]
        self.assertEqual( strong , [ 0 , 300 , 0 , 0 ] )

    def test_the_roads_of_a_leg( self ) -> None:
        coords = [ ( LAT , LON + 0.01 * step ) for step in range( 5 ) ]
        times = [ 0.0 , 100.0 , 110.0 , 200.0 , 300.0 ]
        roads = [ "Broad St" , "Ramp" , "" , "Main St" ]
        self.assertEqual( glare.roads_between( coords , times , 300 , roads , 0 , 300 ) , [ "Broad St" , "Main St" ] )
        self.assertEqual( glare.roads_between( coords , times , 300 , roads , 0 , 120 ) , [ "Broad St" ] )
        self.assertEqual( glare.roads_between( coords , times , 300 , roads , 120 , 190 ) , [] )
        self.assertEqual( glare.roads_between( coords , times , 300 , None , 0 , 300 ) , [] )


class WholeDay( unittest.TestCase ):
    def test_it_agrees_with_one_drive_at_a_time( self ) -> None:
        # A bend, and the days the clocks change.
        coords = [ ( 40.0 + 0.01 * step , -83.0 - 0.0004 * step * step ) for step in range( 40 ) ]
        pieces = glare.cut( coords , None , 2400 )
        differ = 0
        for day in ( date( 2026 , 3 , 8 ) , date( 2026 , 6 , 21 ) , date( 2026 , 11 , 1 ) , date( 2026 , 12 , 21 ) ):
            rows = glare.whole_day( pieces , day , OHIO )
            self.assertEqual( len( rows ) , 288 )
            for index in range( 0 , 288 , 6 ):
                exact = "".join( str( sun.level ) for sun in glare.seen( pieces , glare.leaving_at( day , index * 5 , OHIO ) ) )
                differ += sum( one != other for one , other in zip( rows[ index ] , exact , strict=True ) )
        # A piece exactly on a limit may fall on either side of it.
        self.assertLess( differ , 5 )

    def test_the_times_to_avoid( self ) -> None:
        day = date( 2026 , 9 , 22 )
        sunset = sun.sun_day( LAT , LON , OHIO , day ).sunset.astimezone( OHIO )
        down = sunset.hour * 60 + sunset.minute
        pieces = drive( "west" )
        found = glare.windows( pieces , glare.whole_day( pieces , day , OHIO ) )
        self.assertEqual( len( found ) , 1 )
        window = found[ 0 ]
        self.assertAlmostEqual( window.last , down , delta=5 )
        self.assertLess( window.first , window.strong_first )
        self.assertTrue( window.strong_first <= window.worst <= window.strong_last )
        self.assertAlmostEqual( window.strong , 1200 , delta=1 )
        # North in September never faces the sun.
        north = drive( "north" )
        self.assertEqual( glare.windows( north , glare.whole_day( north , day , OHIO ) ) , [] )
        self.assertEqual( glare.windows( [] , glare.whole_day( [] , day , OHIO ) ) , [] )


class LegYears( unittest.TestCase ):
    DAY = date( 2026 , 9 , 22 )

    def seasons( self , pieces: list[ glare.Piece ] ) -> list[ list[ glare.Season ] ]:
        ways = glare.legs( pieces )
        return [ glare.seasons( leg , year ) for leg , year in zip( ways , glare.leg_years( pieces , ways , self.DAY , OHIO ) , strict=True ) ]

    def test_it_agrees_with_one_drive_at_a_time( self ) -> None:
        # Long legs, so that the sun moves a good way during each.
        pieces = Legs.around( ( 270 , 7200 ) , ( 150 , 3600 ) , ( 60 , 3600 ) )
        ways = glare.legs( pieces )
        differ = 0
        for leg , year in zip( ways , glare.leg_years( pieces , ways , self.DAY , OHIO ) , strict=True ):
            self.assertEqual( len( year ) , len( glare.weeks( self.DAY ) ) )
            for week in range( 0 , 52 , 9 ):
                found = { each.minutes: ( each.strong , each.some ) for each in year[ week ] }
                for minutes in range( 0 , 1440 , 40 ):
                    suns = glare.seen( pieces , glare.leaving_at( glare.weeks( self.DAY )[ week ] , minutes , OHIO ) )
                    strong , some = glare.totals( pieces[ leg.first:leg.first + leg.count ] , suns[ leg.first:leg.first + leg.count ] )
                    mine = found.get( minutes , ( 0 , 0 ) )
                    differ += abs( mine[ 0 ] - strong ) + abs( mine[ 1 ] - some )
        # A piece exactly on a limit may fall on either side of it.
        self.assertLessEqual( differ , 200 )

    def test_west_is_worst_at_the_equinoxes( self ) -> None:
        west , north , east = self.seasons( Legs.around( ( 270 , 600 ) , ( 0 , 600 ) , ( 90 , 600 ) ) )
        self.assertEqual( north , [] )
        for found , hours in ( ( west , range( 17 , 21 ) ) , ( east , range( 6 , 9 ) ) ):
            self.assertEqual( sorted( each.worst.day.month for each in found ) , [ 3 , 9 ] )
            for each in found:
                self.assertEqual( ( each.level , each.worst.strong ) , ( glare.STRONG , 600 ) )
                self.assertIn( each.worst.minutes // 60 , hours )
                self.assertTrue( each.first < each.worst.day < each.last )
                self.assertTrue( each.earliest <= each.worst.minutes <= each.latest )

    def test_a_winter_season_goes_over_the_new_year( self ) -> None:
        # South at noon: the winter sun is low enough for some glare, never strong.
        found = self.seasons( Legs.around( ( 180 , 600 ) ) )[ 0 ]
        self.assertEqual( len( found ) , 1 )
        self.assertEqual( ( found[ 0 ].level , found[ 0 ].first.month , found[ 0 ].last.month , found[ 0 ].worst.day.month ) , ( glare.SOME , 11 , 1 , 12 ) )

    def test_only_the_worst_of_it_is_listed( self ) -> None:
        leg = glare.Leg( 0 , 30 , 600.0 , -600.0 , 0.0 )
        days = glare.weeks( self.DAY )[ :5 ]
        year = [ [ glare.Moment( day , 1080 , strong , 0.0 , 5.0 ) ] for day , strong in zip( days , ( 60.0 , 300.0 , 600.0 , 300.0 , 280.0 ) ) ]
        self.assertEqual( [ ( each.first , each.last , each.worst.day ) for each in glare.seasons( leg , year ) ] , [ ( days[ 1 ] , days[ 3 ] , days[ 2 ] ) ] )
        # A glimpse is no season.
        self.assertEqual( glare.seasons( leg , [ [ glare.Moment( days[ 0 ] , 1080 , 20.0 , 0.0 , 5.0 ) ] ] ) , [] )

    def test_all_year( self ) -> None:
        # On the equator the sun always sets within 24 degrees of west.
        pieces = [ glare.Piece( 20.0 * index , 20.0 , 0.0 , -83.0 , 270.0 , [] ) for index in range( 30 ) ]
        ways = glare.legs( pieces )
        year = glare.leg_years( pieces , ways , self.DAY , OHIO )[ 0 ]
        self.assertTrue( all( year ) )
        some = [ [ glare.Moment( each.day , each.minutes , 0.0 , each.strong + each.some , each.angle ) for each in row ] for row in year ]
        found = glare.seasons( ways[ 0 ] , some )
        days = glare.weeks( self.DAY )
        self.assertEqual( [ ( each.first , each.last ) for each in found ] , [ ( days[ 0 ] , days[ -1 ] ) ] )

    def test_the_levels( self ) -> None:
        pieces = Legs.around( ( 270 , 600 ) )
        ways = glare.legs( pieces )
        year = glare.leg_years( pieces , ways , self.DAY , OHIO )[ 0 ]
        rows = glare.year_levels( ways[ 0 ] , year )
        self.assertEqual( { len( row ) for row in rows } , { 144 } )
        self.assertEqual( set( "".join( rows ) ) , set( "0123" ) )
        self.assertEqual( rows[ glare.weeks( self.DAY ).index( self.DAY ) ][ 19 * 6 ] , "3" )
        self.assertEqual( glare.leg_years( [] , [] , self.DAY , OHIO ) , [] )

    def test_the_whole_drive_is_its_legs_together( self ) -> None:
        pieces = Legs.around( ( 270 , 600 ) , ( 0 , 600 ) , ( 90 , 1200 ) )
        years = glare.leg_years( pieces , glare.legs( pieces ) , self.DAY , OHIO )
        year = glare.drive_year( years )
        self.assertEqual( len( year ) , len( glare.weeks( self.DAY ) ) )
        # Every ninth week, against the whole drive worked out in one go.
        for day , row in list( zip( glare.weeks( self.DAY ) , year ) )[ ::9 ]:
            levels = dict( zip( range( 0 , 24 * 60 , glare.DAY_STEP_MINUTES ) , glare.whole_day( pieces , day , OHIO ) ) )
            expected = { minutes: ( each.count( "2" ) , each.count( "1" ) ) for minutes , each in levels.items() if minutes % glare.YEAR_STEP_MINUTES == 0 and each.strip( "0" ) }
            each_seconds = pieces[ 0 ].seconds
            self.assertEqual( { each.minutes: ( round( each.strong / each_seconds ) , round( each.some / each_seconds ) ) for each in row } , expected )
        # The way east is longer, so its sunrises are the worst of the drive.
        found = glare.seasons( glare.whole_leg( pieces ) , year )
        self.assertEqual( sorted( { each.worst.day.month for each in found } ) , [ 3 , 9 ] )
        self.assertLess( found[ 0 ].worst.minutes , 10 * 60 )
        rows = glare.drive_levels( year )
        self.assertEqual( { len( row ) for row in rows } , { 144 } )
        worst = found[ 0 ].worst
        self.assertEqual( rows[ glare.weeks( self.DAY ).index( worst.day ) ][ worst.minutes // 10 ] , "3" )
        self.assertEqual( glare.drive_year( [] ) , [] )


class Clocks( unittest.TestCase ):
    def test_skipped_and_repeated_hours( self ) -> None:
        self.assertEqual( glare.leaving_at( date( 2026 , 3 , 8 ) , 150 , OHIO ) , datetime( 2026 , 3 , 8 , 7 , 30 , tzinfo=timezone.utc ) )
        self.assertEqual( glare.leaving_at( date( 2026 , 11 , 1 ) , 90 , OHIO ) , datetime( 2026 , 11 , 1 , 5 , 30 , tzinfo=timezone.utc ) )

    def test_other_times_step_evenly( self ) -> None:
        leaving = datetime( 2026 , 9 , 22 , 22 , 0 , tzinfo=timezone.utc )
        rows = glare.other_times( drive( "west" ) , leaving )
        self.assertEqual( len( rows ) , 25 )
        self.assertEqual( rows[ 12 ][ 0 ] , leaving )
        self.assertEqual( { after[ 0 ] - before[ 0 ] for before , after in zip( rows , rows[ 1: ] ) } , { timedelta( minutes=15 ) } )

    def test_the_year_holds_the_day_and_follows_the_clocks( self ) -> None:
        for day in ( date( 2026 , 1 , 1 ) , date( 2026 , 9 , 22 ) , date( 2026 , 12 , 31 ) , date( 2024 , 2 , 29 ) ):
            rows = glare.whole_year( drive( "west" ) , day , 18 * 60 , OHIO )
            days = [ row[ 0 ] for row in rows ]
            self.assertIn( day , days )
            self.assertIn( len( days ) , ( 52 , 53 ) )
            self.assertEqual( { each.weekday() for each in days } , { day.weekday() } )
        rows = { row[ 0 ]: row[ 1 ] + row[ 2 ] for row in glare.whole_year( drive( "west" ) , date( 2026 , 3 , 3 ) , 18 * 60 , OHIO ) }
        # Six in the evening: dusk before the change, the sun an hour higher after.
        self.assertGreater( rows[ date( 2026 , 3 , 3 ) ] , 0 )
        self.assertEqual( rows[ date( 2026 , 12 , 15 ) ] , 0 )


if __name__ == "__main__":
    unittest.main()
