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
  // <name>-near and <name>-far move. Answers null when it cannot be drawn,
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
    this.map = Dom.get( name + "-map" );
    this.map.addEventListener( "change" , () => this.setMap() );
    this.setMap();
    const shading = Dom.get( name + "-shading" );
    shading.addEventListener( "change" , () => {
      this.scene.globe.enableLighting = shading.checked;
      this.draw();
    } );
    this.scene.globe.enableLighting = shading.checked;
    Dom.onPress( Dom.get( name + "-near" ) , () => this.goTo( 9000 ) );
    Dom.onPress( Dom.get( name + "-far" ) , () => this.goTo( this.far() ) );
    new ResizeObserver( () => this.draw() ).observe( holder );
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

  // A picture laid over the whole Earth, above the map.
  async cover( picture ) {
    this.widget.imageryLayers.addImageryProvider( await Cesium.SingleTileImageryProvider.fromUrl( picture ) );
    this.draw();
  }

  setTime( at ) {
    this.widget.clock.currentTime = Cesium.JulianDate.fromDate( new Date( at ) );
    this.draw();
  }

  setPlace( place ) {
    if ( this.place === place ) return;
    this.place = place;
    this.points.removeAll();
    this.points.add( {
      position: Cesium.Cartesian3.fromDegrees( place.lon , place.lat , 10 ),
      pixelSize: 9,
      color: Cesium.Color.fromCssColorString( "#ffc145" ),
      outlineColor: Cesium.Color.BLACK,
      outlineWidth: 2,
    } );
    this.goTo( this.far() );
  }

  // How high to stand for the whole Earth to fit the frame's shorter side,
  // with some room. The view's angle is along the longer one.
  far() {
    const { clientWidth , clientHeight } = this.widget.canvas;
    const short = Math.min( clientWidth , clientHeight ) / ( Math.max( clientWidth , clientHeight ) || 1 ) || 1;
    const half = Math.atan( Math.tan( this.scene.camera.frustum.fov / 2 ) * short * 0.9 );
    const radius = Cesium.Ellipsoid.WGS84.maximumRadius;
    return Math.min( Globe.farthest , radius / Math.sin( half ) - radius );
  }

  goTo( height ) {
    if ( !this.place ) return;
    Dom.movedOnPurpose();
    this.widget.camera.cancelFlight();
    this.widget.camera.setView( { destination: Cesium.Cartesian3.fromDegrees( this.place.lon , this.place.lat , height ) } );
    this.draw();
  }
}
