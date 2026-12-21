"""Sun times at one of your places: calculated here, with Willy Weather's
beside them. The screens calculate for themselves (static/js/sun_math.js) and
ask here for Willy Weather's; keys and agents get both."""
from __future__ import annotations

from datetime import date as Date
from datetime import datetime
from typing import Annotated , Literal
from zoneinfo import ZoneInfo

from msgspec import Meta
from starlette.requests import Request

from app.apidocs import QUERY , Reply , route
from app.apidocs import Request as RequestType
from app.core import outbound , sun , willyweather
from app.core.security import actor_from , scope_from
from app.models import places
from app.routes.helpers import Refused , get_config , get_store
from app.routes.places import NO_SUCH_PLACE

FIRST_YEAR , LAST_YEAR = 1970 , 2100


class SunTimes( RequestType ):
    place_id: Annotated[ str , QUERY , Meta( description="From GET /api/places (places_list over MCP). Left out, your default place." ) ] = ""
    date: Annotated[ str , QUERY , Meta( description="The first day, as YYYY-MM-DD. Left out, today at the place." ) ] = ""
    days: Annotated[ int , QUERY , Meta( ge=1 , le=31 , extra={ "error": "days must be 1 to 31" } ) ] = 1


class SunDay( Reply ):
    """Times are local to the place, with its offset from UTC."""

    date: str
    first_light: Annotated[ str | None , Meta( description="Civil dawn. Null when there is none that day." ) ]
    sunrise: str | None
    solar_noon: str
    sunset: str | None
    last_light: Annotated[ str | None , Meta( description="Civil dusk." ) ]
    daylight_seconds: int
    always: Annotated[ Literal[ "" , "up" , "down" ] , Meta( description="up or down on a day the sun does not rise or set." ) ]


class WillyDay( Reply ):
    """Local clock times, as HH:MM. Empty where Willy Weather gave none."""

    date: str
    first_light: str
    sunrise: str
    sunset: str
    last_light: str


class WillyWeather( Reply ):
    state: Annotated[ Literal[ "ok" , "off" , "not_covered" , "failed" ] , Meta( description="not_covered: it only lists the United States." ) ]
    location: Annotated[ str , Meta( description="The place Willy Weather matched." ) ] = ""
    url: str = ""
    days: list[ WillyDay ] = []


class SunTimesReply( Reply ):
    place_id: str
    place: str
    timezone: str
    days: list[ SunDay ]
    willyweather: Annotated[ WillyWeather , Meta( description="The days it lists now, whatever date you asked for." ) ]


def _willy( request: Request , place: places.Place ) -> WillyWeather:
    if not get_config( request ).willyweather_enabled:
        return WillyWeather( state="off" )
    cache: willyweather.Cache = request.app.state.willyweather
    try:
        found = cache.forecast( scope_from( request ) or "" , place.name , place.region , place.lat , place.lon )
    except willyweather.NotCoveredError:
        return WillyWeather( state="not_covered" )
    except outbound.FetchError as error:
        print( f"[willyweather] {error}" , flush=True )
        return WillyWeather( state="failed" )
    days = [ WillyDay( date=day.date , first_light=day.first_light , sunrise=day.sunrise , sunset=day.sunset , last_light=day.last_light ) for day in found.days ]
    return WillyWeather( state="ok" , location=found.location , url=found.url , days=days )


@route(
    "GET /api/sun/times" , summary="Sun times at a place" ,
    tag="Sun" , errors=( 404 , ) ,
    description="First light, sunrise, solar noon, sunset, last light and day length at one of your places, "
    "for up to 31 days from 1970 to 2100, with Willy Weather's own times for the coming days." ,
    mcp="sun_times" , read_only=True ,
)
def sun_times( request: Request , body: SunTimes ) -> SunTimesReply:
    store , user_id = get_store( request ) , actor_from( request ).user.id
    place = places.get_place( store , user_id , body.place_id ) if body.place_id else places.default_of( places.list_places( store , user_id ) )
    if place is None:
        raise Refused( 404 , NO_SUCH_PLACE )
    zone = ZoneInfo( place.timezone )
    try:
        first = Date.fromisoformat( body.date ) if body.date else datetime.now( zone ).date()
    except ValueError:
        raise Refused( 400 , "date must be YYYY-MM-DD" ) from None
    if not FIRST_YEAR <= first.year <= LAST_YEAR:
        raise Refused( 400 , f"the year must be {FIRST_YEAR} to {LAST_YEAR}" )

    def local( value: datetime | None ) -> str | None:
        return None if value is None else value.astimezone( zone ).isoformat( timespec="seconds" )

    days = [
        SunDay(
            date=day.isoformat() ,
            first_light=local( times.first_light ) ,
            sunrise=local( times.sunrise ) ,
            solar_noon=local( times.noon ) or "" ,
            sunset=local( times.sunset ) ,
            last_light=local( times.last_light ) ,
            daylight_seconds=times.daylight_seconds ,
            always=times.always ,  # type: ignore[arg-type]
        )
        for day , times in sun.sun_days( place.lat , place.lon , zone , first , body.days )
    ]
    return SunTimesReply( place_id=place.id , place=place.name , timezone=place.timezone , days=days , willyweather=_willy( request , place ) )
