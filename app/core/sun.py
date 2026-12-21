"""The sun's day at a place, from Astronomy Engine. static/js/sun_math.js is
the same, with the same library, for the screens.

A day is anchored on its solar noon: sunrise is the one before it and sunset
the one after, so a sunset past midnight in a northern summer still belongs to
the day it ends. First and last light are civil twilight, the sun 6 degrees
below the horizon.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date , datetime , timedelta , timezone
from zoneinfo import ZoneInfo

import astronomy
from astronomy import Body , Direction , Observer , Refraction , Time

TWILIGHT_DEGREES = -6.0
HORIZON_DEGREES = -0.833
HALF_DAY = 0.5


@dataclass
class SunDay:
    """Times are UTC, and None where the sun does not do that on this day.
    always is "up" or "down" when it neither rises nor sets."""

    noon: datetime
    first_light: datetime | None
    sunrise: datetime | None
    sunset: datetime | None
    last_light: datetime | None
    always: str
    daylight_seconds: int
    noon_altitude: float


def _utc( value: Time | None ) -> datetime | None:
    return None if value is None else value.Utc().replace( tzinfo=timezone.utc )


def altitude( observer: Observer , at: Time ) -> float:
    """How high the sun's center is, in degrees, without refraction."""
    place = astronomy.Equator( Body.Sun , at , observer , True , True )
    return astronomy.Horizon( at , observer , place.ra , place.dec , Refraction.Airless ).altitude


def sun_day( lat: float , lon: float , zone: ZoneInfo , day: date ) -> SunDay:
    observer = Observer( lat , lon , 0 )
    midnight = datetime( day.year , day.month , day.day , tzinfo=zone ).astimezone( timezone.utc )
    start = Time.Make( midnight.year , midnight.month , midnight.day , midnight.hour , midnight.minute , midnight.second )
    noon = astronomy.SearchHourAngle( Body.Sun , observer , 0.0 , start ).time
    before = noon.AddDays( -HALF_DAY )
    rise = astronomy.SearchRiseSet( Body.Sun , observer , Direction.Rise , before , HALF_DAY )
    sets = astronomy.SearchRiseSet( Body.Sun , observer , Direction.Set , noon , HALF_DAY )
    first = astronomy.SearchAltitude( Body.Sun , observer , Direction.Rise , before , HALF_DAY , TWILIGHT_DEGREES )
    last = astronomy.SearchAltitude( Body.Sun , observer , Direction.Set , noon , HALF_DAY , TWILIGHT_DEGREES )
    high = altitude( observer , noon )
    always = ""
    seconds = 0.0
    if rise is None and sets is None:
        always = "up" if high > HORIZON_DEGREES else "down"
        seconds = 86400.0 if always == "up" else 0.0
    else:
        opens = rise if rise is not None else before
        closes = sets if sets is not None else noon.AddDays( HALF_DAY )
        seconds = ( closes.ut - opens.ut ) * 86400.0
    solar_noon = _utc( noon )
    assert solar_noon is not None
    return SunDay( solar_noon , _utc( first ) , _utc( rise ) , _utc( sets ) , _utc( last ) , always , round( seconds ) , high )


def sun_days( lat: float , lon: float , zone: ZoneInfo , first: date , count: int ) -> list[ tuple[ date , SunDay ] ]:
    days = [ first + timedelta( days=index ) for index in range( count ) ]
    return [ ( day , sun_day( lat , lon , zone , day ) ) for day in days ]
