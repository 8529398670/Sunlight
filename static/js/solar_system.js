// The Solar system screen: where the planets really are on a day, seen from
// above the Sun's north, and which way the Earth leans.
const SolarSystem = {
  names: [ "Mercury" , "Venus" , "Earth" , "Mars" , "Jupiter" , "Saturn" , "Uranus" , "Neptune" ],
  // Each orbit's mean distance from the Sun, in Earth's.
  orbits: [ 0.387 , 0.723 , 1 , 1.524 , 5.203 , 9.537 , 19.19 , 30.07 ],
  sizes: [ 3 , 4.5 , 5 , 4 , 9 , 8 , 6.5 , 6.5 ],
  day: null,
  timer: null,

  init() {
    Dom.get( "solar-day" ).addEventListener( "input" , ( event ) => { this.stop(); this.go( ClockRules.addDays( this.day.slice( 0 , 4 ) + "-01-01" , Number( event.target.value ) ) ); } );
    Dom.get( "solar-date" ).addEventListener( "change" , ( event ) => {
      this.stop();
      if ( ClockRules.valid( event.target.value ) ) this.go( event.target.value );
      else event.target.value = this.day;
    } );
    Dom.onPress( Dom.get( "solar-today" ) , () => { this.stop(); this.go( this.today() ); } );
    Dom.onPress( Dom.get( "solar-play" ) , () => ( this.timer ? this.stop() : this.play() ) );
    this.paintPlay();
    window.addEventListener( "nav" , ( event ) => {
      if ( event.detail.screen !== "solar-system" ) return this.stop();
      return this.go( this.day || this.today() );
    } );
  },

  today() {
    return ClockRules.now( Intl.DateTimeFormat().resolvedOptions().timeZone ).day;
  },

  go( day ) {
    if ( !ClockRules.valid( day ) ) return this.stop();
    this.day = day;
    return this.paint();
  },

  // Three days a step, so a year passes in about ten seconds.
  play() {
    this.timer = window.setInterval( () => this.go( ClockRules.addDays( this.day , 3 ) ) , 80 );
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
    const year = Number( this.day.slice( 0 , 4 ) );
    const slider = Dom.get( "solar-day" );
    slider.max = ClockRules.daysIn( year ) - 1;
    slider.value = ClockRules.dayOfYear( this.day );
    const text = ClockRules.dayText( this.day , { month: "long" , year: "numeric" } );
    slider.setAttribute( "aria-valuetext" , text );
    Dom.text( Dom.get( "solar-day-text" ) , text );
    Dom.get( "solar-date" ).value = this.day;
    // Noon UTC stands for the day: nothing here moves far within one.
    const at = new Date( ClockRules.wall( this.day , 720 ) );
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

  // The latitude the Sun is straight above, north positive.
  overhead( at ) {
    return Astronomy.EquatorFromVector( Astronomy.RotateVector( Astronomy.Rotation_EQJ_EQD( at ) , Astronomy.GeoVector( Astronomy.Body.Sun , at , true ) ) ).dec;
  },

  // From the side, the Sun to the right: the pole leans toward it in that
  // half's summer.
  paintEarth( at , year ) {
    const svg = SunMath.svg;
    const lean = this.overhead( at );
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
    const north = now < seasons.march || now >= seasons.december ? 0 : now < seasons.june ? 1 : now < seasons.september ? 2 : 3;
    const names = [ "winter" , "spring" , "summer" , "autumn" ].map( ( name ) => I18n.get( "solar.season_" + name ) );
    Dom.text( Dom.get( "solar-north" ) , names[ north ] );
    Dom.text( Dom.get( "solar-south" ) , names[ ( north + 2 ) % 4 ] );
    const turns = Object.entries( seasons ).concat( [ [ "march" , SunMath.seasons( year + 1 ).march ] ] );
    const next = turns.find( ( [ , moment ] ) => moment > now );
    Dom.text( Dom.get( "solar-next" ) , I18n.get( "solar.turn_" + next[ 0 ] ) );
    Dom.text( Dom.get( "solar-next-date" ) , new Date( next[ 1 ] ).toLocaleString( [] , { dateStyle: "medium" , timeStyle: "short" } ) );
  },
};
