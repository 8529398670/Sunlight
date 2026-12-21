// The Clock changes screen: the same sun on three clocks. The clock as it is,
// the summer clock kept all year, and the winter clock kept all year.
const Clocks = {
  ids: [ "current" , "summer" , "winter" ],
  day: null,
  minutes: 420,
  // Whose moment the globe shows.
  shown: "current",
  globe: null,
  charted: "",

  init() {
    Dom.get( "clocks-day" ).addEventListener( "input" , ( event ) => this.setDay( ClockRules.addDays( this.year() + "-01-01" , Number( event.target.value ) ) ) );
    Dom.get( "clocks-time" ).addEventListener( "input" , ( event ) => { this.minutes = Number( event.target.value ); this.paint(); } );
    Dom.get( "clocks-year" ).addEventListener( "change" , ( event ) => this.setYear( event.target ) );
    Dom.all( "[data-clocks-jump]" ).forEach( ( button ) => Dom.onPress( button , () => this.setDay( this.jumps()[ button.getAttribute( "data-clocks-jump" ) ] ) ) );
    Dom.all( "input[name=clocks-policy]" ).forEach( ( radio ) => radio.addEventListener( "change" , () => { this.shown = radio.value; this.paint(); } ) );
    window.addEventListener( "place" , () => this.paint() );
    window.addEventListener( "nav" , ( event ) => { if ( event.detail.screen === "clocks" ) this.paint(); } );
  },

  async open() {
    this.opening = true;
    this.globe = await Globe.create( "clocks" );
    if ( this.globe ) this.paint();
  },

  year() {
    return Number( this.day.slice( 0 , 4 ) );
  },

  setDay( day ) {
    if ( !day || !ClockRules.valid( day ) ) return;
    this.day = day;
    this.paint();
  },

  setYear( input ) {
    const year = Math.round( Number( input.value ) );
    const rest = this.day.slice( 4 );
    // 29 February, in a year without one, is the 28th.
    const day = [ year + rest , year + "-02-28" ].find( ( each ) => ClockRules.valid( each ) && new Date( each + "T00:00:00Z" ).toISOString().startsWith( each ) );
    if ( day ) this.setDay( day );
    else input.value = this.year();
  },

  // The days the buttons jump to, by the place's own calendar.
  jumps() {
    const year = this.year();
    const zone = Places.current.timezone;
    const local = ( at ) => new Date( at + ClockRules.offset( zone , at ) * ClockRules.minute ).toISOString().slice( 0 , 10 );
    const seasons = SunMath.seasons( year );
    const south = Places.current.lat < 0;
    const changes = ClockRules.changesIn( zone , year );
    const day = ( found ) => ( found ? local( found.at ) : null );
    return {
      forward: day( changes.find( ( change ) => change.after > change.before ) ),
      longest: local( south ? seasons.december : seasons.june ),
      back: day( changes.find( ( change ) => change.after < change.before ) ),
      shortest: local( south ? seasons.june : seasons.december ),
    };
  },

  paint() {
    if ( !Places.current || Nav.current() !== "clocks" ) return;
    if ( !this.day ) this.day = ClockRules.now( Places.current.timezone ).day;
    if ( !this.opening ) this.open();
    const year = this.year();
    const policies = ClockRules.policies( Places.current.timezone , year );
    if ( !policies.changing ) this.shown = "current";
    const slider = Dom.get( "clocks-day" );
    slider.max = ClockRules.daysIn( year ) - 1;
    slider.value = ClockRules.dayOfYear( this.day );
    const dayText = ClockRules.dayText( this.day , { month: "long" } );
    slider.setAttribute( "aria-valuetext" , dayText );
    Dom.text( Dom.get( "clocks-day-text" ) , dayText );
    const time = Dom.get( "clocks-time" );
    time.value = this.minutes;
    time.setAttribute( "aria-valuetext" , ClockRules.minutesText( this.minutes ) );
    Dom.text( Dom.get( "clocks-time-text" ) , ClockRules.minutesText( this.minutes ) );
    Dom.get( "clocks-year" ).value = year;
    const jumps = this.jumps();
    Dom.all( "[data-clocks-jump]" ).forEach( ( button ) => {
      const day = jumps[ button.getAttribute( "data-clocks-jump" ) ];
      Dom.show( button , day !== null );
      if ( day === null ) return;
      Dom.text( button.querySelector( "[data-day]" ) , ClockRules.dayText( day , { weekday: undefined } ) );
      button.classList.toggle( "active" , day === this.day );
    } );
    const steady = Dom.get( "clocks-steady" );
    Dom.show( steady , !policies.changing );
    if ( !policies.changing ) Dom.text( steady , I18n.get( "clocks.steady" ).replace( "{place}" , Places.current.name ).replace( "{year}" , year ) );
    this.ids.forEach( ( id ) => {
      const seen = id === "current" || policies.changing;
      Dom.show( Dom.get( "clocks-card-" + id ) , seen );
      Dom.show( Dom.get( "clocks-chart-" + id ) , seen );
      if ( seen ) this.paintCard( policies[ id ] );
    } );
    Dom.show( Dom.get( "clocks-policy-choice" ) , policies.changing );
    Dom.get( "clocks-policy-" + this.shown ).checked = true;
    this.paintCharts( policies );
    this.paintGlobe( policies[ this.shown ] );
  },

  // A clock's day: the sun by it, and daylight either side of its noon.
  dayOn( policy , day ) {
    const sun = SunMath.day( Places.current , ClockRules.dayStart( policy , day ) );
    const noon = ClockRules.moments( policy , day , 720 ).at[ 0 ];
    const split = { before: 0 , after: 0 };
    if ( sun.light ) {
      split.before = Math.max( 0 , Math.min( noon , sun.light[ 1 ] ) - sun.light[ 0 ] );
      split.after = Math.max( 0 , sun.light[ 1 ] - Math.max( noon , sun.light[ 0 ] ) );
    }
    return { sun , split };
  },

  // The moment the chosen wall time stands for on a clock. A skipped time
  // stands for the moment the clocks jumped.
  moment( policy ) {
    const found = ClockRules.moments( policy , this.day , this.minutes );
    return { at: found.at.length ? found.at[ 0 ] : found.skipped.at , skipped: found.at.length === 0 , twice: found.at.length > 1 };
  },

  paintCard( policy ) {
    const card = Dom.get( "clocks-card-" + policy.id );
    const put = ( name , text ) => Dom.text( card.querySelector( "[data-is=" + name + "]" ) , text );
    const { sun , split } = this.dayOn( policy , this.day );
    const clock = ( at ) => ( at === null ? I18n.get( "sun.none" ) : ClockRules.time( at , policy.offsetAt( at ) ) );
    put( "sunrise" , clock( sun.sunrise ) );
    put( "sunset" , clock( sun.sunset ) );
    put( "before" , SunMath.lengthText( split.before ) );
    put( "after" , SunMath.lengthText( split.after ) );
    const moment = this.moment( policy );
    put( "offset" , ClockRules.offsetText( policy.offsetAt( moment.at ) ) );
    const state = SunMath.state( Places.current , moment.at );
    const words = moment.skipped ? I18n.get( "clocks.skipped" ) : I18n.get( "clocks.state_" + state );
    put( "state" , words.replace( "{time}" , ClockRules.minutesText( this.minutes ) ) );
    const icon = card.querySelector( "[data-is=icon]" );
    icon.className = "bi me-1 " + ( moment.skipped ? "bi-skip-forward" : { day: "bi-sun-fill" , twilight: "bi-sunrise" , night: "bi-moon-stars-fill" }[ state ] );
    Dom.show( card.querySelector( "[data-is=twice]" ) , moment.twice );
  },

  // Every day of the year, midnight at the top. Drawn again only for another
  // place or year; the marks move on their own.
  paintCharts( policies ) {
    const year = this.year();
    const key = Places.current.id + " " + year;
    const count = ClockRules.daysIn( year );
    if ( this.charted !== key ) {
      this.charted = key;
      this.ids.forEach( ( id ) => {
        const holder = Dom.get( "clocks-chart-" + id ).querySelector( "[data-is=chart]" );
        if ( id === "current" || policies.changing ) this.drawChart( holder , policies[ id ] , year , count );
      } );
    }
    const x = ClockRules.dayOfYear( this.day ) + 0.5;
    const y = this.minutes / 60;
    Dom.all( "#clocks-charts .sun-year" ).forEach( ( svg ) => {
      const [ day , time ] = svg.querySelectorAll( ".sun-mark" );
      day.setAttribute( "x1" , x );
      day.setAttribute( "x2" , x );
      time.setAttribute( "y1" , y );
      time.setAttribute( "y2" , y );
    } );
  },

  drawChart( holder , policy , year , count ) {
    const paths = { twilight: "" , light: "" };
    for ( let index = 0 ; index < count ; index += 1 ) {
      const day = ClockRules.addDays( year + "-01-01" , index );
      const { sun } = this.dayOn( policy , day );
      Object.keys( paths ).forEach( ( kind ) => DayStrip.pieces( sun[ kind ] , policy , day ).forEach( ( [ from , to ] ) => {
        // A hair wider than the day, so no seam shows between two.
        paths[ kind ] += "M" + index + " " + from.toFixed( 3 ) + "h1.05V" + to.toFixed( 3 ) + "h-1.05z";
      } ) );
    }
    const line = ( attrs , kind ) => SunMath.svg( "line" , Object.assign( { class: kind , x1: 0 , x2: count , y1: 0 , y2: 24 } , attrs ) );
    const months = Array.from( { length: 11 } , ( _ , month ) => ClockRules.dayOfYear( year + "-" + String( month + 2 ).padStart( 2 , "0" ) + "-01" ) );
    const svg = SunMath.svg( "svg" , { class: "sun-year" , viewBox: "0 0 " + count + " 24" , preserveAspectRatio: "none" , role: "img" ,
      "aria-label": I18n.get( "clocks.chart_label" ).replace( "{clock}" , I18n.get( "clocks.title_" + policy.id ) ).replace( "{year}" , year ) } , [
      SunMath.svg( "rect" , { class: "sun-night" , x: 0 , y: 0 , width: count , height: 24 } ),
      SunMath.svg( "path" , { class: "sun-twilight" , d: paths.twilight } ),
      SunMath.svg( "path" , { class: "sun-day" , d: paths.light } ),
      ...[ 6 , 12 , 18 ].map( ( hour ) => line( { y1: hour , y2: hour } , "sun-grid" ) ),
      ...months.map( ( day ) => line( { x1: day , x2: day } , "sun-grid" ) ),
      line( {} , "sun-mark" ),
      line( {} , "sun-mark sun-mark-time" ),
    ] );
    const dayAt = ( event ) => {
      const box = svg.getBoundingClientRect();
      const index = Math.floor( ( event.clientX - box.left ) / box.width * count );
      return ClockRules.addDays( year + "-01-01" , Math.max( 0 , Math.min( count - 1 , index ) ) );
    };
    svg.addEventListener( "click" , ( event ) => this.setDay( dayAt( event ) ) );
    svg.addEventListener( "pointermove" , ( event ) => this.read( policy , dayAt( event ) ) );
    svg.addEventListener( "pointerleave" , () => this.read( null ) );
    Dom.swap( holder , svg );
  },

  // The line under a chart: the day the pointer is over.
  read( policy , day ) {
    this.ids.forEach( ( id ) => {
      const note = Dom.get( "clocks-chart-" + id ).querySelector( "[data-is=note]" );
      if ( !policy || policy.id !== id ) return Dom.text( note , "\u00a0" );
      const { sun } = this.dayOn( policy , day );
      const clock = ( at ) => ( at === null ? I18n.get( "sun.none" ) : ClockRules.time( at , policy.offsetAt( at ) ) );
      return Dom.text( note , ClockRules.dayText( day ) + ": " + ( sun.always ? I18n.get( "sun.always_" + sun.always )
        : I18n.get( "clocks.reading" ).replace( "{sunrise}" , clock( sun.sunrise ) ).replace( "{sunset}" , clock( sun.sunset ) ) ) );
    } );
  },

  paintGlobe( policy ) {
    if ( !this.globe ) return;
    this.globe.setPlace( Places.current );
    this.globe.setTime( this.moment( policy ).at );
  },
};
