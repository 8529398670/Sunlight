// The Earth on its way around the Sun, turning on its own axis: the second
// picture of the Sun and shade screen (shade.js), at the same day and time.
//
// Real: the Earth's place on its orbit, the orbit's shape, the lean, which side
// faces the Sun and which way the Earth is turned. Not real: the sizes. At its
// true size the Earth would be a 23,000th of the way to the Sun.
//
// Lengths are in the Earth's mean distance from the Sun. x and y lie in the
// orbit, x toward the March equinox, and z is its north. The planes and dots
// are drawn on a 2D canvas; the Earth itself is a ball painted by WebGL on a
// canvas out of sight and copied over.
const Orbit = {
  sun: 0.17,
  earth: 0.15,
  ghost: 0.07,
  lean: 23.44 * Math.PI / 180,
  // Half the angle seen from top to bottom.
  half: 17.5 * Math.PI / 180,
  // How long a played day takes, and how fast the Earth turns while whole days
  // are skipped, in seconds.
  daySeconds: 15,
  turnSeconds: 2,

  shown: false,
  at: null,
  // How far the Earth is past where it was at this.at, in days, while a year
  // plays: days are skipped whole, and this keeps it moving smoothly.
  ahead: 0,
  playing: null,
  view: { mode: "whole" , around: 0 , above: 0.45 , zoom: 1 },
  years: {},

  init() {
    this.holder = Dom.get( "orbit-picture" );
    this.canvas = Dom.get( "orbit-canvas" );
    this.pen = this.canvas.getContext( "2d" );
    Dom.all( "[data-orbit-view]" ).forEach( ( button ) => Dom.onPress( button , () => this.look( button.getAttribute( "data-orbit-view" ) ) ) );
    Dom.get( "orbit-speed" ).addEventListener( "change" , () => this.paintNote() );
    new ResizeObserver( () => this.draw() ).observe( this.holder );
    this.watchPointer();
    this.canvas.addEventListener( "keydown" , ( event ) => {
      const turn = { ArrowLeft: [ -0.1 , 0 ] , ArrowRight: [ 0.1 , 0 ] , ArrowUp: [ 0 , 0.1 ] , ArrowDown: [ 0 , -0.1 ] }[ event.key ];
      const zoom = { "+": 0.85 , "=": 0.85 , "-": 1.18 }[ event.key ];
      if ( ( !turn && !zoom ) || event.ctrlKey || event.metaKey || event.altKey ) return;
      event.preventDefault();
      if ( turn ) this.turn( ...turn );
      else this.zoom( zoom );
    } );
  },

  show( shown ) {
    this.shown = shown;
    if ( shown && !this.ball ) this.ball = new EarthBall( () => this.draw() );
  },

  // The camera: the whole orbit, the Earth close up, or from straight above.
  look( mode ) {
    this.view = { mode , around: 0 , above: { whole: 0.45 , earth: 0.2 , above: 1.55 }[ mode ] , zoom: 1 };
    this.draw();
  },

  turn( around , above ) {
    this.view.around += around;
    this.view.above = Math.max( -1.55 , Math.min( 1.55 , this.view.above + above ) );
    this.draw();
  },

  zoom( by ) {
    this.view.zoom = Math.max( 0.25 , Math.min( 2.5 , this.view.zoom * by ) );
    this.draw();
  },

  watchPointer() {
    const down = new Map();
    const apart = () => {
      const [ one , two ] = [ ...down.values() ];
      return Math.hypot( one.x - two.x , one.y - two.y );
    };
    this.canvas.addEventListener( "pointerdown" , ( event ) => {
      this.canvas.setPointerCapture( event.pointerId );
      down.set( event.pointerId , { x: event.clientX , y: event.clientY } );
    } );
    this.canvas.addEventListener( "pointermove" , ( event ) => {
      const last = down.get( event.pointerId );
      if ( !last ) return;
      const next = { x: event.clientX , y: event.clientY };
      const before = down.size === 2 ? apart() : 0;
      down.set( event.pointerId , next );
      if ( down.size === 1 ) this.turn( ( last.x - next.x ) * 0.006 , ( next.y - last.y ) * 0.006 );
      else if ( before && apart() ) this.zoom( before / apart() );
    } );
    [ "pointerup" , "pointercancel" ].forEach( ( name ) => this.canvas.addEventListener( name , ( event ) => down.delete( event.pointerId ) ) );
    this.canvas.addEventListener( "wheel" , ( event ) => {
      event.preventDefault();
      this.zoom( Math.exp( Math.max( -60 , Math.min( 60 , event.deltaY ) ) * 0.004 ) );
    } , { passive: false } );
  },

  // Days a second while a year plays.
  speed() {
    return Number( Dom.get( "orbit-speed" ).value );
  },

  // tick runs now and then with the moment reached, for the rest of the screen.
  play( what , at , tick ) {
    this.at = at;
    this.ahead = 0;
    this.playing = what;
    let [ last , told ] = [ null , 0 ];
    const step = ( now ) => {
      if ( this.playing !== what ) return;
      // A tab that was out of sight does not jump ahead.
      const passed = last === null ? 0 : Math.min( 0.1 , ( now - last ) / 1000 );
      last = now;
      this.advance( what , passed );
      if ( now - told > 100 ) {
        told = now;
        const wanted = tick( this.at );
        if ( wanted !== undefined ) this.at = wanted;
      }
      this.draw();
      this.frame = window.requestAnimationFrame( step );
    };
    this.frame = window.requestAnimationFrame( step );
    this.paintNote();
  },

  advance( what , seconds ) {
    const speed = this.speed();
    if ( what === "day" || speed <= 1 ) {
      this.at += seconds * ( what === "day" ? 1 / this.daySeconds : speed ) * ClockRules.day;
      return;
    }
    // Too fast to see it turn: whole days are skipped, so each picture is
    // still a real moment, and the Earth turns at a pace the eye can follow.
    const turned = seconds / this.turnSeconds;
    this.at += turned * ClockRules.day;
    this.ahead += seconds * speed - turned;
    const whole = Math.floor( this.ahead );
    this.at += whole * ClockRules.day;
    this.ahead -= whole;
  },

  stop() {
    if ( !this.playing ) return;
    window.cancelAnimationFrame( this.frame );
    this.playing = null;
    this.ahead = 0;
    this.paintNote();
  },

  paintNote() {
    const speed = this.speed();
    Dom.text( Dom.get( "orbit-note" ) , speed > 1
      ? I18n.get( "orbit.note_skip" ).replace( "{seconds}" , this.turnSeconds ).replace( "{turns}" , speed )
      : I18n.get( "orbit.note_real" ) );
  },

  // A moment to show, while nothing plays.
  set( at ) {
    if ( !this.playing ) this.at = at;
    this.paintFacts();
    this.draw();
  },

  paintFacts() {
    const at = new Date( this.at );
    const word = ( name ) => I18n.get( "orbit." + name );
    const away = Astronomy.HelioVector( Astronomy.Body.Earth , at ).Length();
    const lean = SunMath.overhead( at ).latitude;
    const degrees = Math.abs( lean ).toFixed( 1 );
    const north = SunMath.season( at );
    const season = ( index ) => I18n.get( "solar.season_" + [ "winter" , "spring" , "summer" , "autumn" ][ index % 4 ] );
    Dom.text( Dom.get( "orbit-lean" ) , word( Number( degrees ) < 1 ? "lean_level" : lean > 0 ? "lean_toward" : "lean_away" ).replace( "{degrees}" , degrees ) );
    Dom.text( Dom.get( "orbit-season" ) , word( "season" ).replace( "{north}" , season( north ) ).replace( "{south}" , season( north + 2 ) ) );
    Dom.text( Dom.get( "orbit-distance" ) , word( "distance" )
      .replace( "{distance}" , ( away * Astronomy.KM_PER_AU / 1e6 ).toLocaleString( [] , { minimumFractionDigits: 1 , maximumFractionDigits: 1 } ) )
      .replace( "{speed}" , ( 29.785 * Math.sqrt( 2 / away - 1 ) ).toLocaleString( [] , { minimumFractionDigits: 1 , maximumFractionDigits: 1 } ) ) );
  },

  // Where the Earth is, seen from the Sun.
  spot( at ) {
    const { x , y , z } = Astronomy.Ecliptic( Astronomy.HelioVector( Astronomy.Body.Earth , new Date( at ) ) ).vec;
    return [ x , y , z ];
  },

  // The orbit of a year, its months and its four turning points.
  year( year ) {
    if ( this.years[ year ] ) return this.years[ year ];
    const [ start , end ] = [ Date.UTC( year , 0 , 1 ) , Date.UTC( year + 1 , 0 , 1 ) ];
    const count = 240;
    const found = {
      path: Array.from( { length: count + 1 } , ( _ , step ) => {
        const at = start + ( end - start ) * step / count;
        return { at , spot: this.spot( at ) };
      } ),
      months: Array.from( { length: 12 } , ( _ , month ) => {
        const at = Date.UTC( year , month , 1 );
        return { spot: this.spot( at ) , name: new Date( at ).toLocaleDateString( [] , { month: "short" , timeZone: "UTC" } ) };
      } ),
      turns: Object.entries( SunMath.seasons( year ) ).map( ( [ name , at ] ) => ( { name , at , spot: this.spot( at ) } ) ),
    };
    this.years[ year ] = found;
    return found;
  },

  // From the Earth's own directions, z its axis and x toward the March
  // equinox, to the orbit's, and back.
  fromEquator( [ x , y , z ] ) {
    const [ sin , cos ] = [ Math.sin( this.lean ) , Math.cos( this.lean ) ];
    return [ x , y * cos + z * sin , z * cos - y * sin ];
  },

  toEquator( [ x , y , z ] ) {
    const [ sin , cos ] = [ Math.sin( this.lean ) , Math.cos( this.lean ) ];
    return [ x , y * cos - z * sin , y * sin + z * cos ];
  },

  // The camera for this frame. ahead points into the picture.
  camera( width , height , target ) {
    const { mode , around , above , zoom } = this.view;
    const out = [ Math.cos( above ) * Math.cos( around ) , Math.cos( above ) * Math.sin( around ) , Math.sin( above ) ];
    const right = [ -Math.sin( around ) , Math.cos( around ) , 0 ];
    const ahead = out.map( ( value ) => -value );
    const up = Orbit.cross( right , ahead );
    const focus = height / 2 / Math.tan( this.half );
    const camera = { right , up , ahead , focus , target , middle: [ width / 2 , height / 2 ] };
    if ( mode === "earth" ) {
      camera.far = zoom * this.earth * focus / ( 0.3 * Math.min( width , height ) );
      return camera;
    }
    // As near as the whole orbit, with its names, fits the frame.
    const rim = Array.from( { length: 48 } , ( _ , step ) => [ 1.22 * Math.cos( step * Math.PI / 24 ) , 1.22 * Math.sin( step * Math.PI / 24 ) , 0 ] );
    const box = () => {
      const seen = rim.map( ( spot ) => this.project( camera , spot ) );
      const [ xs , ys ] = [ seen.map( ( spot ) => spot.x ) , seen.map( ( spot ) => spot.y ) ];
      return { wide: Math.max( ...xs ) - Math.min( ...xs ) , low: Math.min( ...ys ) , high: Math.max( ...ys ) };
    };
    let [ near , far ] = [ 1.5 , 30 ];
    for ( let step = 0 ; step < 18 ; step += 1 ) {
      camera.far = ( near + far ) / 2;
      const { wide , low , high } = box();
      if ( wide <= width && high - low + 50 <= height ) far = camera.far;
      else near = camera.far;
    }
    camera.far = far;
    const { wide , low , high } = box();
    camera.middle[ 1 ] += ( height - low - high ) / 2;
    // Off the middle by as much as the facts in the corner need.
    const side = ( width - wide ) / 2;
    const facts = Math.max( ...[ ...Dom.get( "orbit-facts" ).children ].map( ( line ) => line.offsetWidth ) );
    camera.middle[ 0 ] += Math.max( 0 , Math.min( side , facts - side ) );
    camera.far = far * zoom;
    return camera;
  },

  // Where a spot is on the canvas, how deep, and how many pixels a length of 1
  // is there.
  project( camera , spot ) {
    const from = [ 0 , 1 , 2 ].map( ( axis ) => spot[ axis ] - camera.target[ axis ] );
    const depth = Orbit.dot( from , camera.ahead ) + camera.far;
    const scale = camera.focus / Math.max( 0.01 , depth );
    return { x: camera.middle[ 0 ] + Orbit.dot( from , camera.right ) * scale , y: camera.middle[ 1 ] - Orbit.dot( from , camera.up ) * scale , depth , scale };
  },

  draw() {
    if ( !this.shown || this.at === null || !Places.current ) return;
    const [ width , height ] = [ this.holder.clientWidth , this.holder.clientHeight ];
    if ( !width || !height ) return;
    const sharp = Math.min( 2 , window.devicePixelRatio || 1 );
    if ( this.canvas.width !== Math.round( width * sharp ) || this.canvas.height !== Math.round( height * sharp ) ) {
      this.canvas.width = Math.round( width * sharp );
      this.canvas.height = Math.round( height * sharp );
    }
    if ( !this.colors ) {
      const style = window.getComputedStyle( document.documentElement );
      this.colors = Object.fromEntries( Object.entries( { sun: "--sky-sun" , line: "--sky-line" , place: "--place-one" } ).map( ( [ name , from ] ) => [ name , style.getPropertyValue( from ).trim() ] ) );
    }
    const pen = this.pen;
    pen.setTransform( sharp , 0 , 0 , sharp , 0 , 0 );
    pen.clearRect( 0 , 0 , width , height );
    this.drawStars( width , height );

    const now = this.at + this.ahead * ClockRules.day;
    const spot = this.spot( now );
    const close = this.view.mode === "earth";
    const camera = this.camera( width , height , close ? spot : [ 0 , 0 , 0 ] );
    const year = this.year( new Date( now ).getUTCFullYear() );
    const turned = Astronomy.SiderealTime( new Date( this.at ) ) * Math.PI / 12;
    const ghosts = year.turns.filter( ( turn ) => Orbit.apart( turn.spot , spot ) > this.earth + this.ghost * 1.3 );

    // The farthest first, so what is nearer covers it.
    const things = [];
    this.names = [];
    const add = ( at , draw ) => {
      const seen = this.project( camera , at );
      if ( seen.depth > 0.05 ) things.push( { depth: seen.depth , draw: () => draw( seen ) } );
    };
    const balls = [ { spot , size: this.earth } , ...ghosts.map( ( ghost ) => ( { spot: ghost.spot , size: this.ghost } ) ) ];
    year.path.slice( 1 ).forEach( ( end , index ) => {
      const start = year.path[ index ];
      const middle = start.spot.map( ( value , axis ) => ( value + end.spot[ axis ] ) / 2 );
      if ( balls.some( ( ball ) => Orbit.apart( ball.spot , middle ) < ball.size ) ) return;
      add( middle , () => this.line( camera , start.spot , end.spot , this.colors.line , end.at <= now ? 0.9 : 0.3 , end.at <= now ? 2.5 : 1.5 ) );
    } );
    add( [ 0 , 0 , 0 ] , ( seen ) => this.drawSun( seen ) );
    year.months.filter( ( month ) => Orbit.apart( month.spot , spot ) > this.earth * 1.3 ).forEach( ( month ) => add( month.spot , () => this.drawMonth( camera , month ) ) );
    ghosts.forEach( ( ghost ) => add( ghost.spot , ( seen ) => {
      this.drawEarth( camera , seen , ghost.spot , this.ghost , turned , 0.6 );
      const day = ClockRules.local( Places.current.timezone , ghost.at ).day;
      this.text( I18n.get( "shade.turn_" + ghost.name ) + "\n" + ClockRules.dayText( day , { weekday: undefined } ) , seen.x , seen.y + this.ghost * seen.scale + 16 , { rank: 2 } );
    } ) );
    add( spot , ( seen ) => {
      this.drawEarth( camera , seen , spot , this.earth , turned , 1 );
      this.drawPlace( camera , seen , turned , close );
    } );
    // Sunlight on its way to the Earth.
    const toward = Orbit.unit( spot.map( ( value ) => -value ) );
    const along = ( far ) => spot.map( ( value , axis ) => value + toward[ axis ] * far );
    const middle = along( 0.5 );
    if ( close ) add( along( this.earth * 1.6 ) , () => this.drawSunArrow( camera , along( this.earth * 1.2 ) , along( this.earth * 1.75 ) ) );
    else add( middle , () => this.line( camera , along( this.earth * 1.05 ) , along( Orbit.apart( spot , [ 0 , 0 , 0 ] ) - this.sun * 1.15 ) , this.colors.sun , 0.55 , 1.5 , [ 5 , 5 ] ) );
    things.sort( ( one , two ) => two.depth - one.depth ).forEach( ( thing ) => thing.draw() );
    this.drawNames();
  },

  line( camera , from , to , color , alpha , width , dash = [] ) {
    const [ start , end ] = [ this.project( camera , from ) , this.project( camera , to ) ];
    if ( start.depth <= 0.05 || end.depth <= 0.05 ) return;
    const pen = this.pen;
    pen.save();
    pen.globalAlpha = alpha;
    pen.strokeStyle = color;
    pen.lineWidth = width;
    pen.lineCap = dash.length ? "butt" : "round";
    pen.setLineDash( dash );
    pen.beginPath();
    pen.moveTo( start.x , start.y );
    pen.lineTo( end.x , end.y );
    pen.stroke();
    pen.restore();
  },

  // Names are drawn last, the ones that matter most (a low rank) first. One
  // that would cover another, or the facts in the corner, is left out.
  text( words , x , y , { rank = 1 , alpha = 1 , align = "center" } = {} ) {
    this.names.push( { words , x , y , rank , alpha , align } );
  },

  drawNames() {
    const facts = Dom.get( "orbit-facts" );
    const taken = [ ...facts.children ].map( ( line ) => ( { left: line.offsetLeft , right: line.offsetLeft + line.offsetWidth , top: line.offsetTop , bottom: line.offsetTop + line.offsetHeight } ) )
      .map( ( box ) => ( { ...box , left: box.left + facts.offsetLeft , right: box.right + facts.offsetLeft , top: box.top + facts.offsetTop , bottom: box.bottom + facts.offsetTop } ) );
    this.pen.font = "600 13px sans-serif";
    this.names.sort( ( one , two ) => one.rank - two.rank ).forEach( ( name ) => {
      const lines = name.words.split( "\n" );
      const wide = Math.max( ...lines.map( ( line ) => this.pen.measureText( line ).width ) );
      const left = name.align === "left" ? name.x : name.x - wide / 2;
      const box = { left , right: left + wide , top: name.y - 8 , bottom: name.y + 8 + 15 * ( lines.length - 1 ) };
      if ( taken.some( ( other ) => box.left < other.right && box.right > other.left && box.top < other.bottom && box.bottom > other.top ) ) return;
      taken.push( box );
      lines.forEach( ( line , index ) => this.write( line , name.x , name.y + 15 * index , index ? 0.75 : name.alpha , name.align ) );
    } );
  },

  write( words , x , y , alpha , align ) {
    const pen = this.pen;
    pen.save();
    pen.globalAlpha = alpha;
    pen.font = "600 13px sans-serif";
    pen.textAlign = align;
    pen.textBaseline = "middle";
    pen.lineJoin = "round";
    pen.lineWidth = 4;
    pen.strokeStyle = "#000000";
    pen.fillStyle = this.colors.line;
    pen.strokeText( words , x , y );
    pen.fillText( words , x , y );
    pen.restore();
  },

  // The same stars every time, spread by the golden ratio. Only for looks.
  drawStars( width , height ) {
    this.pen.fillStyle = this.colors.line;
    for ( let star = 1 ; star <= 140 ; star += 1 ) {
      this.pen.globalAlpha = 0.15 + 0.4 * ( star * 0.7548 % 1 );
      this.pen.fillRect( ( star * 0.61803 % 1 ) * width , ( star * star * 0.32471 % 1 ) * height , 1.3 , 1.3 );
    }
    this.pen.globalAlpha = 1;
  },

  drawSun( { x , y , scale } ) {
    const pen = this.pen;
    const size = this.sun * scale;
    const glow = pen.createRadialGradient( x , y , size * 0.9 , x , y , size * 2.1 );
    glow.addColorStop( 0 , "rgba( 255 , 190 , 60 , 0.55 )" );
    glow.addColorStop( 1 , "rgba( 255 , 150 , 30 , 0 )" );
    pen.fillStyle = glow;
    pen.fillRect( x - size * 2.2 , y - size * 2.2 , size * 4.4 , size * 4.4 );
    const face = pen.createRadialGradient( x , y , 0 , x , y , size );
    face.addColorStop( 0 , "#fff6d0" );
    face.addColorStop( 0.7 , this.colors.sun );
    face.addColorStop( 1 , "#ffab2e" );
    pen.fillStyle = face;
    pen.beginPath();
    pen.arc( x , y , size , 0 , 2 * Math.PI );
    pen.fill();
  },

  drawMonth( camera , month ) {
    const near = ( share ) => month.spot.map( ( value ) => value * share );
    this.line( camera , near( 0.97 ) , near( 1.03 ) , this.colors.line , 0.8 , 1.5 );
    const name = this.project( camera , near( 0.79 ) );
    if ( name.depth > 0.05 ) this.text( month.name , name.x , name.y , { rank: 3 , alpha: 0.7 } );
  },

  // Directions as this ball shows them: seen along the line from the camera to
  // it, not along the middle of the picture.
  facing( camera , seen ) {
    const ahead = Orbit.unit( [ 0 , 1 , 2 ].map( ( axis ) => camera.ahead[ axis ] * camera.focus
      + camera.right[ axis ] * ( seen.x - camera.middle[ 0 ] ) - camera.up[ axis ] * ( seen.y - camera.middle[ 1 ] ) ) );
    const right = Orbit.unit( Orbit.cross( ahead , camera.up ) );
    return { right , up: Orbit.cross( right , ahead ) , back: ahead.map( ( value ) => -value ) };
  },

  drawEarth( camera , seen , spot , size , turned , alpha ) {
    const face = this.facing( camera , seen );
    const pixels = size * seen.scale;
    const pole = this.fromEquator( [ 0 , 0 , 1 ] );
    const axis = ( end , from , to ) => {
      const at = ( far ) => [ seen.x + end * far * pixels * Orbit.dot( pole , face.right ) , seen.y - end * far * pixels * Orbit.dot( pole , face.up ) ];
      const pen = this.pen;
      pen.save();
      pen.globalAlpha = alpha;
      pen.strokeStyle = this.colors.line;
      pen.lineWidth = 2;
      pen.beginPath();
      pen.moveTo( ...at( from ) );
      pen.lineTo( ...at( to ) );
      pen.stroke();
      pen.restore();
      if ( size === this.earth ) this.text( I18n.get( end > 0 ? "sun.compass_n" : "sun.compass_s" ) , ...at( to + 10 / pixels ) );
    };
    // The end that points away from the camera goes behind the ball.
    const front = Orbit.dot( pole , face.back ) > 0 ? 1 : -1;
    axis( -front , 0 , 1.3 );
    this.pen.save();
    this.pen.globalAlpha = alpha;
    this.ball.paint( this.pen , seen.x , seen.y , pixels , {
      // Columns: what the picture's right, up and toward the camera are on the
      // turning Earth.
      turn: [ face.right , face.up , face.back ].flatMap( ( way ) => Orbit.spin( this.toEquator( way ) , -turned ) ),
      light: ( ( sun ) => [ face.right , face.up , face.back ].map( ( way ) => Orbit.dot( sun , way ) ) )( Orbit.unit( spot.map( ( value ) => -value ) ) ),
    } );
    this.pen.restore();
    axis( front , 1 , 1.3 );
  },

  // The chosen place, while it is on the side in view.
  drawPlace( camera , seen , turned , close ) {
    const place = Places.current;
    const [ latitude , longitude ] = [ place.lat * Math.PI / 180 , place.lon * Math.PI / 180 ];
    const on = [ Math.cos( latitude ) * Math.cos( longitude ) , Math.cos( latitude ) * Math.sin( longitude ) , Math.sin( latitude ) ];
    const out = this.fromEquator( Orbit.spin( on , turned ) );
    const face = this.facing( camera , seen );
    if ( Orbit.dot( out , face.back ) < 0.02 ) return;
    const pixels = this.earth * seen.scale;
    const [ x , y ] = [ seen.x + Orbit.dot( out , face.right ) * pixels , seen.y - Orbit.dot( out , face.up ) * pixels ];
    const pen = this.pen;
    pen.beginPath();
    pen.arc( x , y , close ? 6 : 4 , 0 , 2 * Math.PI );
    pen.fillStyle = this.colors.place;
    pen.fill();
    pen.strokeStyle = "#ffffff";
    pen.lineWidth = 1.5;
    pen.stroke();
    // A name that comes and goes twice a second is no help.
    if ( close || !this.playing ) this.text( place.name , x + 10 , y , { rank: 0 , align: "left" } );
  },

  drawSunArrow( camera , from , to ) {
    const [ start , end ] = [ this.project( camera , from ) , this.project( camera , to ) ];
    const pen = this.pen;
    this.line( camera , from , to , this.colors.sun , 1 , 3 );
    const way = Math.atan2( end.y - start.y , end.x - start.x );
    pen.fillStyle = this.colors.sun;
    pen.beginPath();
    pen.moveTo( end.x + 9 * Math.cos( way ) , end.y + 9 * Math.sin( way ) );
    [ 2.4 , -2.4 ].forEach( ( side ) => pen.lineTo( end.x + 8 * Math.cos( way + side ) , end.y + 8 * Math.sin( way + side ) ) );
    pen.fill();
    this.text( I18n.get( "orbit.to_sun" ) , end.x + 54 * Math.cos( way ) , end.y + 22 * Math.sin( way ) );
  },

  dot( one , two ) {
    return one[ 0 ] * two[ 0 ] + one[ 1 ] * two[ 1 ] + one[ 2 ] * two[ 2 ];
  },

  cross( one , two ) {
    return [ one[ 1 ] * two[ 2 ] - one[ 2 ] * two[ 1 ] , one[ 2 ] * two[ 0 ] - one[ 0 ] * two[ 2 ] , one[ 0 ] * two[ 1 ] - one[ 1 ] * two[ 0 ] ];
  },

  unit( vector ) {
    const size = Math.hypot( ...vector );
    return vector.map( ( value ) => value / size );
  },

  apart( one , two ) {
    return Math.hypot( one[ 0 ] - two[ 0 ] , one[ 1 ] - two[ 1 ] , one[ 2 ] - two[ 2 ] );
  },

  // Turned around the axis, eastward.
  spin( [ x , y , z ] , angle ) {
    const [ sin , cos ] = [ Math.sin( angle ) , Math.cos( angle ) ];
    return [ x * cos - y * sin , x * sin + y * cos , z ];
  },
};

// The Earth as a lit ball with the satellite map on it, for a 2D canvas. The
// map is the globe's own (globe.js), 8 by 8 of its tiles; until they are here,
// or without WebGL, the ball is plain.
class EarthBall {
  constructor( onReady ) {
    this.canvas = document.createElement( "canvas" );
    this.canvas.width = this.canvas.height = 512;
    this.gl = this.canvas.getContext( "webgl2" , { alpha: true , premultipliedAlpha: true } );
    if ( !this.gl ) return;
    this.start();
    this.loadMap( onReady );
    this.canvas.addEventListener( "webglcontextlost" , ( event ) => event.preventDefault() );
    this.canvas.addEventListener( "webglcontextrestored" , () => { this.start(); this.loadMap( onReady ); } );
  }

  start() {
    const gl = this.gl;
    const program = gl.createProgram();
    [ [ gl.VERTEX_SHADER , EarthBall.vertex ] , [ gl.FRAGMENT_SHADER , EarthBall.fragment ] ].forEach( ( [ kind , source ] ) => {
      const shader = gl.createShader( kind );
      gl.shaderSource( shader , source );
      gl.compileShader( shader );
      gl.attachShader( program , shader );
    } );
    gl.linkProgram( program );
    gl.useProgram( program );
    this.at = Object.fromEntries( [ "turn" , "light" , "size" ].map( ( name ) => [ name , gl.getUniformLocation( program , name ) ] ) );
    gl.bindTexture( gl.TEXTURE_2D , gl.createTexture() );
    gl.texImage2D( gl.TEXTURE_2D , 0 , gl.RGBA , 1 , 1 , 0 , gl.RGBA , gl.UNSIGNED_BYTE , new Uint8Array( [ 62 , 110 , 165 , 255 ] ) );
    gl.texParameteri( gl.TEXTURE_2D , gl.TEXTURE_MIN_FILTER , gl.LINEAR );
  }

  async loadMap( onReady ) {
    const [ zoom , count , size ] = [ 3 , 8 , 256 ];
    const map = document.createElement( "canvas" );
    map.width = map.height = count * size;
    const pen = map.getContext( "2d" );
    pen.fillStyle = "#3e6ea5";
    pen.fillRect( 0 , 0 , map.width , map.height );
    await Promise.all( Array.from( { length: count * count } , ( _ , index ) => new Promise( ( resolve ) => {
      const [ column , row ] = [ index % count , Math.floor( index / count ) ];
      const tile = new Image();
      tile.crossOrigin = "anonymous";
      tile.onload = () => { pen.drawImage( tile , column * size , row * size ); resolve(); };
      tile.onerror = resolve;
      tile.src = "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/" + zoom + "/" + row + "/" + column;
    } ) ) );
    const gl = this.gl;
    if ( gl.isContextLost() ) return;
    gl.texImage2D( gl.TEXTURE_2D , 0 , gl.RGBA , gl.RGBA , gl.UNSIGNED_BYTE , map );
    gl.generateMipmap( gl.TEXTURE_2D );
    gl.texParameteri( gl.TEXTURE_2D , gl.TEXTURE_MIN_FILTER , gl.LINEAR_MIPMAP_LINEAR );
    gl.texParameteri( gl.TEXTURE_2D , gl.TEXTURE_WRAP_T , gl.CLAMP_TO_EDGE );
    onReady();
  }

  // x, y and radius in the pen's own lengths.
  paint( pen , x , y , radius , { turn , light } ) {
    const gl = this.gl;
    if ( !gl || gl.isContextLost() ) {
      pen.fillStyle = "#3e6ea5";
      pen.beginPath();
      pen.arc( x , y , radius , 0 , 2 * Math.PI );
      pen.fill();
      return;
    }
    const size = Math.max( 4 , Math.min( 2048 , Math.ceil( 2 * radius * Math.min( 2 , window.devicePixelRatio || 1 ) ) ) );
    if ( this.canvas.width < size ) this.canvas.width = this.canvas.height = size;
    gl.viewport( 0 , 0 , size , size );
    gl.clearColor( 0 , 0 , 0 , 0 );
    gl.clear( gl.COLOR_BUFFER_BIT );
    gl.uniformMatrix3fv( this.at.turn , false , turn );
    gl.uniform3fv( this.at.light , light );
    gl.uniform1f( this.at.size , size );
    gl.drawArrays( gl.TRIANGLE_STRIP , 0 , 4 );
    pen.drawImage( this.canvas , 0 , this.canvas.height - size , size , size , x - radius , y - radius , 2 * radius , 2 * radius );
  }
}
EarthBall.vertex = `#version 300 es
out vec2 spot;
void main() {
  spot = vec2( gl_VertexID & 1 , gl_VertexID >> 1 ) * 2.0 - 1.0;
  gl_Position = vec4( spot , 0.0 , 1.0 );
}`;
// The map is a Web Mercator one, so it ends at 85 degrees: the last row stands
// for the poles. The longitude is taken two ways, and the one without a jump
// here is used, or a seam would show where the map's two sides meet.
EarthBall.fragment = `#version 300 es
precision highp float;
in vec2 spot;
uniform mat3 turn;
uniform vec3 light;
uniform float size;
uniform sampler2D map;
out vec4 color;
const float PI = 3.14159265;
void main() {
  float far = length( spot );
  float cover = clamp( ( 1.0 - far ) * size * 0.5 , 0.0 , 1.0 );
  vec2 inside = far > 0.999 ? spot * 0.999 / far : spot;
  vec3 normal = vec3( inside , sqrt( 1.0 - dot( inside , inside ) ) );
  vec3 on = turn * normal;
  float east = atan( on.y , on.x ) / ( 2.0 * PI );
  float one = east + 0.5;
  float two = fract( one + 0.5 ) - 0.5;
  float u = fwidth( one ) <= fwidth( two ) + 0.0001 ? one : two;
  float latitude = asin( clamp( on.z , -0.9962 , 0.9962 ) );
  float v = 0.5 - log( tan( PI / 4.0 + latitude / 2.0 ) ) / ( 2.0 * PI );
  vec3 ground = texture( map , vec2( u , clamp( v , 0.001 , 0.999 ) ) ).rgb * 1.25 + 0.03;
  float up = dot( normal , light );
  float day = smoothstep( -0.08 , 0.12 , up );
  vec3 lit = ground * mix( vec3( 0.13 , 0.15 , 0.22 ) , vec3( 0.7 + 0.35 * max( up , 0.0 ) ) , day );
  lit += vec3( 0.25 , 0.45 , 0.8 ) * pow( 1.0 - normal.z , 3.0 ) * day * 0.7;
  color = vec4( min( lit , 1.0 ) * cover , cover );
}`;
