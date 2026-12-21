// The Today screen: the sun's day at the chosen place, and the week after it
// with Willy Weather's times beside the calculated ones.
const Today = {
  day: null,
  // What Willy Weather said about the chosen place: null until it answers.
  willy: null,
  span: 7,

  init() {
    Dom.get( "today-date" ).addEventListener( "change" , ( event ) => {
      if ( ClockRules.valid( event.target.value ) ) this.go( event.target.value );
      else event.target.value = this.day;
    } );
    Dom.onPress( Dom.get( "today-back" ) , () => this.go( ClockRules.addDays( this.day , -1 ) ) );
    Dom.onPress( Dom.get( "today-forward" ) , () => this.go( ClockRules.addDays( this.day , 1 ) ) );
    Dom.onPress( Dom.get( "today-now" ) , () => this.go( ClockRules.now( Places.current.timezone ).day ) );
    window.addEventListener( "place" , () => this.onPlace() );
    window.addEventListener( "nav" , ( event ) => { if ( event.detail.screen === "today" ) this.paint(); } );
    // The mark for now moves, and the day turns over, without a reload.
    window.setInterval( () => this.paint() , 60000 );
  },

  onPlace() {
    this.willy = null;
    if ( !Places.current ) return;
    this.day = ClockRules.now( Places.current.timezone ).day;
    this.paint();
    this.askWilly( Places.current );
  },

  go( day ) {
    if ( !ClockRules.valid( day ) ) return;
    this.day = day;
    this.paint();
  },

  async askWilly( place ) {
    let answer;
    try {
      answer = ( await Api.sunTimes( place.id ) ).willyweather;
    } catch ( error ) {
      answer = { state: "failed" , days: [] };
    }
    // Another place may have been chosen while it was asked.
    if ( Places.current !== place ) return;
    this.willy = answer;
    this.paint();
  },

  times( day ) {
    const place = Places.current;
    const policy = ClockRules.zonePolicy( place.timezone , day );
    return { policy , sun: SunMath.day( place , ClockRules.dayStart( policy , day ) ) };
  },

  paint() {
    if ( !Places.current || !this.day || Nav.current() !== "today" ) return;
    const place = Places.current;
    const { policy , sun } = this.times( this.day );
    const clock = ( at ) => ( at === null ? I18n.get( "sun.none" ) : ClockRules.time( at , policy.offsetAt( at ) ) );
    const now = ClockRules.now( place.timezone );
    Dom.get( "today-date" ).value = this.day;
    Dom.get( "today-now" ).disabled = this.day === now.day;
    Dom.text( Dom.get( "today-heading" ) , ClockRules.dayText( this.day , { weekday: "long" , month: "long" , year: "numeric" } ) );
    Dom.text( Dom.get( "today-first-light" ) , clock( sun.firstLight ) );
    Dom.text( Dom.get( "today-sunrise" ) , clock( sun.sunrise ) );
    Dom.text( Dom.get( "today-noon" ) , clock( sun.noon ) );
    Dom.text( Dom.get( "today-sunset" ) , clock( sun.sunset ) );
    Dom.text( Dom.get( "today-last-light" ) , clock( sun.lastLight ) );
    Dom.text( Dom.get( "today-length" ) , SunMath.lengthText( sun.length ) );
    Dom.text( Dom.get( "today-change" ) , this.changeText( sun ) );
    const always = Dom.get( "today-always" );
    Dom.show( always , sun.always !== "" );
    if ( sun.always ) Dom.text( always , I18n.get( "sun.always_" + sun.always ) );
    DayStrip.draw( Dom.get( "today-strip" ) , policy , this.day , sun , this.day === now.day ? now.minutes : null );
    this.paintWeek();
  },

  changeText( sun ) {
    const change = Math.round( ( sun.length - this.times( ClockRules.addDays( this.day , -1 ) ).sun.length ) / 1000 );
    const size = Math.abs( change );
    if ( size < 1 ) return I18n.get( "today.same" );
    return I18n.get( ( change > 0 ? "today.longer" : "today.shorter" ) + ( size < 60 ? "_seconds" : "" ) )
      .replace( "{minutes}" , Math.floor( size / 60 ) ).replace( "{seconds}" , size % 60 );
  },

  paintWeek() {
    const theirs = {};
    if ( this.willy ) this.willy.days.forEach( ( day ) => { theirs[ day.date ] = day; } );
    const rows = [];
    for ( let index = 0 ; index < this.span ; index += 1 ) {
      const day = ClockRules.addDays( this.day , index );
      if ( !ClockRules.valid( day ) ) break;
      const { policy , sun } = this.times( day );
      const cell = ( at , field ) => Dom.el( "td" , { children: [
        Dom.el( "span" , { class: "d-block" , text: at === null ? I18n.get( "sun.none" ) : ClockRules.time( at , policy.offsetAt( at ) ) } ),
        ...( theirs[ day ] && theirs[ day ][ field ] ? [ this.theirTime( theirs[ day ][ field ] ) ] : [] ),
      ] } );
      rows.push( Dom.el( "tr" , { children: [
        Dom.el( "td" , { text: ClockRules.dayText( day ) } ),
        cell( sun.firstLight , "first_light" ),
        cell( sun.sunrise , "sunrise" ),
        cell( sun.sunset , "sunset" ),
        cell( sun.lastLight , "last_light" ),
        Dom.el( "td" , { text: SunMath.lengthText( sun.length ) } ),
      ] } ) );
    }
    Dom.swap( Dom.get( "today-table" ).querySelector( "tbody" ) , ...rows );
    Pager.label( "today-table" );
    this.paintSource( rows.length );
  },

  theirTime( time ) {
    const [ hours , minutes ] = time.split( ":" ).map( Number );
    return Dom.el( "span" , { class: "d-block small text-body-secondary" , children: [
      Dom.el( "span" , { class: "visually-hidden" , text: I18n.get( "today.willy_name" ) + " " } ),
      Dom.el( "i" , { class: "bi bi-cloud-sun me-1" , attrs: { "aria-hidden": "true" } } ),
      Dom.el( "span" , { text: ClockRules.minutesText( hours * 60 + minutes ) } ),
    ] } );
  },

  // Whose the second times are, or why there are none.
  paintSource() {
    const note = Dom.get( "today-willy" );
    const state = this.willy ? this.willy.state : "waiting";
    Dom.show( note , state !== "off" );
    if ( state !== "ok" ) {
      Dom.swap( note , document.createTextNode( I18n.get( "today.willy_" + state ) ) );
      return;
    }
    Dom.swap( note ,
      Dom.el( "i" , { class: "bi bi-cloud-sun me-1" , attrs: { "aria-hidden": "true" } } ),
      document.createTextNode( I18n.get( "today.willy_ok" ) + " " ),
      Dom.el( "a" , { text: this.willy.location , attrs: { href: this.willy.url , target: "_blank" , rel: "noopener noreferrer" } } ) );
  },
};

// One day as a bar from midnight to midnight: night, twilight, daylight.
const DayStrip = {
  // The parts of a span that fall on a clock from 0 to 24 hours. What runs
  // past midnight comes back in at the other end.
  pieces( span , policy , day ) {
    if ( !span ) return [];
    const base = ClockRules.wall( day , 0 );
    const cuts = [ span[ 0 ] , ...policy.changes.map( ( change ) => change.at ).filter( ( at ) => at > span[ 0 ] && at < span[ 1 ] ) , span[ 1 ] ];
    const found = [];
    for ( let index = 0 ; index < cuts.length - 1 ; index += 1 ) {
      const offset = policy.offsetAt( ( cuts[ index ] + cuts[ index + 1 ] ) / 2 ) * ClockRules.minute;
      const from = ( cuts[ index ] + offset - base ) / 3600000;
      const to = ( cuts[ index + 1 ] + offset - base ) / 3600000;
      [ -24 , 0 , 24 ].forEach( ( shift ) => {
        const piece = [ Math.max( 0 , from + shift ) , Math.min( 24 , to + shift ) ];
        if ( piece[ 1 ] > piece[ 0 ] ) found.push( piece );
      } );
    }
    return found;
  },

  draw( holder , policy , day , sun , minutes ) {
    const bar = ( kind , [ from , to ] ) => SunMath.svg( "rect" , { class: "sun-" + kind , x: from * 10 , y: 0 , width: ( to - from ) * 10 , height: 24 } );
    const parts = [ bar( "night" , [ 0 , 24 ] ) ];
    this.pieces( sun.twilight , policy , day ).forEach( ( piece ) => parts.push( bar( "twilight" , piece ) ) );
    this.pieces( sun.light , policy , day ).forEach( ( piece ) => parts.push( bar( "day" , piece ) ) );
    if ( minutes !== null ) parts.push( SunMath.svg( "line" , { class: "sun-mark" , x1: minutes / 6 , x2: minutes / 6 , y1: 0 , y2: 24 } ) );
    Dom.swap( holder , SunMath.svg( "svg" , { class: "sun-strip" , viewBox: "0 0 240 24" , preserveAspectRatio: "none" , "aria-hidden": "true" } , parts ) );
  },
};
