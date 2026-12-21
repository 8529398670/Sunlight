// What the clock says at a place: its offset from UTC at any moment, when it
// changes, and which moment a wall-clock time stands for.
//
// The rules are the browser's own time zone data (Intl), so every zone works,
// not only the American ones. Moments are milliseconds, offsets are minutes
// east of UTC, days are "YYYY-MM-DD", and times of day are minutes past
// midnight.
const ClockRules = {
  firstYear: 1970,
  lastYear: 2100,
  minute: 60000,
  day: 86400000,
  formats: {},
  changes: {},

  offset( zone , at ) {
    if ( !this.formats[ zone ] ) {
      this.formats[ zone ] = new Intl.DateTimeFormat( "en-US" , {
        timeZone: zone, calendar: "gregory", numberingSystem: "latn", hourCycle: "h23",
        year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
      } );
    }
    const part = {};
    this.formats[ zone ].formatToParts( at ).forEach( ( each ) => { part[ each.type ] = Number( each.value ); } );
    const wall = Date.UTC( part.year , part.month - 1 , part.day , part.hour , part.minute , part.second );
    return Math.round( ( wall - Math.floor( at / 1000 ) * 1000 ) / this.minute );
  },

  // Every change of offset during a year at the place: { at , before , after }.
  changesIn( zone , year ) {
    const key = zone + " " + year;
    if ( this.changes[ key ] ) return this.changes[ key ];
    const found = [];
    const end = Date.UTC( year + 1 , 0 , 1 ) + this.day;
    let low = Date.UTC( year , 0 , 1 ) - this.day;
    let before = this.offset( zone , low );
    for ( let high = low + this.day ; high <= end ; high += this.day ) {
      const after = this.offset( zone , high );
      if ( after !== before ) {
        let [ from , to ] = [ low , high ];
        while ( to - from > this.minute ) {
          const middle = from + Math.floor( ( to - from ) / 2 / this.minute ) * this.minute;
          if ( this.offset( zone , middle ) === before ) from = middle;
          else to = middle;
        }
        if ( new Date( to + before * this.minute ).getUTCFullYear() === year ) found.push( { at: to , before , after } );
      }
      [ low , before ] = [ high , after ];
    }
    this.changes[ key ] = found;
    return found;
  },

  // The three ways to set the clock in a year. "summer" is the later clock
  // kept all year and "winter" the earlier one, whatever the zone calls them
  // and whichever hemisphere it is in. changing is false where the clocks
  // stay put, and then all three are the same.
  policies( zone , year ) {
    const changes = this.changesIn( zone , year );
    const offsets = changes.length ? changes.flatMap( ( change ) => [ change.before , change.after ] ) : [ this.offset( zone , Date.UTC( year , 6 , 1 ) ) ];
    const fixed = ( id , offset ) => ( { id , offsets: [ offset ] , changes: [] , offsetAt: () => offset } );
    return {
      changing: changes.length > 0,
      current: { id: "current" , offsets: Array.from( new Set( offsets ) ) , changes , offsetAt: ( at ) => this.offset( zone , at ) },
      summer: fixed( "summer" , Math.max( ...offsets ) ),
      winter: fixed( "winter" , Math.min( ...offsets ) ),
    };
  },

  // The moments a wall-clock time stands for: usually one, two when the hour
  // repeats, none when it is skipped. Then skipped is the change that did it.
  moments( policy , day , minutes ) {
    const wall = this.wall( day , minutes );
    const at = policy.offsets
      .map( ( offset ) => ( { at: wall - offset * this.minute , offset } ) )
      .filter( ( each ) => policy.offsetAt( each.at ) === each.offset )
      .map( ( each ) => each.at )
      .sort( ( a , b ) => a - b );
    const skipped = at.length ? null : policy.changes.find( ( change ) =>
      wall >= change.at + change.before * this.minute && wall < change.at + change.after * this.minute ) || null;
    return { at , skipped };
  },

  // The first moment of a day: midnight, or the change where midnight itself
  // is skipped.
  dayStart( policy , day ) {
    const found = this.moments( policy , day , 0 );
    if ( found.at.length ) return found.at[ 0 ];
    return found.skipped ? found.skipped.at : this.wall( day , 0 ) - policy.offsets[ 0 ] * this.minute;
  },

  zonePolicy( zone , day ) {
    return this.policies( zone , Number( day.slice( 0 , 4 ) ) ).current;
  },

  // Wall-clock readings are kept as if they were UTC, so no other zone's
  // rules, this browser's included, ever touch them.
  wall( day , minutes ) {
    return Date.parse( day + "T00:00:00Z" ) + minutes * this.minute;
  },

  now( zone ) {
    return this.local( zone , Date.now() );
  },

  // The day and the minutes past midnight a clock there shows at a moment.
  local( zone , at ) {
    const wall = new Date( at + this.offset( zone , at ) * this.minute );
    return { day: wall.toISOString().slice( 0 , 10 ) , minutes: wall.getUTCHours() * 60 + wall.getUTCMinutes() };
  },

  addDays( day , count ) {
    return new Date( this.wall( day , 0 ) + count * this.day ).toISOString().slice( 0 , 10 );
  },

  daysIn( year ) {
    return Math.round( ( Date.UTC( year + 1 , 0 , 1 ) - Date.UTC( year , 0 , 1 ) ) / this.day );
  },

  dayOfYear( day ) {
    return Math.round( ( this.wall( day , 0 ) - Date.UTC( Number( day.slice( 0 , 4 ) ) , 0 , 1 ) ) / this.day );
  },

  // A day someone typed, if it is a real one in the years covered.
  valid( day ) {
    if ( !/^\d{4}-\d{2}-\d{2}$/.test( day ) || isNaN( Date.parse( day + "T00:00:00Z" ) ) ) return false;
    const year = Number( day.slice( 0 , 4 ) );
    return year >= this.firstYear && year <= this.lastYear;
  },

  // "7:16 AM" for a moment, on a clock at this offset.
  time( at , offset ) {
    return at === null ? I18n.get( "sun.none" ) : new Date( at + offset * this.minute ).toLocaleTimeString( [] , { timeZone: "UTC" , hour: "numeric" , minute: "2-digit" } );
  },

  minutesText( minutes ) {
    return new Date( minutes * this.minute ).toLocaleTimeString( [] , { timeZone: "UTC" , hour: "numeric" , minute: "2-digit" } );
  },

  dayText( day , options ) {
    return new Date( this.wall( day , 0 ) ).toLocaleDateString( [] , Object.assign( { timeZone: "UTC" , weekday: "short" , month: "short" , day: "numeric" } , options ) );
  },

  // "UTC-5", "UTC+5:30".
  offsetText( offset ) {
    const size = Math.abs( offset );
    const rest = size % 60;
    return "UTC" + ( offset < 0 ? "−" : "+" ) + Math.floor( size / 60 ) + ( rest ? ":" + String( rest ).padStart( 2 , "0" ) : "" );
  },
};
