// The sun, the moon and the angle of sunlight, drawn around a GlobeView
// (globe.js) to show why some parts of the Earth get more sun than others.
//
// Directions and angles are real. Distances and sizes are not: at its true
// distance the sun would be 23,000 Earths away.
//
// Lengths here are in Earth radii. The noon plane holds the sun and the
// Earth's axis: along the ground it is the line where it is solar noon.
class GlobeSky {
  constructor( view ) {
    this.view = view;
    this.scene = view.scene;
    this.shown = true;
    this.radius = Cesium.Ellipsoid.WGS84.maximumRadius;
    const style = window.getComputedStyle( document.documentElement );
    const color = ( name , alpha = 1 ) => Cesium.Color.fromCssColorString( style.getPropertyValue( name ).trim() ).withAlpha( alpha );
    this.sunColor = color( "--sky-sun" );
    this.groundColor = color( "--sky-ground" );
    this.moonColor = color( "--sky-moon" );
    this.lineColor = color( "--sky-line" , 0.75 );

    const primitives = this.scene.primitives;
    this.sun = primitives.add( this.ball( 0.2 , this.sunColor ) );
    this.glow = primitives.add( this.ball( 0.27 , this.sunColor.withAlpha( 0.3 ) ) );
    this.moon = primitives.add( this.ball( 0.11 , this.moonColor , true ) );
    this.lines = primitives.add( new Cesium.PolylineCollection() );
    this.beamLines = primitives.add( new Cesium.PolylineCollection() );
    this.marks = primitives.add( new Cesium.PointPrimitiveCollection() );
    this.names = primitives.add( new Cesium.LabelCollection() );
    this.beamNames = primitives.add( new Cesium.LabelCollection() );
    this.drawFixed();
    this.makeMoving();
    // What stands between the camera and the Earth would hide the map.
    this.scene.preRender.addEventListener( () => this.clear() );
  }

  // lit: day and night on it, by the sun's real direction.
  ball( size , color , lit = false ) {
    const appearance = new Cesium.PerInstanceColorAppearance( { flat: !lit , translucent: color.alpha < 1 , closed: true , ...( lit ? { fragmentShaderSource: GlobeSky.moonShader } : {} ) } );
    return new Cesium.Primitive( {
      geometryInstances: new Cesium.GeometryInstance( {
        geometry: new Cesium.EllipsoidGeometry( {
          radii: new Cesium.Cartesian3( size * this.radius , size * this.radius , size * this.radius ),
          vertexFormat: lit ? Cesium.PerInstanceColorAppearance.VERTEX_FORMAT : Cesium.PerInstanceColorAppearance.FLAT_VERTEX_FORMAT,
        } ),
        attributes: { color: Cesium.ColorGeometryInstanceAttribute.fromColor( color ) },
      } ),
      appearance,
      asynchronous: false,
      allowPicking: false,
    } );
  }

  line( lines , width , color , positions = [ Cesium.Cartesian3.ZERO , Cesium.Cartesian3.UNIT_X ] ) {
    return lines.add( { positions , width , material: Cesium.Material.fromType( "Color" , { color } ) } );
  }

  label( names , text , color , options = {} ) {
    return names.add( {
      position: Cesium.Cartesian3.ZERO,
      text,
      font: "600 13px sans-serif",
      fillColor: color,
      outlineColor: Cesium.Color.BLACK,
      outlineWidth: 4,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
      verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      ...options,
    } );
  }

  // The axis and the lines around the Earth, which turn with it.
  drawFixed() {
    const tilt = 23.44;
    [ 0 , tilt , -tilt , 90 - tilt , tilt - 90 ].forEach( ( latitude ) => {
      const around = Array.from( { length: 121 } , ( _ , step ) => GlobeSky.toward( latitude , step * 3 , this.radius * 1.004 ) );
      this.line( this.lines , latitude ? 1 : 2 , this.lineColor , around );
    } );
    [ 1 , -1 ].forEach( ( end ) => {
      const at = ( far ) => new Cesium.Cartesian3( 0 , 0 , end * far * this.radius );
      this.line( this.lines , 3 , this.lineColor.withAlpha( 1 ) , [ at( 0.99 ) , at( 1.18 ) ] );
      this.label( this.names , I18n.get( end > 0 ? "sun.compass_n" : "sun.compass_s" ) , Cesium.Color.WHITE , { position: at( 1.25 ) , verticalOrigin: Cesium.VerticalOrigin.CENTER } );
    } );
  }

  // Made once, then only moved: a playing day moves them twelve times a second.
  makeMoving() {
    this.moonName = this.label( this.names , I18n.get( "sky.moon" ) , this.moonColor , { pixelOffset: new Cesium.Cartesian2( 0 , -4 ) } );
    const mark = ( color ) => this.marks.add( { position: Cesium.Cartesian3.UNIT_X , pixelSize: 11 , color , outlineColor: Cesium.Color.BLACK , outlineWidth: 2 } );
    this.sunMark = mark( this.sunColor );
    this.moonMark = mark( this.moonColor );
    this.beams = GlobeSky.latitudes.map( ( latitude ) => ( {
      latitude,
      edges: [ 0 , 1 ].map( () => this.line( this.beamLines , 1.5 , this.sunColor.withAlpha( 0.8 ) ) ),
      middle: this.beamLines.add( { positions: [ Cesium.Cartesian3.ZERO , Cesium.Cartesian3.UNIT_X ] , width: 9 , material: Cesium.Material.fromType( "PolylineArrow" , { color: this.sunColor } ) } ),
      patch: this.line( this.beamLines , 7 , this.groundColor ),
      level: this.line( this.beamLines , 1.5 , Cesium.Color.WHITE ),
      angle: this.line( this.beamLines , 2 , Cesium.Color.WHITE ),
      name: this.label( this.beamNames , "" , Cesium.Color.WHITE , {
        horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
        verticalOrigin: Cesium.VerticalOrigin.CENTER,
        pixelOffset: new Cesium.Cartesian2( 5 , 0 ),
        // In front of the sun where a small frame makes them meet.
        eyeOffset: new Cesium.Cartesian3( 0 , 0 , -0.4 * this.radius ),
      } ),
    } ) );
  }

  show( shown ) {
    this.shown = shown;
    this.view.draw();
  }

  // sun and moon as SunMath.above answers them.
  set( sun , moon ) {
    this.sunAt = GlobeSky.toward( sun.latitude , sun.longitude , 2.3 * this.radius );
    this.moonAt = GlobeSky.toward( moon.latitude , moon.longitude , 1.7 * this.radius );
    this.sun.modelMatrix = Cesium.Matrix4.fromTranslation( this.sunAt );
    this.glow.modelMatrix = Cesium.Matrix4.fromTranslation( this.sunAt );
    this.moon.modelMatrix = Cesium.Matrix4.fromTranslation( this.moonAt );
    const above = ( position , size ) => Cesium.Cartesian3.add( position , new Cesium.Cartesian3( 0 , 0 , size * this.radius ) , new Cesium.Cartesian3() );
    this.moonName.position = above( this.moonAt , 0.11 );
    this.sunMark.position = GlobeSky.toward( sun.latitude , sun.longitude , 1.02 * this.radius );
    this.moonMark.position = GlobeSky.toward( moon.latitude , moon.longitude , 1.02 * this.radius );
    this.setBeams( sun );
    this.view.draw();
  }

  setBeams( sun ) {
    const { along , up } = GlobeSky.noonPlane( sun );
    // out toward the sun, high across the beams.
    const point = ( out , high ) => new Cesium.Cartesian3(
      ( along.x * out + up.x * high ) * this.radius,
      ( along.y * out + up.y * high ) * this.radius,
      ( along.z * out + up.z * high ) * this.radius );
    const from = 1.55;
    // Just off the ground, or the Earth's own edge would cut them.
    const ground = 1.02;
    const half = 0.06;
    this.beams.forEach( ( beam ) => {
      const lean = ( beam.latitude - sun.latitude ) * Math.PI / 180;
      const height = 90 - Math.abs( beam.latitude - sun.latitude );
      beam.up = height > 0;
      beam.name.text = GlobeSky.where( beam.latitude ) + ": " + ( beam.up ? Math.round( height ) + "°" : I18n.get( "sky.no_sun" ) );
      const middle = Math.sin( lean );
      beam.name.position = point( from , middle * ground );
      if ( !beam.up ) return;
      const reach = ( high ) => Math.asin( Math.max( -1 , Math.min( 1 , high ) ) );
      const [ low , top ] = [ reach( middle - half ) , reach( middle + half ) ];
      [ low , top ].forEach( ( angle , index ) => {
        const high = middle + ( index ? half : -half );
        beam.edges[ index ].positions = [ point( from , high * ground ) , point( Math.cos( angle ) * ground , high * ground ) ];
      } );
      const [ x , y ] = [ Math.cos( lean ) * ground , middle * ground ];
      beam.middle.positions = [ point( from , y ) , point( x , y ) ];
      beam.patch.positions = Array.from( { length: 13 } , ( _ , step ) => {
        const angle = low + ( top - low ) * step / 12;
        return point( Math.cos( angle ) * ground , Math.sin( angle ) * ground );
      } );
      // The level ground there, and the angle from it up to the sun.
      const side = lean < 0 ? -1 : 1;
      const level = Math.atan2( -side * Math.cos( lean ) , side * Math.sin( lean ) );
      const size = 0.17;
      beam.level.positions = [ point( x - Math.cos( level ) * size , y - Math.sin( level ) * size ) , point( x + Math.cos( level ) * size , y + Math.sin( level ) * size ) ];
      beam.angle.positions = Array.from( { length: 13 } , ( _ , step ) => {
        const angle = level * ( 1 - step / 12 );
        return point( x + Math.cos( angle ) * size , y + Math.sin( angle ) * size );
      } );
    } );
  }

  // Whether something out there is in front of the Earth, seen from the camera.
  covers( position , size ) {
    const camera = this.scene.camera.positionWC;
    const away = Cesium.Cartesian3.magnitude( camera );
    const toward = Cesium.Cartesian3.subtract( position , camera , new Cesium.Cartesian3() );
    const distance = Cesium.Cartesian3.magnitude( toward );
    if ( distance < 2 * size * this.radius ) return true;
    const apart = Cesium.Cartesian3.angleBetween( toward , Cesium.Cartesian3.negate( camera , new Cesium.Cartesian3() ) );
    const wide = Math.asin( Math.min( 1 , this.radius / away ) ) + Math.asin( Math.min( 1 , size * this.radius / distance ) );
    return distance < away && apart < wide;
  }

  // Whether the Earth hides the middle of something out there.
  hides( position ) {
    const camera = this.scene.camera.positionWC;
    const toward = Cesium.Cartesian3.subtract( position , camera , new Cesium.Cartesian3() );
    const away = Cesium.Cartesian3.magnitude( camera );
    return Cesium.Cartesian3.magnitude( toward ) > away
      && Cesium.Cartesian3.angleBetween( toward , Cesium.Cartesian3.negate( camera , new Cesium.Cartesian3() ) ) < Math.asin( Math.min( 1 , this.radius / away ) );
  }

  clear() {
    const ready = this.shown && Boolean( this.sunAt );
    const sun = ready && !this.covers( this.sunAt , 0.27 );
    // From the side the moon always has a place, also over or behind the Earth.
    const moon = ready && ( this.view.side || !this.covers( this.moonAt , 0.11 ) );
    const behind = Boolean( moon && this.view.side && this.hides( this.moonAt ) );
    if ( behind !== this.behind ) {
      this.behind = behind;
      this.moonName.text = I18n.get( behind ? "sky.moon_behind" : "sky.moon" );
      this.moonName.disableDepthTestDistance = behind ? Number.POSITIVE_INFINITY : 0;
    }
    // Seen from near the sun the beams run toward the camera, over the map.
    const beams = ready && Cesium.Cartesian3.angleBetween( this.scene.camera.positionWC , this.sunAt ) > Cesium.Math.toRadians( 65 );
    this.sun.show = this.glow.show = sun;
    this.moon.show = this.moonName.show = moon;
    this.lines.show = this.marks.show = this.names.show = ready;
    this.beamNames.show = beams;
    const scale = this.scene.canvas.clientWidth < 450 ? 0.85 : 1;
    if ( scale !== this.scale ) {
      this.scale = scale;
      [ this.moonName , ...this.beams.map( ( beam ) => beam.name ) ].forEach( ( name ) => { name.scale = scale; } );
    }
    this.beams.forEach( ( beam ) => [ ...beam.edges , beam.middle , beam.patch , beam.level , beam.angle ].forEach( ( line ) => { line.show = beams && beam.up; } ) );
  }

  // The point straight above a latitude and longitude, from the Earth's middle.
  static toward( latitude , longitude , far ) {
    return Cesium.Cartesian3.fromSpherical( new Cesium.Spherical( Cesium.Math.toRadians( longitude ) , Cesium.Math.toRadians( 90 - latitude ) , far ) );
  }

  // Unit vectors toward the sun, and square to it on the north side.
  static noonPlane( sun ) {
    return { along: this.toward( sun.latitude , sun.longitude , 1 ) , up: this.toward( sun.latitude + 90 , sun.longitude , 1 ) };
  }

  static where( latitude , digits = 0 ) {
    const size = Math.abs( latitude ).toFixed( digits );
    if ( Number( size ) === 0 ) return I18n.get( "sky.equator" );
    return size + "° " + I18n.get( latitude < 0 ? "sun.compass_s" : "sun.compass_n" );
  }
}
GlobeSky.latitudes = [ 60 , 30 , 0 , -30 , -60 ];
GlobeSky.moonShader = `
in vec3 v_positionEC;
in vec3 v_normalEC;
in vec4 v_color;
void main() {
  float lit = smoothstep( -0.05 , 0.15 , dot( normalize( v_normalEC ) , czm_lightDirectionEC ) );
  out_FragColor = vec4( v_color.rgb * mix( 0.15 , 1.0 , lit ) , 1.0 );
}`;
