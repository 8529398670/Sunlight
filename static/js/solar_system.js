// The Solar system screen: where the planets really are on a day, seen from
// above the Sun's north, and which way the Earth leans.
const SolarSystem = {
  names: [ "Mercury" , "Venus" , "Earth" , "Mars" , "Jupiter" , "Saturn" , "Uranus" , "Neptune" ],
  // Each orbit's mean distance from the Sun, in Earth's.
  orbits: [ 0.387 , 0.723 , 1 , 1.524 , 5.203 , 9.537 , 19.19 , 30.07 ],
  sizes: [ 3 , 4.5 , 5 , 4 , 9 , 8 , 6.5 , 6.5 ],
  // The years where the planets agree with NASA's JPL Horizons to within half a
  // degree. Years count through zero: 1 BC is 0 and 3000 BC is -2999.
  firstYear: -2999,
  lastYear: 3000,
  months: [ "January" , "February" , "March" , "April" , "May" , "June" , "July" , "August" , "September" , "October" , "November" , "December" ],
  // Noon UTC on the day shown, in milliseconds. It stands for the day: nothing
  // here moves far within one.
  at: null,
  timer: null,

  init() {
    const typed = Dom.get( "solar-date" );
    const calendar = Dom.get( "solar-calendar" );
    Dom.get( "solar-day" ).addEventListener( "input" , ( event ) => { this.stop(); this.go( this.noon( this.year() , 0 , 1 + Number( event.target.value ) ) ); } );
    // All of it is selected, so a year can be typed straight over the date.
    typed.addEventListener( "focus" , () => { this.stop(); typed.select(); } );
    typed.addEventListener( "change" , () => this.enter( typed ) );
    Dom.onPress( Dom.get( "solar-calendar-open" ) , () => { this.stop(); calendar.showPicker(); } );
    calendar.addEventListener( "change" , () => { if ( calendar.value ) this.go( this.parse( calendar.value ) ); } );
    Dom.onPress( Dom.get( "solar-today" ) , () => { this.stop(); this.go( this.today() ); } );
    Dom.onPress( Dom.get( "solar-play" ) , () => ( this.timer ? this.stop() : this.play() ) );
    this.paintPlay();
    window.addEventListener( "nav" , ( event ) => {
      if ( event.detail.screen !== "solar-system" ) return this.stop();
      return this.go( this.at === null ? this.today() : this.at );
    } );
  },

  // Date.UTC takes the years 0 to 99 for 1900 to 1999, so the year is set
  // apart. Days past the end of the month run on into the next.
  noon( year , month , day ) {
    const date = new Date( Date.UTC( 2000 , 0 , 1 , 12 ) );
    date.setUTCFullYear( year , month , day );
    return date.getTime();
  },

  year() {
    return new Date( this.at ).getUTCFullYear();
  },

  today() {
    return this.parse( ClockRules.now( Intl.DateTimeFormat().resolvedOptions().timeZone ).day );
  },

  // What someone typed, as a moment, or null. A year alone ("300", "44 BC",
  // "-43") keeps the month and day shown. Whole dates are "March 15, 44 BC",
  // "15 March 44 BC", "3/15/300" or "0300-03-15". A minus means BC.
  parse( text ) {
    let rest = text.trim().toLowerCase().replace( /\u2212/g , "-" );
    const era = /(?:^|[\s\d,])(b\.?\s?c\.?(?:\s?e\.?)?|a\.?\s?d\.?|c\.?\s?e\.?)(?=$|[\s\d])/.exec( rest );
    let before = false;
    if ( era ) {
      before = era[ 1 ].startsWith( "b" );
      rest = rest.replace( era[ 1 ] , " " );
    }
    rest = rest.replace( /,/g , " " ).replace( /\s+/g , " " ).trim();
    const shown = this.at === null ? null : new Date( this.at );
    let year , month , day;
    let match;
    if ( ( match = /^(-?)(\d{1,4})$/.exec( rest ) ) && shown ) {
      [ year , month , day ] = [ match[ 2 ] , shown.getUTCMonth() , shown.getUTCDate() ];
      // February 29 is the 28th in a year without one.
      if ( month === 1 && day === 29 ) day = null;
    } else if ( ( match = /^(-?)(\d{1,4})-(\d{1,2})-(\d{1,2})$/.exec( rest ) ) ) {
      [ year , month , day ] = [ match[ 2 ] , match[ 3 ] - 1 , Number( match[ 4 ] ) ];
    } else if ( ( match = /^(\d{1,2})\/(\d{1,2})\/(-?)(\d{1,4})$/.exec( rest ) ) ) {
      [ year , month , day ] = [ match[ 4 ] , match[ 1 ] - 1 , Number( match[ 2 ] ) ];
      match[ 1 ] = match[ 3 ];
    } else if ( ( match = /^(?:([a-z]{3,})\.? (\d{1,2})|(\d{1,2}) ([a-z]{3,})\.?) (-?)(\d{1,4})$/.exec( rest ) ) ) {
      const name = match[ 1 ] || match[ 4 ];
      month = this.months.findIndex( ( each ) => each.toLowerCase().startsWith( name === "sept" ? "sep" : name ) );
      [ year , day ] = [ match[ 6 ] , Number( match[ 2 ] || match[ 3 ] ) ];
      match[ 1 ] = match[ 5 ];
    } else return null;
    year = Number( year );
    // There is no year 0 to type: 1 BC is followed by 1 AD.
    if ( year === 0 ) return null;
    if ( before || match[ 1 ] === "-" ) year = 1 - year;
    if ( day === null ) day = new Date( this.noon( year , 1 , 29 ) ).getUTCMonth() === 1 ? 29 : 28;
    const at = this.noon( year , month , day );
    const real = new Date( at );
    return this.covered( at ) && real.getUTCMonth() === month && real.getUTCDate() === day ? at : null;
  },

  covered( at ) {
    const year = new Date( at ).getUTCFullYear();
    return year >= this.firstYear && year <= this.lastYear;
  },

  enter( input ) {
    const at = this.parse( input.value );
    if ( at === null ) return Dom.fieldError( input , I18n.get( "solar.date_problem" ) );
    this.go( at );
    // Ready for the next year to be typed over this one.
    if ( document.activeElement === input ) input.select();
  },

  go( at ) {
    if ( !this.covered( at ) ) return this.stop();
    this.at = at;
    return this.paint();
  },

  // "March 15, 44 BC", as it can be typed. AD is only said for the early
  // years, where a bare number could be taken for something else.
  dateText( at ) {
    const date = new Date( at );
    const year = date.getUTCFullYear();
    const said = year < 1 ? ( 1 - year ) + " BC" : year < 1000 ? year + " AD" : String( year );
    return this.months[ date.getUTCMonth() ] + " " + date.getUTCDate() + ", " + said;
  },

  // Three days a step, so a year passes in about ten seconds.
  play() {
    this.timer = window.setInterval( () => this.go( this.at + 3 * ClockRules.day ) , 80 );
    this.paintPlay();
  },

  stop() {
    window.clearInterval( this.timer );
    this.timer = null;
    this.paintPlay();
  },

  paintPlay() {
    Dom.text( Dom.get( "solar-play-text" ) , I18n.get( this.timer ? "solar.pause" : "solar.play" ) );
    Dom.get( "solar-play-icon" ).className = "bi " + ( this.timer ? "bi-pause-fill" : "bi-play-fill" );
  },

  // Neptune is 78 times as far out as Mercury. Squeezed like this both fit,
  // in the right order and the right direction.
  reach( distance ) {
    return 42 * Math.pow( distance , 0.45 ) + 4;
  },

  paint() {
    if ( Nav.current() !== "solar-system" ) return;
    const year = this.year();
    const first = this.noon( year , 0 , 1 );
    const slider = Dom.get( "solar-day" );
    slider.max = Math.round( ( this.noon( year + 1 , 0 , 1 ) - first ) / ClockRules.day ) - 1;
    slider.value = Math.round( ( this.at - first ) / ClockRules.day );
    const text = this.dateText( this.at );
    slider.setAttribute( "aria-valuetext" , text );
    Dom.text( Dom.get( "solar-day-text" ) , text );
    const typed = Dom.get( "solar-date" );
    Dom.clearFieldError( typed );
    typed.value = text;
    // The browser's calendar has no years BC, and opens on today for them.
    Dom.get( "solar-calendar" ).value = year < 1 ? "" : new Date( this.at ).toISOString().slice( 0 , 10 );
    const at = new Date( this.at );
    this.paintPlanets( at );
    this.paintEarth( at , year );
  },

  paintPlanets( at ) {
    const svg = SunMath.svg;
    const vectors = this.names.map( ( name ) => Astronomy.HelioVector( Astronomy.Body[ name ] , at ) );
    const earth = vectors[ 2 ];
    const parts = this.orbits.map( ( distance ) => svg( "circle" , { class: "solar-orbit" , r: this.reach( distance ) } ) );
    parts.push( svg( "circle" , { class: "sun-disc" , r: 11 } ) );
    const rows = [];
    vectors.forEach( ( vector , index ) => {
      const name = I18n.get( "solar.planet_" + this.names[ index ].toLowerCase() );
      const away = vector.Length();
      const angle = Astronomy.Ecliptic( vector ).elon * Math.PI / 180;
      const [ x , y ] = [ this.reach( away ) * Math.cos( angle ) , -this.reach( away ) * Math.sin( angle ) ];
      parts.push( svg( "circle" , { class: "solar-planet solar-" + this.names[ index ].toLowerCase() , cx: x , cy: y , r: this.sizes[ index ] } ) );
      // Above and below by turns: the inner planets are close together.
      parts.push( svg( "text" , { class: "solar-name" , x: x , y: y + ( index % 2 ? this.sizes[ index ] + 10 : -this.sizes[ index ] - 3 ) } , [ name ] ) );
      const near = Math.hypot( vector.x - earth.x , vector.y - earth.y , vector.z - earth.z );
      const million = ( distance ) => Math.round( distance * Astronomy.KM_PER_AU / 1e6 ).toLocaleString();
      rows.push( Dom.el( "tr" , { children: [ name , million( away ) , index === 2 ? I18n.get( "sun.none" ) : million( near ) ].map( ( value ) => Dom.el( "td" , { text: value } ) ) } ) );
    } );
    Dom.swap( Dom.get( "solar-map" ) , svg( "svg" , { class: "solar-svg" , viewBox: "-225 -225 450 450" , role: "img" , "aria-label": I18n.get( "solar.map_label" ) } , parts ) );
    Dom.swap( Dom.get( "solar-table" ).querySelector( "tbody" ) , ...rows );
    Pager.label( "solar-table" );
  },

  // From the side, the Sun to the right: the pole leans toward it in that
  // half's summer.
  paintEarth( at , year ) {
    const svg = SunMath.svg;
    const lean = SunMath.overhead( at ).latitude;
    const ring = ( latitude , kind ) => {
      const [ up , half ] = [ -70 * Math.sin( latitude * Math.PI / 180 ) , 70 * Math.cos( latitude * Math.PI / 180 ) ];
      return svg( "line" , { class: kind , x1: -half , x2: half , y1: up , y2: up } );
    };
    Dom.swap( Dom.get( "solar-earth" ) , svg( "svg" , { class: "solar-svg" , viewBox: "-100 -100 260 200" , role: "img" , "aria-label": I18n.get( "solar.earth_label" ) } , [
      svg( "circle" , { class: "solar-globe" , r: 70 } ),
      svg( "path" , { class: "solar-night" , d: "M0 -70A70 70 0 0 0 0 70z" } ),
      svg( "g" , { transform: "rotate(" + lean.toFixed( 2 ) + ")" } , [
        ring( 0 , "solar-equator" ) , ring( 23.44 , "solar-ring" ) , ring( -23.44 , "solar-ring" ) , ring( 66.56 , "solar-ring" ) , ring( -66.56 , "solar-ring" ),
        svg( "line" , { class: "solar-axis" , x1: 0 , x2: 0 , y1: -88 , y2: 88 } ),
        svg( "text" , { class: "solar-name" , x: 0 , y: -91 } , [ I18n.get( "sun.compass_n" ) ] ),
      ] ),
      ...[ -36 , -12 , 12 , 36 ].map( ( y ) => svg( "line" , { class: "sun-ray" , x1: 118 , x2: 82 , y1: y , y2: y } ) ),
      svg( "circle" , { class: "sun-disc" , cx: 142 , cy: 0 , r: 14 } ),
    ] ) );
    const where = Math.abs( lean ).toFixed( 1 ) + "° " + I18n.get( "sun.compass_" + ( lean < 0 ? "s" : "n" ) );
    Dom.text( Dom.get( "solar-overhead" ) , where );
    const seasons = SunMath.seasons( year );
    const now = at.getTime();
    const north = SunMath.season( at );
    const names = [ "winter" , "spring" , "summer" , "autumn" ].map( ( name ) => I18n.get( "solar.season_" + name ) );
    Dom.text( Dom.get( "solar-north" ) , names[ north ] );
    Dom.text( Dom.get( "solar-south" ) , names[ ( north + 2 ) % 4 ] );
    const turns = Object.entries( seasons ).concat( [ [ "march" , SunMath.seasons( year + 1 ).march ] ] );
    const next = turns.find( ( [ , moment ] ) => moment > now );
    Dom.text( Dom.get( "solar-next" ) , I18n.get( "solar.turn_" + next[ 0 ] ) );
    // Early years say which side of year 1 they are on. dateStyle cannot.
    const style = year < 1000 ? { era: "short" , year: "numeric" , month: "short" , day: "numeric" , hour: "numeric" , minute: "2-digit" } : { dateStyle: "medium" , timeStyle: "short" };
    Dom.text( Dom.get( "solar-next-date" ) , new Date( next[ 1 ] ).toLocaleString( [] , style ) );
  },
};
