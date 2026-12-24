// The flat map of the Glare screen, drawn by MapLibre GL (vendor/maplibre)
// from Google's pictures, which come through this app's server, or without a
// key for them from OpenFreeMap's vector tiles and Esri's satellite pictures. The library
// loads the first time a drive is shown.
const RouteMap = {
  base: "/vendor/maplibre/",
  loading: null,

  load() {
    if ( !this.loading ) {
      document.head.append( Dom.el( "link" , { attrs: { rel: "stylesheet" , href: this.base + "maplibre-gl.css" } } ) );
      this.loading = import( this.base + "maplibre-gl.mjs" ).then( ( library ) => {
        library.setWorkerUrl( new URL( this.base + "maplibre-gl-worker.mjs" , window.location.origin ).href );
        return library;
      } ).catch( ( error ) => {
        this.loading = null;
        throw error;
      } );
    }
    return this.loading;
  },

  // name is the prefix of the ids in index.html: <name>-route-map holds the
  // map, <name>-map picks streets or satellite and <name>-near shows the whole
  // route. Answers null when it cannot be drawn, and says so in its place.
  async create( name ) {
    const holder = Dom.get( name + "-route-map" );
    try {
      const [ library , google ] = await Promise.all( [ this.load() , Api.glareMap().then( ( answer ) => answer.google ).catch( () => false ) ] );
      return new RouteView( library , name , holder , google );
    } catch ( error ) {
      Dom.swap( holder , Dom.el( "p" , { class: "p-3 mb-0" , text: I18n.get( "route_map.failed" ) } ) );
      return null;
    }
  },
};

class RouteView {
  constructor( library , name , holder , google ) {
    Dom.clear( holder );
    this.google = google;
    this.credit = Dom.el( "div" , { class: "route-credit" } );
    this.library = library;
    this.markers = [];
    this.marked = "";
    this.pieces = [];
    this.kind = Dom.get( name + "-map" );
    this.map = new library.Map( {
      container: holder,
      style: this.style(),
      center: [ 0 , 20 ],
      zoom: 1,
      maxPitch: 0,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: { compact: true },
      // On a phone one finger scrolls the page and two move the map.
      cooperativeGestures: window.matchMedia( "(pointer: coarse)" ).matches,
      locale: {
        "NavigationControl.ZoomIn": I18n.get( "route_map.zoom_in" ),
        "NavigationControl.ZoomOut": I18n.get( "route_map.zoom_out" ),
        "FullscreenControl.Enter": I18n.get( "route_map.full" ),
        "FullscreenControl.Exit": I18n.get( "route_map.full_exit" ),
        "CooperativeGesturesHandler.MobileHelpText": I18n.get( "route_map.two_fingers" ),
      },
    } );
    this.map.touchZoomRotate.disableRotation();
    this.map.keyboard.disableRotation();
    this.map.addControl( new library.NavigationControl( { showCompass: false } ) , "top-right" );
    this.map.addControl( new library.FullscreenControl() , "top-right" );
    holder.append( this.credit );
    this.map.on( "moveend" , () => this.paintCredit() );
    this.map.on( "error" , ( { sourceId , error } ) => {
      if ( !this.google || sourceId !== "ground" ) return console.error( error );
      // Google's map stopped answering: the others stand in for it.
      this.google = false;
      return this.restyle();
    } );
    this.paintCredit();
    // A new style starts without the route's own layers.
    this.map.on( "style.load" , () => this.drawRoute() );
    this.map.on( "click" , ( event ) => this.pickAt( event.point ) );
    this.map.on( "mousemove" , ( event ) => { this.map.getCanvas().style.cursor = this.onRoute( event.point ) ? "pointer" : ""; } );
    this.kind.addEventListener( "change" , () => this.restyle() );
    Dom.onPress( Dom.get( name + "-near" ) , () => this.show( this.pieces ) );
  }

  restyle() {
    this.map.setStyle( this.style() , { diff: false } );
    this.paintCredit();
  }

  // Google wants its name on its map, and whose data the part in view is.
  async paintCredit() {
    Dom.show( this.credit , this.google );
    if ( !this.google ) return;
    if ( !this.credit.textContent ) Dom.text( this.credit , I18n.get( "route_map.google" ) );
    const asked = this.credited = {};
    const bounds = this.map.getBounds();
    const within = ( value , most ) => Math.max( -most , Math.min( most , value ) );
    try {
      const { credit } = await Api.glareMapCredit( {
        kind: this.googleKind(), zoom: Math.max( 0 , Math.min( 22 , Math.round( this.map.getZoom() ) ) ),
        north: within( bounds.getNorth() , 90 ), south: within( bounds.getSouth() , 90 ), east: within( bounds.getEast() , 180 ), west: within( bounds.getWest() , 180 ),
      } );
      if ( asked === this.credited ) Dom.text( this.credit , [ I18n.get( "route_map.google" ) , credit ].filter( Boolean ).join( " · " ) );
    } catch ( error ) { /* The name stays, without the rest. */ }
  }

  googleKind() {
    return this.kind.value === "satellite" ? "satellite" : "streets";
  }

  style() {
    if ( this.google ) return {
      version: 8,
      sources: { ground: { type: "raster" , tiles: [ window.location.origin + "/api/glare/tiles/" + this.googleKind() + "/{z}/{x}/{y}" ] , tileSize: 256 , maxzoom: 22 } },
      layers: [ { id: "ground" , type: "raster" , source: "ground" } ],
    };
    if ( this.kind.value !== "satellite" ) return "https://tiles.openfreemap.org/styles/positron";
    return {
      version: 8,
      sources: { ground: {
        type: "raster",
        tiles: [ "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}" ],
        tileSize: 256,
        maxzoom: 19,
        attribution: I18n.get( "globe.credit_satellite" ),
      } },
      layers: [ { id: "ground" , type: "raster" , source: "ground" } ],
    };
  }

  // A drive, in the pieces it was answered in: [ { level , points } ], points
  // being [ lat , lon ]. keepView leaves the map where it is. stops are the
  // places on the way: [ { name , lat , lon } ]. part is the pieces to show up
  // close, { first , count }, with the others faded, or null for all.
  setRoute( pieces , keepView , stops = [] , part = null ) {
    this.pieces = pieces;
    this.part = part;
    if ( this.map.getSource( "route" ) ) this.map.getSource( "route" ).setData( this.lines() );
    this.mark( stops );
    if ( !keepView ) this.show( part ? pieces.slice( part.first , part.first + part.count ) : pieces );
  }

  // Neighbors of one level are one line, so no gap shows at their joints.
  lines() {
    const runs = [];
    this.pieces.forEach( ( piece , index ) => {
      const last = runs[ runs.length - 1 ];
      const faded = Boolean( this.part ) && ( index < this.part.first || index >= this.part.first + this.part.count );
      const points = piece.points.map( ( [ lat , lon ] ) => [ lon , lat ] );
      if ( last && last.level === piece.level && last.faded === faded ) last.points.push( ...points.slice( 1 ) );
      else runs.push( { level: piece.level , faded , points } );
    } );
    return { type: "FeatureCollection" , features: runs.map( ( { level , faded , points } ) => ( {
      type: "Feature" , properties: { level , faded } , geometry: { type: "LineString" , coordinates: points },
    } ) ) };
  }

  drawRoute() {
    const { map } = this;
    const style = window.getComputedStyle( document.documentElement );
    const color = ( level ) => style.getPropertyValue( "--glare-" + level ).trim();
    // Under the names on the map, which stay readable over the line.
    const names = map.getStyle().layers.find( ( layer ) => layer.type === "symbol" );
    const under = names ? names.id : undefined;
    const layout = { "line-cap": "round" , "line-join": "round" };
    const opacity = [ "case" , [ "get" , "faded" ] , 0.35 , 1 ];
    const width = ( near , far ) => [ "interpolate" , [ "linear" ] , [ "zoom" ] , 9 , far , 15 , near ];
    map.addImage( "way" , this.arrow() , { pixelRatio: 2 } );
    map.addSource( "route" , { type: "geojson" , data: this.lines() } );
    map.addLayer( { id: "route-edge" , type: "line" , source: "route" , layout , paint: { "line-color": "#ffffff" , "line-width": width( 13 , 8 ) , "line-opacity": opacity } } , under );
    map.addLayer( { id: "route-line" , type: "line" , source: "route" , layout , paint: {
      "line-color": [ "match" , [ "get" , "level" ] , "strong" , color( "strong" ) , "some" , color( "some" ) , color( "none" ) ],
      "line-width": width( 9 , 5 ),
      "line-opacity": opacity,
    } } , under );
    map.addLayer( { id: "route-way" , type: "symbol" , source: "route" , filter: [ "!" , [ "get" , "faded" ] ] , layout: { "symbol-placement": "line" , "symbol-spacing": 70 , "icon-image": "way" , "icon-allow-overlap": true , "icon-ignore-placement": true } } , under );
  }

  // An arrowhead along the line, for the way it is driven.
  arrow() {
    const canvas = document.createElement( "canvas" );
    canvas.width = canvas.height = 16;
    const pen = canvas.getContext( "2d" );
    pen.strokeStyle = "#ffffff";
    pen.lineWidth = 3;
    pen.lineCap = pen.lineJoin = "round";
    pen.stroke( new Path2D( "M5 3L11 8L5 13" ) );
    return pen.getImageData( 0 , 0 , 16 , 16 );
  }

  // The start, the numbered stops and the end.
  mark( stops ) {
    const points = this.pieces.flatMap( ( piece ) => piece.points );
    if ( !points.length ) return;
    const [ start , end ] = [ points[ 0 ] , points[ points.length - 1 ] ];
    const marks = [
      ...stops.map( ( stop , index ) => ( { at: [ stop.lon , stop.lat ] , text: String( index + 1 ) , name: stop.name , look: "stop" } ) ),
      { at: [ end[ 1 ] , end[ 0 ] ] , text: "B" , name: I18n.get( "route_map.end" ) , look: "end" },
      { at: [ start[ 1 ] , start[ 0 ] ] , text: "A" , name: I18n.get( "route_map.start" ) , look: "start" },
    ];
    // The same marks stay put while the time slider moves.
    const marked = JSON.stringify( marks );
    if ( marked === this.marked ) return;
    this.marked = marked;
    this.markers.forEach( ( marker ) => marker.remove() );
    this.markers = marks.map( ( { at , text , name , look } ) => {
      const element = Dom.el( "div" , { class: "route-mark route-mark-" + look , text , attrs: { title: name } } );
      const marker = new this.library.Marker( { element } ).setLngLat( at ).addTo( this.map );
      element.setAttribute( "role" , "img" );
      element.setAttribute( "aria-label" , name );
      return marker;
    } );
  }

  show( pieces ) {
    const bounds = new this.library.LngLatBounds();
    pieces.forEach( ( piece ) => piece.points.forEach( ( [ lat , lon ] ) => bounds.extend( [ lon , lat ] ) ) );
    if ( bounds.isEmpty() ) return;
    // The panel may have had no size when the map was made.
    this.map.resize();
    this.map.fitBounds( bounds , { padding: 48 , maxZoom: 16 , duration: this.seen ? 600 : 0 } );
    this.seen = true;
  }

  onRoute( { x , y } ) {
    return Boolean( this.map.getLayer( "route-line" ) ) && this.map.queryRenderedFeatures( [ [ x - 5 , y - 5 ] , [ x + 5 , y + 5 ] ] , { layers: [ "route-edge" ] } ).length > 0;
  }

  // Calls run with the number of the piece that is clicked.
  onPick( run ) {
    this.picks = run;
  }

  pickAt( point ) {
    if ( !this.picks || !this.onRoute( point ) ) return;
    // How far the point is from a stretch of road on the screen.
    const away = ( a , b ) => {
      const [ dx , dy ] = [ b.x - a.x , b.y - a.y ];
      const share = Math.max( 0 , Math.min( 1 , ( ( point.x - a.x ) * dx + ( point.y - a.y ) * dy ) / ( dx * dx + dy * dy || 1 ) ) );
      return Math.hypot( a.x + share * dx - point.x , a.y + share * dy - point.y );
    };
    let best = { far: Infinity , index: -1 };
    this.pieces.forEach( ( piece , index ) => {
      const spots = piece.points.map( ( [ lat , lon ] ) => this.map.project( [ lon , lat ] ) );
      spots.slice( 1 ).forEach( ( spot , step ) => {
        const far = away( spots[ step ] , spot );
        if ( far < best.far ) best = { far , index };
      } );
    } );
    if ( best.index >= 0 ) this.picks( best.index );
  }
}
