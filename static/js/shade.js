// The Sun and shade screen: which parts of the Earth get the most and the
// least sun, over a year or on one day, and where the sun stands over the
// chosen place. The second place beside it is compare.js, and the other picture,
// the Earth on its way around the Sun, is orbit.js.
const Shade = {
  day: null,
  minutes: 720,
  globe: null,
  // What plays: "day", "year" or null.
  playing: null,
  timer: null,
  // "year" or "day": what the colors on the globe are for.
  bandsFor: "year",
  // Which picture: "globe" or "orbit".
  picture: "globe",

  init() {
    Dom.get( "shade-day" ).addEventListener( "input" , ( event ) => this.go( ClockRules.addDays( this.day.slice( 0 , 4 ) + "-01-01" , Number( event.target.value ) ) , this.minutes ) );
    Dom.get( "shade-time" ).addEventListener( "input" , ( event ) => this.go( this.day , Number( event.target.value ) ) );
    Dom.onPress( Dom.get( "shade-now" ) , () => { this.stop(); this.setNow(); this.paint(); } );
    Dom.all( "[data-shade-play]" ).forEach( ( button ) => Dom.onPress( button , () => this.play( button.getAttribute( "data-shade-play" ) ) ) );
    Dom.all( "[data-shade-day]" ).forEach( ( button ) => Dom.onPress( button , () => this.go( this.turn( button.getAttribute( "data-shade-day" ) ) , this.minutes ) ) );
    Dom.all( "[data-shade-time]" ).forEach( ( button ) => Dom.onPress( button , () => this.goToSun( button.getAttribute( "data-shade-time" ) ) ) );
    Dom.all( "input[name=shade-bands]" ).forEach( ( radio ) => radio.addEventListener( "change" , () => { this.bandsFor = radio.value; this.paint(); } ) );
    Dom.get( "shade-height" ).addEventListener( "input" , () => this.paint() );
    window.addEventListener( "place" , () => { this.stop(); this.day = null; this.paint(); } );
    window.addEventListener( "nav" , ( event ) => ( event.detail.screen === "shade" ? this.paint() : this.stop() ) );
    Dom.get( "shade-sky" ).addEventListener( "change" , () => this.paint() );
    Dom.onPress( Dom.get( "shade-side" ) , () => {
      if ( !this.globe ) return;
      // What this view is for is what the switch hides.
      Dom.get( "shade-sky" ).checked = true;
      this.globe.goToSide();
      this.paint();
    } );
    Dom.all( "input[name=shade-picture]" ).forEach( ( radio ) => radio.addEventListener( "change" , () => this.setPicture( radio.value ) ) );
    Dom.all( "input[name=shade-tab]" ).forEach( ( radio ) => radio.addEventListener( "change" , () => this.setTab( radio.value ) ) );
    Orbit.init();
    Compare.init();
  },

  setPicture( name ) {
    this.stop();
    this.picture = name;
    Dom.show( Dom.get( "shade-picture-of-globe" ) , name === "globe" );
    Dom.show( Dom.get( "shade-bands" ) , name === "globe" );
    Dom.show( Dom.get( "shade-options" ) , name === "globe" );
    Dom.show( Dom.get( "shade-picture-of-orbit" ) , name === "orbit" );
    Dom.show( Dom.get( "shade-orbit-controls" ) , name === "orbit" );
    Orbit.show( name === "orbit" );
    Orbit.paintNote();
    this.paint();
  },

  // Which panel a wide screen shows. A narrow one shows them all.
  setTab( name ) {
    Dom.get( "shade-tab-" + name ).checked = true;
    Dom.all( "[data-shade-panel]" ).forEach( ( panel ) => panel.classList.toggle( "shade-panel-shown" , panel.getAttribute( "data-shade-panel" ) === name ) );
  },

  setNow() {
    const now = ClockRules.now( Places.current.timezone );
    [ this.day , this.minutes ] = [ now.day , now.minutes ];
  },

  // Someone picked a moment, so nothing plays on.
  go( day , minutes ) {
    this.stop();
    [ this.day , this.minutes ] = [ day , minutes ];
    this.paint();
  },

  // The day at the place of an equinox or a solstice this year.
  turn( name ) {
    return ClockRules.local( Places.current.timezone , SunMath.seasons( Number( this.day.slice( 0 , 4 ) ) )[ name ] ).day;
  },

  sunDay() {
    const place = Places.current;
    return SunMath.day( place , ClockRules.dayStart( ClockRules.zonePolicy( place.timezone , this.day ) , this.day ) );
  },

  // To this day's sunrise, noon or sunset. A sunset past midnight is on the
  // next day's clock.
  goToSun( name ) {
    const at = this.sunDay()[ name ];
    if ( at === null ) return;
    const local = ClockRules.local( Places.current.timezone , at );
    this.go( local.day , local.minutes );
  },

  play( what ) {
    const before = this.playing;
    this.stop();
    if ( before === what ) return;
    this.playing = what;
    if ( this.picture === "orbit" ) {
      const year = this.day.slice( 0 , 4 );
      Orbit.play( what , this.moment().at , ( at ) => this.follow( at , year ) );
    } else {
      this.timer = window.setInterval( () => this.step() , 80 );
    }
    this.paintPlay();
  },

  stop() {
    window.clearInterval( this.timer );
    Orbit.stop();
    this.playing = null;
    this.paintPlay();
  },

  // The orbit plays by itself, and the rest of the screen follows it. A year
  // that ends starts again: this answers the moment to go on from.
  follow( at , year ) {
    let now = at;
    if ( ClockRules.local( Places.current.timezone , now ).day.slice( 0 , 4 ) !== year ) now -= ClockRules.daysIn( Number( year ) ) * ClockRules.day;
    const local = ClockRules.local( Places.current.timezone , now );
    [ this.day , this.minutes ] = [ local.day , local.minutes ];
    this.paint();
    return now;
  },

  // Ten minutes, or two days: each goes round in about fifteen seconds.
  step() {
    if ( this.playing === "day" ) {
      this.minutes = ( Math.floor( this.minutes / 10 ) * 10 + 10 ) % 1440;
    } else {
      const year = this.day.slice( 0 , 4 );
      this.day = ClockRules.addDays( year + "-01-01" , ( ClockRules.dayOfYear( this.day ) + 2 ) % ClockRules.daysIn( Number( year ) ) );
    }
    this.paint();
  },

  paintPlay() {
    Dom.all( "[data-shade-play]" ).forEach( ( button ) => {
      const what = button.getAttribute( "data-shade-play" );
      const on = this.playing === what;
      button.querySelector( "i" ).className = "bi " + ( on ? "bi-pause-fill" : "bi-play-fill" );
      Dom.text( button.querySelector( "span" ) , I18n.get( on ? "shade.pause" : "shade.play_" + what ) );
    } );
  },

  async open() {
    this.opening = true;
    const globe = await Globe.create( "shade" );
    if ( !globe ) return;
    const style = window.getComputedStyle( document.documentElement );
    globe.pinColors = [ "--place-one" , "--place-two" ].map( ( name ) => style.getPropertyValue( name ).trim() );
    globe.onPick( ( spot ) => { this.setTab( "compare" ); Compare.pickSpot( spot ); } );
    this.globe = globe;
    this.sky = new GlobeSky( globe );
    this.paint();
  },

  // Sunlight over a year at the top of the air, for a latitude in degrees, as
  // a share of full sun: the mean over the year of each day's mean.
  yearly( latitude ) {
    const steps = 73;
    let sum = 0;
    for ( let step = 0 ; step < steps ; step += 1 ) sum += SunMath.share( latitude , 23.44 * Math.sin( 2 * Math.PI * ( step + 0.5 ) / steps ) );
    return sum / steps;
  },

  // The sunniest and least sunny tenth of the Earth, then the rest of the
  // sunniest and least sunny three tenths, by area. A row of the picture
  // stands for less ground the nearer it is to a pole. sunAt answers how much
  // sun a latitude gets.
  kinds( rows , sunAt ) {
    const all = Array.from( { length: rows } , ( _ , row ) => {
      const latitude = 90 - 180 * ( row + 0.5 ) / rows;
      return { row , sun: sunAt( latitude ) , area: Math.cos( latitude * Math.PI / 180 ) };
    } ).sort( ( a , b ) => b.sun - a.sun );
    const whole = all.reduce( ( sum , each ) => sum + each.area , 0 );
    const kinds = new Array( rows ).fill( "" );
    let passed = 0;
    all.forEach( ( each ) => {
      const share = ( passed + each.area / 2 ) / whole;
      passed += each.area;
      kinds[ each.row ] = share <= 0.1 ? "most" : share <= 0.3 ? "more" : share >= 0.9 ? "least" : share >= 0.7 ? "less" : "";
    } );
    return kinds;
  },

  bands( sunAt ) {
    const canvas = Dom.el( "canvas" , { attrs: { width: 4 , height: 720 } } );
    const pen = canvas.getContext( "2d" );
    const style = window.getComputedStyle( document.documentElement );
    pen.globalAlpha = 0.6;
    this.kinds( canvas.height , sunAt ).forEach( ( kind , row ) => {
      if ( !kind ) return;
      pen.fillStyle = style.getPropertyValue( "--sun-band-" + kind ).trim();
      pen.fillRect( 0 , row , canvas.width , 1 );
    } );
    return canvas.toDataURL();
  },

  // Drawn again only once the sun has moved half a degree north or south, and
  // one at a time: while one loads, only the newest after it is kept.
  async paintBands() {
    const tilt = Math.round( SunMath.overhead( new Date( ClockRules.wall( this.day , 720 ) ) ).latitude * 2 ) / 2;
    this.bandsWanted = this.bandsFor === "year" ? "year" : tilt;
    if ( this.covering ) return;
    this.covering = true;
    try {
      while ( this.bandsShown !== this.bandsWanted ) {
        const wanted = this.bandsWanted;
        await this.globe.cover( this.bands( wanted === "year" ? this.yearly : ( latitude ) => SunMath.share( latitude , wanted ) ) );
        this.bandsShown = wanted;
      }
    } finally {
      this.covering = false;
    }
  },

  // The moment the day and time stand for at the place, on its own clock.
  moment() {
    const policy = ClockRules.zonePolicy( Places.current.timezone , this.day );
    const found = ClockRules.moments( policy , this.day , this.minutes );
    return { policy , at: found.at.length ? found.at[ 0 ] : found.skipped.at };
  },

  paint() {
    if ( !Places.current || Nav.current() !== "shade" ) return;
    if ( !this.day ) this.setNow();
    if ( !this.opening && this.picture === "globe" ) this.open();
    const place = Places.current;
    const year = Number( this.day.slice( 0 , 4 ) );
    const { policy , at } = this.moment();
    const slider = Dom.get( "shade-day" );
    slider.max = ClockRules.daysIn( year ) - 1;
    slider.value = ClockRules.dayOfYear( this.day );
    const dayText = ClockRules.dayText( this.day , { month: "short" , weekday: undefined } );
    slider.setAttribute( "aria-valuetext" , dayText );
    Dom.text( Dom.get( "shade-day-text" ) , dayText );
    const time = Dom.get( "shade-time" );
    time.value = this.minutes;
    // What the clock really says, also inside a skipped hour.
    const timeText = ClockRules.time( at , policy.offsetAt( at ) );
    time.setAttribute( "aria-valuetext" , timeText );
    Dom.text( Dom.get( "shade-time-text" ) , timeText );
    const sun = this.sunDay();
    Dom.all( "[data-shade-time]" ).forEach( ( button ) => { button.disabled = sun[ button.getAttribute( "data-shade-time" ) ] === null; } );
    Dom.all( "[data-shade-day]" ).forEach( ( button ) => button.classList.toggle( "active" , this.turn( button.getAttribute( "data-shade-day" ) ) === this.day ) );
    this.paintCompass( place , policy , at );
    Compare.paint( this.day );
    this.paintWhy( new Date( at ) );
    if ( this.picture === "orbit" ) Orbit.set( at );
    else if ( this.globe ) {
      this.globe.setPlace( place );
      this.globe.setOther( Compare.other );
      this.globe.setTime( at );
      this.sky.show( Dom.get( "shade-sky" ).checked );
      this.sky.set( SunMath.above( "Sun" , new Date( at ) ) , SunMath.above( "Moon" , new Date( at ) ) );
      this.paintBands();
    }
  },

  // Why the bands on the globe are where they are, in words and numbers.
  paintWhy( at ) {
    const sun = SunMath.overhead( at );
    const lean = Math.abs( sun.latitude ).toFixed( 1 );
    const word = ( name ) => I18n.get( "sky." + name );
    const leaning = Number( lean ) < 1 ? "why_level" : sun.latitude > 0 ? "why_north" : "why_south";
    Dom.text( Dom.get( "shade-why-lean" ) , word( leaning ).replace( "{degrees}" , lean ).replace( "{where}" , GlobeSky.where( sun.latitude , 1 ) ) );
    Dom.text( Dom.get( "shade-why-bands" ) , word( "why_bands_" + this.bandsFor ) );
    Dom.swap( Dom.get( "shade-why-table" ).querySelector( "tbody" ) , ...[ 60 , 0 , -60 ].map( ( latitude ) => {
      const height = 90 - Math.abs( latitude - sun.latitude );
      const hours = SunMath.halfDay( latitude , sun.latitude ) * 24 / Math.PI;
      return Dom.el( "tr" , { children: [ GlobeSky.where( latitude ) , Math.round( height ) + "°" , SunMath.lengthText( hours * 3600000 ) ].map( ( text ) => Dom.el( "td" , { text } ) ) } );
    } ) );
    const moon = SunMath.moon( at );
    Dom.text( Dom.get( "shade-why-moon" ) , word( "why_moon" ).replace( "{phase}" , word( "phase_" + moon.phase ) ).replace( "{percent}" , Math.round( moon.lit * 100 ) )
      .replace( "{where}" , GlobeSky.where( SunMath.above( "Moon" , at ).latitude , 1 ) ) );
  },

  // How long a shadow is, for the height of what casts it, or null with the
  // sun down.
  shadow( tall , height ) {
    return height > 0.1 ? tall / Math.tan( height * Math.PI / 180 ) : null;
  },

  paintCompass( place , policy , at ) {
    const sun = SunMath.position( place , at );
    const day = SunMath.day( place , ClockRules.dayStart( policy , this.day ) );
    const up = sun.height > 0;
    const degrees = ( value ) => Math.round( value ) + "°";
    Dom.text( Dom.get( "shade-direction" ) , SunMath.compass( sun.direction ) + " (" + degrees( sun.direction ) + ")" );
    Dom.text( Dom.get( "shade-altitude" ) , up ? degrees( sun.height ) : I18n.get( "shade.down" ) );
    const tall = Number( Dom.get( "shade-height" ).value );
    const long = tall > 0 ? this.shadow( tall , sun.height ) : null;
    const away = ( sun.direction + 180 ) % 360;
    Dom.text( Dom.get( "shade-length" ) , long === null ? I18n.get( "sun.none" ) : long.toLocaleString( [] , { maximumFractionDigits: long < 100 ? 1 : 0 } ) );
    Dom.text( Dom.get( "shade-toward" ) , long === null ? I18n.get( "sun.none" ) : SunMath.compass( away ) );

    // Seen from above, north up: the horizon is the rim, overhead the middle.
    const spot = ( direction , height ) => {
      const reach = 90 - Math.max( 0 , height );
      return [ reach * Math.sin( direction * Math.PI / 180 ) , -reach * Math.cos( direction * Math.PI / 180 ) ];
    };
    const svg = SunMath.svg;
    const parts = [
      svg( "circle" , { class: "sun-dial" , r: 90 } ),
      svg( "circle" , { class: "sun-dial-ring" , r: 60 } ),
      svg( "circle" , { class: "sun-dial-ring" , r: 30 } ),
    ];
    [ "n" , "ne" , "e" , "se" , "s" , "sw" , "w" , "nw" ].forEach( ( name , index ) => {
      const [ x , y ] = spot( index * 45 , 0 );
      if ( index % 2 ) parts.push( svg( "line" , { class: "sun-dial-ring" , x1: x * 0.94 , y1: y * 0.94 , x2: x , y2: y } ) );
      else parts.push( svg( "text" , { class: "sun-dial-text" , x: x * 1.12 , y: y * 1.12 } , [ I18n.get( "sun.compass_" + name ) ] ) );
    } );
    if ( day.light ) {
      const points = [];
      for ( let step = 0 ; step <= 96 ; step += 1 ) {
        const where = SunMath.position( place , day.light[ 0 ] + ( day.light[ 1 ] - day.light[ 0 ] ) * step / 96 );
        points.push( spot( where.direction , where.height ).map( ( value ) => value.toFixed( 2 ) ).join( "," ) );
      }
      parts.push( svg( "polyline" , { class: "sun-path" , points: points.join( " " ) } ) );
    }
    if ( up ) {
      const [ x , y ] = spot( sun.direction , sun.height );
      // The shadow's reach is squeezed to fit: the number beside it is exact.
      const ratio = Math.min( 1 , 1 / Math.tan( Math.max( 1 , sun.height ) * Math.PI / 180 ) / 4 );
      const reach = 8 + 74 * ratio;
      parts.push(
        svg( "line" , { class: "sun-shadow" , x1: 0 , y1: 0 , x2: reach * Math.sin( away * Math.PI / 180 ) , y2: -reach * Math.cos( away * Math.PI / 180 ) } ),
        svg( "line" , { class: "sun-ray" , x1: 0 , y1: 0 , x2: x , y2: y } ),
        svg( "circle" , { class: "sun-disc" , cx: x , cy: y , r: 7 } ) );
    }
    parts.push( svg( "circle" , { class: "sun-post" , r: 3 } ) );
    Dom.swap( Dom.get( "shade-compass" ) , svg( "svg" , { class: "sun-compass" , viewBox: "-112 -112 224 224" , role: "img" ,
      "aria-label": I18n.get( "shade.compass_label" ) } , parts ) );
  },
};
