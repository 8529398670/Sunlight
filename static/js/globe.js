// A globe lit by the sun as it is at one moment, drawn by CesiumJS
// (vendor/cesium). The library is several megabytes, so it loads the first
// time a screen with a globe opens.
//
// CesiumWidget rather than Cesium's Viewer: the Viewer's own buttons need
// unsafe-eval, which this app's Content-Security-Policy refuses. The vendored
// copy has a few edits for the same reason (misc/vendor_cesium.sh).
const Globe = {
  base: "/vendor/cesium/",
  loading: null,
  farthest: 5e7,

  load() {
    if ( !this.loading ) {
      window.CESIUM_BASE_URL = this.base;
      this.loading = new Promise( ( resolve , reject ) => {
        const script = Dom.el( "script" , { attrs: { src: this.base + "Cesium.js" } , on: { load: resolve , error: () => reject( new Error( I18n.get( "globe.failed" ) ) ) } } );
        document.head.append( Dom.el( "link" , { attrs: { rel: "stylesheet" , href: this.base + "Widgets/CesiumWidget/CesiumWidget.css" } } ) , script );
      } ).then( () => {
        // Cesium.js also carries its workers as text, to start from blobs the
        // Content-Security-Policy refuses. Without it, it uses Workers/.
        delete window.CESIUM_WORKERS;
        // Its own credit is a picture for Cesium ion, which this does not use.
        Cesium.CreditDisplay.cesiumCredit = new Cesium.Credit( "" );
      } ).catch( ( error ) => {
        this.loading = null;
        throw error;
      } );
    }
    return this.loading;
  },

  // name is the prefix of the ids in index.html: <name>-globe holds the
  // picture, <name>-map picks satellite or streets, <name>-shading the night,
  // <name>-near and <name>-far move: near is close up, or the whole route on a
  // globe that has one. Answers null when it cannot be drawn,
  // and says so in its place.
  async create( name ) {
    const holder = Dom.get( name + "-globe" );
    try {
      await this.load();
      return new GlobeView( name , holder );
    } catch ( error ) {
      Dom.swap( holder , Dom.el( "p" , { class: "p-3 mb-0" , text: I18n.get( "globe.failed" ) } ) );
      return null;
    }
  },
};

class GlobeView {
  constructor( name , holder ) {
    Dom.clear( holder );
    this.widget = new Cesium.CesiumWidget( holder , {
      baseLayer: false,
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      skyBox: false,
      requestRenderMode: true,
      maximumRenderTimeChange: Infinity,
      scene3DOnly: true,
      showRenderLoopErrors: false,
      shouldAnimate: false,
    } );
    this.scene = this.widget.scene;
    this.scene.globe.enableLighting = true;
    this.scene.globe.dynamicAtmosphereLighting = true;
    this.scene.globe.dynamicAtmosphereLightingFromSun = true;
    this.scene.globe.baseColor = Cesium.Color.fromCssColorString( "#6f8fa8" );
    this.scene.screenSpaceCameraController.maximumZoomDistance = Globe.farthest;
    this.widget.clock.shouldAnimate = false;
    this.points = this.scene.primitives.add( new Cesium.PointPrimitiveCollection() );
    // The chosen place's color, and that of a second one compared with it.
    this.pinColors = [ "#ffc145" , "#338ced" ];
    this.map = Dom.get( name + "-map" );
    this.map.addEventListener( "change" , () => this.setMap() );
    this.setMap();
    const shading = Dom.get( name + "-shading" );
    shading.addEventListener( "change" , () => {
      this.scene.globe.enableLighting = shading.checked;
      this.draw();
    } );
    this.scene.globe.enableLighting = shading.checked;
    Dom.onPress( Dom.get( name + "-near" ) , () => ( this.route ? this.goToRoute() : this.goTo( 9000 ) ) );
    Dom.onPress( Dom.get( name + "-far" ) , () => this.goToWhole() );
    new ResizeObserver( () => {
      // The whole Earth still fits when its frame changes, unless someone
      // moved it since.
      if ( this.side ) this.goToSide();
      else if ( this.fitted && Math.abs( this.widget.camera.positionCartographic.height - this.fitted ) < 1000 ) this.goToWhole();
      else this.draw();
    } ).observe( holder );
    // Turning or zooming by hand ends the view from the side; a click does not.
    let pressed = null;
    const canvas = this.widget.canvas;
    canvas.addEventListener( "pointerdown" , ( event ) => { pressed = [ event.clientX , event.clientY ]; } );
    canvas.addEventListener( "pointermove" , ( event ) => {
      if ( event.buttons && pressed && Math.hypot( event.clientX - pressed[ 0 ] , event.clientY - pressed[ 1 ] ) > 4 ) this.side = false;
    } );
    canvas.addEventListener( "wheel" , () => { this.side = false; } , { passive: true } );
  }

  draw() {
    this.scene.requestRender();
  }

  setMap() {
    const layers = this.widget.imageryLayers;
    if ( this.ground ) layers.remove( this.ground );
    const streets = this.map.value === "streets";
    this.ground = layers.addImageryProvider( new Cesium.UrlTemplateImageryProvider( {
      url: "https://services.arcgisonline.com/ArcGIS/rest/services/" + ( streets ? "World_Street_Map" : "World_Imagery" ) + "/MapServer/tile/{z}/{y}/{x}",
      maximumLevel: 19,
      credit: new Cesium.Credit( I18n.get( streets ? "globe.credit_streets" : "globe.credit_satellite" ) , true ),
    } ) , 0 );
    this.draw();
  }

  // A picture laid over the whole Earth, above the map, in place of the one
  // before it. The new one loads unseen first, so the two never add up and the
  // map never shows bare between them.
  async cover( picture ) {
    const layers = this.widget.imageryLayers;
    const next = layers.addImageryProvider( await Cesium.SingleTileImageryProvider.fromUrl( picture ) );
    if ( this.covered ) {
      next.alpha = 0;
      this.draw();
      await new Promise( ( resolve ) => { window.setTimeout( resolve , 150 ); } );
      layers.remove( this.covered );
      next.alpha = 1;
    }
    this.covered = next;
    this.draw();
  }

  // Calls run with the { lat , lon } of a click on the Earth.
  onPick( run ) {
    this.clicks = new Cesium.ScreenSpaceEventHandler( this.widget.canvas );
    this.clicks.setInputAction( ( event ) => {
      const spot = this.widget.camera.pickEllipsoid( event.position , Cesium.Ellipsoid.WGS84 );
      if ( !spot ) return;
      const { latitude , longitude } = Cesium.Cartographic.fromCartesian( spot );
      run( { lat: Cesium.Math.toDegrees( latitude ) , lon: Cesium.Math.toDegrees( longitude ) } );
    } , Cesium.ScreenSpaceEventType.LEFT_CLICK );
  }

  setTime( at ) {
    this.at = new Date( at );
    this.widget.clock.currentTime = Cesium.JulianDate.fromDate( this.at );
    if ( this.side ) this.goToSide();
    else this.draw();
  }

  setPlace( place ) {
    if ( this.place === place ) return;
    this.place = place;
    this.drawPins();
    this.goToWhole();
  }

  // A second place beside the first, or null for none. The camera stays.
  setOther( place ) {
    if ( this.other === place ) return;
    this.other = place;
    this.drawPins();
    this.draw();
  }

  drawPins() {
    this.points.removeAll();
    [ this.place , this.other ].forEach( ( place , index ) => place && this.points.add( {
      position: Cesium.Cartesian3.fromDegrees( place.lon , place.lat , 10 ),
      pixelSize: this.other ? 12 : 9,
      color: Cesium.Color.fromCssColorString( this.pinColors[ index ] ),
      outlineColor: this.other ? Cesium.Color.WHITE : Cesium.Color.BLACK,
      outlineWidth: 2,
    } ) );
  }

  // A drive, in the pieces it was answered in: [ { level , points } ],
  // points being [ lat , lon ]. keepView leaves the camera where it is. stops
  // are the places on the way: [ { lat , lon } ]. part is the pieces to show
  // up close, { first , count }, with the others faded, or null for all.
  setRoute( pieces , keepView , stops = [] , part = null ) {
    if ( this.lines ) this.scene.primitives.remove( this.lines );
    this.lines = this.scene.primitives.add( new Cesium.PolylineCollection() );
    this.points.removeAll();
    const style = window.getComputedStyle( document.documentElement );
    const color = ( name ) => Cesium.Color.fromCssColorString( style.getPropertyValue( name ).trim() );
    const spots = ( points ) => points.map( ( [ lat , lon ] ) => Cesium.Cartesian3.fromDegrees( lon , lat ) );
    // Neighbors of one level are one line, so no gap shows at their joints.
    const runs = [];
    const inPart = ( index ) => !part || ( index >= part.first && index < part.first + part.count );
    pieces.forEach( ( piece , index ) => {
      const last = runs[ runs.length - 1 ];
      const faded = !inPart( index );
      if ( last && last.level === piece.level && last.faded === faded ) last.points.push( ...piece.points.slice( 1 ) );
      else runs.push( { level: piece.level , faded , points: piece.points.slice() } );
    } );
    const whole = pieces.flatMap( ( piece ) => piece.points );
    this.route = whole.length > 1 ? Cesium.BoundingSphere.fromPoints( spots( whole ) ) : null;
    if ( !this.route ) {
      this.draw();
      return;
    }
    runs.forEach( ( run ) => this.lines.add( {
      positions: spots( run.points ),
      width: 9,
      material: Cesium.Material.fromType( "PolylineOutline" , { color: color( "--glare-" + run.level ).withAlpha( run.faded ? 0.35 : 1 ) , outlineColor: Cesium.Color.WHITE.withAlpha( run.faded ? 0.35 : 1 ) , outlineWidth: 3 } ),
    } ) );
    [ [ whole[ 0 ] , "#ffffff" ] , [ whole[ whole.length - 1 ] , "#111111" ] ].forEach( ( [ spot , fill ] ) => this.points.add( {
      position: spots( [ spot ] )[ 0 ],
      pixelSize: 12,
      color: Cesium.Color.fromCssColorString( fill ),
      outlineColor: Cesium.Color.fromCssColorString( fill === "#ffffff" ? "#111111" : "#ffffff" ),
      outlineWidth: 3,
    } ) );
    stops.forEach( ( stop ) => this.points.add( {
      position: spots( [ [ stop.lat , stop.lon ] ] )[ 0 ],
      pixelSize: 10,
      color: Cesium.Color.fromCssColorString( "#8a8a8a" ),
      outlineColor: Cesium.Color.WHITE,
      outlineWidth: 3,
    } ) );
    if ( keepView ) this.draw();
    else this.goToRoute( part ? Cesium.BoundingSphere.fromPoints( spots( pieces.filter( ( _ , index ) => inPart( index ) ).flatMap( ( piece ) => piece.points ) ) ) : this.route );
  }

  // The whole route, or the part of it inside a sphere.
  goToRoute( sphere = this.route ) {
    const middle = Cesium.Cartographic.fromCartesian( sphere.center );
    this.place = { lat: Cesium.Math.toDegrees( middle.latitude ) , lon: Cesium.Math.toDegrees( middle.longitude ) };
    this.goTo( Math.min( this.far() , Math.max( 1500 , sphere.radius * 1.15 / Math.tan( this.reach() ) ) ) );
  }

  // How high to stand for the whole Earth to fit the frame's shorter side,
  // with some room. The view's angle is along the longer one.
  far() {
    const radius = Cesium.Ellipsoid.WGS84.maximumRadius;
    return Math.min( Globe.farthest , radius / Math.sin( this.reach() ) - radius );
  }

  // Half the angle seen across the frame's shorter side, a little less.
  reach() {
    const { clientWidth , clientHeight } = this.widget.canvas;
    const short = Math.min( clientWidth , clientHeight ) / ( Math.max( clientWidth , clientHeight ) || 1 ) || 1;
    return Math.atan( Math.tan( this.scene.camera.frustum.fov / 2 ) * short * 0.9 );
  }

  goToWhole() {
    const height = this.far();
    this.goTo( height );
    this.fitted = height;
  }

  // From beside the Earth, a little toward its day, with the sun out to the
  // right (sky.js draws it) and level, so the Earth's axis shows its lean. The
  // camera stays with the sun while the time changes.
  goToSide() {
    const { along , up } = GlobeSky.noonPlane( SunMath.above( "Sun" , this.at ) );
    const radius = Cesium.Ellipsoid.WGS84.maximumRadius;
    const { clientWidth , clientHeight } = this.widget.canvas;
    const long = Math.max( clientWidth , clientHeight ) || 1;
    const half = Math.tan( this.scene.camera.frustum.fov / 2 );
    // Room for a full moon, the Earth and the sun across, and the Earth's axis up and down.
    const far = radius * Math.max( 2.4 / ( half * clientWidth / long || 1 ) , 1.5 / ( half * clientHeight / long || 1 ) );
    const { Cartesian3 } = Cesium;
    const step = ( vector , size ) => Cartesian3.multiplyByScalar( vector , size , new Cartesian3() );
    const add = ( one , two ) => Cartesian3.add( one , two , new Cartesian3() );
    const ahead = Cartesian3.cross( up , along , new Cartesian3() );
    const aim = Cesium.Math.toRadians( 13 );
    const direction = add( step( ahead , Math.cos( aim ) ) , step( along , -Math.sin( aim ) ) );
    this.side = true;
    this.fitted = null;
    this.widget.camera.cancelFlight();
    this.widget.camera.setView( { destination: add( step( along , 0.5 * radius ) , step( direction , -far ) ) , orientation: { direction , up } } );
    this.draw();
  }

  goTo( height ) {
    this.side = false;
    this.fitted = null;
    if ( !this.place ) return;
    Dom.movedOnPurpose();
    this.widget.camera.cancelFlight();
    this.widget.camera.setView( { destination: Cesium.Cartesian3.fromDegrees( this.place.lon , this.place.lat , height ) } );
    this.draw();
  }
}
