// The sun's day at a place, from Astronomy Engine (vendor/astronomy.js). The
// server's app/core/sun.py is the same, with the same library.
//
// A day is anchored on its solar noon: sunrise is the one before it and sunset
// the one after, so a sunset past midnight in a northern summer still belongs
// to the day it ends. First and last light are civil twilight.
const SunMath = {
  twilight: -6,
  horizon: -0.833,
  days: new Map(),

  observer( place ) {
    return new Astronomy.Observer( place.lat , place.lon , 0 );
  },

  // Moments in milliseconds, null where the sun does not do that. always is
  // "up" or "down" when it neither rises nor sets. midnight is the start of
  // the day at the place.
  day( place , midnight ) {
    const key = place.lat + " " + place.lon + " " + midnight;
    const kept = this.days.get( key );
    if ( kept ) return kept;
    const observer = this.observer( place );
    const sun = Astronomy.Body.Sun;
    const noon = Astronomy.SearchHourAngle( sun , observer , 0 , new Date( midnight ) , 1 ).time;
    const before = noon.AddDays( -0.5 );
    const at = ( time ) => ( time ? time.date.getTime() : null );
    const result = {
      noon: at( noon ),
      sunrise: at( Astronomy.SearchRiseSet( sun , observer , 1 , before , 0.5 ) ),
      sunset: at( Astronomy.SearchRiseSet( sun , observer , -1 , noon , 0.5 ) ),
      firstLight: at( Astronomy.SearchAltitude( sun , observer , 1 , before , 0.5 , this.twilight ) ),
      lastLight: at( Astronomy.SearchAltitude( sun , observer , -1 , noon , 0.5 , this.twilight ) ),
      noonHeight: this.position( place , at( noon ) ).height,
      always: "",
    };
    const half = 43200000;
    if ( result.sunrise === null && result.sunset === null ) result.always = result.noonHeight > this.horizon ? "up" : "down";
    // Daylight and twilight as spans, open ends closed at half a day.
    const span = ( from , to , whole ) => {
      if ( from === null && to === null ) return whole ? [ result.noon - half , result.noon + half ] : null;
      return [ from === null ? result.noon - half : from , to === null ? result.noon + half : to ];
    };
    result.light = span( result.sunrise , result.sunset , result.always === "up" );
    result.twilight = span( result.firstLight , result.lastLight , result.noonHeight > this.twilight );
    result.length = result.light ? result.light[ 1 ] - result.light[ 0 ] : 0;
    if ( this.days.size > 3000 ) this.days.clear();
    this.days.set( key , result );
    return result;
  },

  // Where the sun is: height above the horizon in degrees, without
  // refraction, and direction in degrees clockwise from north.
  position( place , at ) {
    const when = new Date( at );
    const observer = this.observer( place );
    const sky = Astronomy.Equator( Astronomy.Body.Sun , when , observer , true , true );
    const seen = Astronomy.Horizon( when , observer , sky.ra , sky.dec );
    return { height: seen.altitude , direction: seen.azimuth };
  },

  // "day", "twilight" or "night".
  state( place , at ) {
    const height = this.position( place , at ).height;
    return height > this.horizon ? "day" : height > this.twilight ? "twilight" : "night";
  },

  // Where on the Earth a body ("Sun" or "Moon") is straight above, north and
  // east positive, and how far away it is in astronomical units.
  above( body , at ) {
    const seen = Astronomy.EquatorFromVector( Astronomy.RotateVector( Astronomy.Rotation_EQJ_EQD( at ) , Astronomy.GeoVector( Astronomy.Body[ body ] , at , true ) ) );
    const east = ( seen.ra - Astronomy.SiderealTime( at ) ) * 15;
    return { latitude: seen.dec , longitude: ( ( east + 180 ) % 360 + 360 ) % 360 - 180 , distance: seen.dist };
  },

  overhead( at ) {
    return this.above( "Sun" , at );
  },

  // The moon's phase, 0 to 7 from new by way of full (4), and how much of the
  // side we see is lit, 0 to 1.
  moon( at ) {
    const phase = Astronomy.MoonPhase( at );
    return { phase: Math.round( phase / 45 ) % 8 , lit: ( 1 - Math.cos( phase * Math.PI / 180 ) ) / 2 };
  },

  // Half the time the sun is up on a day, as an angle the Earth turns, for a
  // latitude and the latitude the sun is straight above, in degrees.
  halfDay( latitude , tilt ) {
    return Math.acos( Math.max( -1 , Math.min( 1 , -Math.tan( latitude * Math.PI / 180 ) * Math.tan( tilt * Math.PI / 180 ) ) ) );
  },

  // A day's sunlight at the top of the air, for a latitude and the latitude
  // the sun is straight above, as a share of full sun day and night.
  share( latitude , tilt ) {
    const [ place , lean ] = [ latitude * Math.PI / 180 , tilt * Math.PI / 180 ];
    const half = this.halfDay( latitude , tilt );
    return ( half * Math.sin( place ) * Math.sin( lean ) + Math.cos( place ) * Math.cos( lean ) * Math.sin( half ) ) / Math.PI;
  },

  // The same in kWh on a square meter, on a day.
  strength( latitude , day ) {
    const sun = this.overhead( new Date( ClockRules.wall( day , 720 ) ) );
    return 1.361 * 24 * this.share( latitude , sun.latitude ) / ( sun.distance * sun.distance );
  },

  // The year's four turning points, as moments. Astronomy.Seasons takes the
  // years 0 to 99 for 1900 to 1999, so those are searched for here.
  seasons( year ) {
    if ( year >= 0 && year < 100 ) {
      const turn = ( longitude , month ) => {
        const from = new Date( 0 );
        from.setUTCFullYear( year , month , 10 );
        return Astronomy.SearchSunLongitude( longitude , from , 20 ).date.getTime();
      };
      return { march: turn( 0 , 2 ) , june: turn( 90 , 5 ) , september: turn( 180 , 8 ) , december: turn( 270 , 11 ) };
    }
    const found = Astronomy.Seasons( year );
    return {
      march: found.mar_equinox.date.getTime(),
      june: found.jun_solstice.date.getTime(),
      september: found.sep_equinox.date.getTime(),
      december: found.dec_solstice.date.getTime(),
    };
  },

  // The northern half's season at a moment: 0 winter, 1 spring, 2 summer, 3
  // autumn. The southern half's is two on.
  season( at ) {
    const now = at.getTime();
    const turns = this.seasons( at.getUTCFullYear() );
    return now < turns.march || now >= turns.december ? 0 : now < turns.june ? 1 : now < turns.september ? 2 : 3;
  },

  lengthText( milliseconds ) {
    const minutes = Math.round( milliseconds / 60000 );
    return I18n.get( "sun.length" ).replace( "{hours}" , Math.floor( minutes / 60 ) ).replace( "{minutes}" , minutes % 60 );
  },

  // names is where the eight names are: short ones, unless told otherwise.
  compass( degrees , names = "sun.compass_" ) {
    return I18n.get( names + [ "n" , "ne" , "e" , "se" , "s" , "sw" , "w" , "nw" ][ Math.round( degrees / 45 ) % 8 ] );
  },

  svg( tag , attrs , children ) {
    const node = document.createElementNS( "http://www.w3.org/2000/svg" , tag );
    Object.entries( attrs || {} ).forEach( ( [ name , value ] ) => node.setAttribute( name , value ) );
    ( children || [] ).forEach( ( child ) => node.append( child ) );
    return node;
  },
};
