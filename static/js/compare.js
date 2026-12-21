// Two places side by side on the Sun and shade screen: the chosen one, and a
// second one from the saved places, a search or a click on the globe.
//
// Most of it is worked out here. "Count clouds" adds past weather from
// Open-Meteo, through the server; with it off nothing is asked.
const Compare = {
  // { name , lat , lon , timezone , ... }, with an id when it is a saved one.
  other: null,
  metric: "length",
  day: null,
  years: new Map(),
  // What the server said about each point: { state: "waiting" }, or its answer.
  climates: new Map(),
  charted: "",
  cloudsKey: "sunlight.compare_clouds",

  init() {
    const clouds = Dom.get( "compare-clouds" );
    clouds.checked = this.remembered();
    clouds.addEventListener( "change" , () => {
      try { localStorage.setItem( this.cloudsKey , clouds.checked ? "on" : "off" ); } catch ( error ) { /* Private window: only until the reload. */ }
      if ( !clouds.checked && this.metric === "real" ) this.setMetric( "length" );
      Shade.paint();
    } );
    Dom.get( "compare-select" ).addEventListener( "change" , ( event ) => this.set( Places.list.find( ( place ) => place.id === event.target.value ) || null ) );
    Dom.onPress( Dom.get( "compare-clear" ) , () => this.set( null ) );
    Dom.onPress( Dom.get( "compare-save" ) , () => this.save() );
    Dom.onSubmit( Dom.get( "compare-form" ) , ( event ) => {
      event.preventDefault();
      return Places.search( Dom.get( "compare-query" ).value.trim() , Dom.get( "compare-results" ) , ( place ) => {
        Dom.clear( Dom.get( "compare-results" ) );
        Dom.get( "compare-query" ).value = "";
        this.set( Places.sameAs( place ) || place );
      } );
    } );
    Dom.get( "compare-metric" ).addEventListener( "change" , ( event ) => { this.setMetric( event.target.value ); Shade.paint(); } );
    window.addEventListener( "places" , () => this.onPlaces() );
  },

  remembered() {
    try { return localStorage.getItem( this.cloudsKey ) !== "off"; } catch ( error ) { return true; }
  },

  setMetric( metric ) {
    this.metric = metric;
    Dom.get( "compare-metric" ).value = metric;
  },

  clouds() {
    return Dom.get( "compare-clouds" ).checked;
  },

  set( place ) {
    if ( place && place.id && place.id === Places.current.id ) {
      Dom.toast( I18n.get( "compare.same" ) , "ok" );
      Dom.get( "compare-select" ).value = this.other && this.other.id ? this.other.id : "";
      return;
    }
    this.other = place;
    this.forgetFailures();
    Shade.paint();
  },

  // A spot on the globe has no name and no clock of its own yet. Until the
  // server says which one, the sun's: an hour for every 15 degrees.
  pickSpot( { lat , lon } ) {
    const spot = { lat: Number( lat.toFixed( 2 ) ) , lon: Number( lon.toFixed( 2 ) ) };
    const hours = Math.round( spot.lon / 15 );
    const degrees = ( value , plus , minus ) => Math.abs( value ).toFixed( 1 ) + "° " + I18n.get( "sun.compass_" + ( value < 0 ? minus : plus ) );
    this.set( Object.assign( spot , {
      name: I18n.get( "compare.spot" ).replace( "{where}" , degrees( spot.lat , "n" , "s" ) + ", " + degrees( spot.lon , "e" , "w" ) ),
      region: "",
      country: "",
      // These names count the other way: Etc/GMT+5 is five hours behind.
      timezone: hours ? "Etc/GMT" + ( hours > 0 ? "-" : "+" ) + Math.abs( hours ) : "UTC",
      clicked: true,
    } ) );
  },

  // The saved places changed: the second one may be new among them, renamed,
  // gone, or the one now looked at.
  onPlaces() {
    if ( !this.other ) return this.paintPicker();
    const saved = Places.sameAs( this.other );
    if ( saved ) this.other = saved;
    else if ( this.other.id ) this.other = Object.assign( {} , this.other , { id: undefined } );
    return Shade.paint();
  },

  async save() {
    const place = this.other;
    if ( !place.clicked ) {
      try {
        await Places.add( place , false );
      } catch ( error ) {
        App.showError( Dom.worded( error ) );
      }
      return;
    }
    await Dom.form( {
      title: I18n.get( "compare.save" ),
      fields: [ { name: "name" , label: I18n.get( "places.name_label" ) , value: place.name , required: true , maxLength: 80 } ],
      save: ( values ) => Places.add( Object.assign( {} , place , { name: values.name } ) , false ),
    } );
  },

  // --- Past weather ---

  spotKey( place ) {
    return place.lat + " " + place.lon;
  },

  forgetFailures() {
    this.climates.forEach( ( answer , key ) => { if ( answer.state === "failed" ) this.climates.delete( key ); } );
  },

  // What is known of a place's weather, asking for it the first time.
  climate( place ) {
    if ( !this.clouds() ) return { state: "off" };
    const key = this.spotKey( place );
    if ( !this.climates.has( key ) ) {
      this.climates.set( key , { state: "waiting" } );
      this.ask( place , key );
    }
    return this.climates.get( key );
  },

  async ask( place , key ) {
    let answer;
    try {
      answer = await Api.sunClimate( place.lat , place.lon );
    } catch ( error ) {
      answer = { state: "failed" };
    }
    this.climates.set( key , answer );
    // The second place may be another one by now.
    if ( answer.timezone && this.other && this.other.clicked && !this.other.id && this.spotKey( this.other ) === key ) {
      this.other = Object.assign( {} , this.other , { timezone: answer.timezone } );
    }
    Shade.paint();
  },

  // --- The numbers ---

  // Daylight in milliseconds and sun strength in kWh, for each day of a year.
  year( place , year ) {
    const key = this.spotKey( place ) + " " + place.timezone + " " + year;
    if ( !this.years.has( key ) ) {
      if ( this.years.size > 20 ) this.years.clear();
      const policy = ClockRules.policies( place.timezone , year ).current;
      const days = Array.from( { length: ClockRules.daysIn( year ) } , ( _ , index ) => ClockRules.addDays( year + "-01-01" , index ) );
      const sum = ( values ) => values.reduce( ( total , value ) => total + value , 0 );
      const length = days.map( ( day ) => SunMath.day( place , ClockRules.dayStart( policy , day ) ).length );
      const strength = days.map( ( day ) => SunMath.strength( place.lat , day ) );
      this.years.set( key , { length , strength , lengthYear: sum( length ) , strengthYear: sum( strength ) } );
    }
    return this.years.get( key );
  },

  // Everything the table and the chart say about one place.
  facts( place ) {
    const policy = ClockRules.zonePolicy( place.timezone , this.day );
    return {
      place,
      policy,
      sun: SunMath.day( place , ClockRules.dayStart( policy , this.day ) ),
      strength: SunMath.strength( place.lat , this.day ),
      year: this.year( place , Number( this.day.slice( 0 , 4 ) ) ),
      climate: this.climate( place ),
    };
  },

  paint( day ) {
    this.day = day;
    if ( this.other && this.other.id && this.other.id === Places.current.id ) this.other = null;
    const facts = [ Places.current , this.other ].filter( Boolean ).map( ( place ) => this.facts( place ) );
    this.paintPicker();
    this.paintTable( facts );
    this.paintSummary( facts );
    this.paintNote( facts );
    this.paintChart( facts );
  },

  paintPicker() {
    const select = Dom.get( "compare-select" );
    const choices = Places.list.filter( ( place ) => !Places.current || place.id !== Places.current.id );
    const unsaved = Boolean( this.other ) && !this.other.id;
    const first = unsaved ? Places.label( this.other ) : I18n.get( "compare.select_none" );
    const key = JSON.stringify( [ first , ...choices.map( ( place ) => [ place.id , Places.label( place ) ] ) ] );
    // Left alone while nothing in it changed: it may be open.
    if ( this.picked !== key ) {
      this.picked = key;
      Dom.swap( select , Dom.el( "option" , { text: first , attrs: { value: "" } } ),
        ...choices.map( ( place ) => Dom.el( "option" , { text: Places.label( place ) , attrs: { value: place.id } } ) ) );
    }
    select.value = this.other && this.other.id ? this.other.id : "";
    Dom.show( Dom.get( "compare-clear" ) , Boolean( this.other ) );
    Dom.show( Dom.get( "compare-save" ) , unsaved );
  },

  key( index ) {
    return Dom.el( "i" , { class: "place-key place-key-" + ( index ? "two" : "one" ) , attrs: { "aria-hidden": "true" } } );
  },

  named( place , index ) {
    return Dom.el( "span" , { class: "d-inline-flex align-items-center gap-1" , children: [ this.key( index ) , Dom.el( "span" , { text: place.name } ) ] } );
  },

  paintTable( facts ) {
    const word = ( name , value , digits = 0 ) => I18n.get( "compare." + name ).replace( "{value}" , value.toLocaleString( [] , { maximumFractionDigits: digits } ) );
    const clock = ( at , policy ) => ( at === null ? I18n.get( "sun.none" ) : ClockRules.time( at , policy.offsetAt( at ) ) );
    // sizeOf is left out where more is not a thing to compare.
    const row = ( name , textOf , sizeOf ) => {
      const sizes = sizeOf && facts.length > 1 ? facts.map( sizeOf ) : [];
      const texts = facts.map( textOf );
      const winner = sizes.length && sizes.every( Number.isFinite ) && texts[ 0 ] !== texts[ 1 ] ? sizes.indexOf( Math.max( ...sizes ) ) : -1;
      return Dom.el( "tr" , { children: [
        Dom.el( "th" , { text: I18n.get( "compare." + name ) , attrs: { scope: "row" } } ),
        ...texts.map( ( text , index ) => Dom.el( "td" , { class: index === winner ? "fw-bold" : "" , children: [
          Dom.el( "span" , { text } ),
          ...( index === winner ? [ Dom.el( "span" , { class: "visually-hidden" , text: " " + I18n.get( "compare.more" ) } ) ] : [] ),
        ] } ) ),
      ] } );
    };
    const group = ( text ) => Dom.el( "tr" , { class: "compare-group" , children: [ Dom.el( "th" , { text , attrs: { colspan: facts.length + 1 , scope: "colgroup" } } ) ] } );
    const real = ( field , unit ) => [
      ( each ) => ( each.climate.state === "ok" ? word( unit , each.climate[ field ] ) : I18n.get( "compare." + each.climate.state ) ),
      ( each ) => ( each.climate.state === "ok" ? each.climate[ field ] : NaN ),
    ];
    const rows = [
      group( I18n.get( "compare.group_day" ).replace( "{day}" , ClockRules.dayText( this.day , { weekday: undefined , month: "long" } ) ) ),
      row( "sunrise" , ( each ) => clock( each.sun.sunrise , each.policy ) ),
      row( "sunset" , ( each ) => clock( each.sun.sunset , each.policy ) ),
      row( "daylight" , ( each ) => SunMath.lengthText( each.sun.length ) , ( each ) => each.sun.length ),
      row( "noon_height" , ( each ) => Math.round( each.sun.noonHeight ) + "°" , ( each ) => each.sun.noonHeight ),
      row( "strength" , ( each ) => word( "energy_unit" , each.strength , 1 ) , ( each ) => each.strength ),
      group( I18n.get( "compare.group_year" ) ),
      row( "daylight" , ( each ) => word( "hours" , each.year.lengthYear / 3600000 ) , ( each ) => each.year.lengthYear ),
      row( "strength" , ( each ) => word( "energy_unit" , each.year.strengthYear ) , ( each ) => each.year.strengthYear ),
    ];
    if ( this.clouds() ) {
      rows.push( group( I18n.get( "compare.group_real" ) ) , row( "sunshine" , ...real( "sun_hours_year" , "hours" ) ) , row( "energy" , ...real( "energy_kwh_year" , "energy_unit" ) ) );
    }
    Dom.swap( Dom.get( "compare-table" ),
      Dom.el( "thead" , { children: [ Dom.el( "tr" , { children: [
        Dom.el( "td" ),
        ...facts.map( ( each , index ) => Dom.el( "th" , { attrs: { scope: "col" } , children: [ this.named( each.place , index ) ] } ) ),
      ] } ) ] } ),
      Dom.el( "tbody" , { children: rows } ) );
  },

  // Who gets more over a year: real sunshine when it is known for both.
  paintSummary( facts ) {
    const line = Dom.get( "compare-summary" );
    const waiting = facts.some( ( each ) => each.climate.state === "waiting" );
    Dom.show( line , facts.length > 1 && !waiting );
    if ( facts.length < 2 || waiting ) return;
    const known = facts.every( ( each ) => each.climate.state === "ok" );
    const sizeOf = ( each ) => ( known ? each.climate.sun_hours_year : each.year.strengthYear );
    const [ more , less ] = facts.slice().sort( ( a , b ) => sizeOf( b ) - sizeOf( a ) );
    const ratio = sizeOf( more ) / Math.max( 1 , sizeOf( less ) );
    const kind = ratio < 1.03 ? "same" : ratio < 2 ? "percent" : "times";
    Dom.text( line , I18n.get( "compare." + kind + ( known ? "_real" : "_clear" ) )
      .replace( "{one}" , () => more.place.name ).replace( "{two}" , () => less.place.name )
      .replace( "{percent}" , Math.round( ( ratio - 1 ) * 100 ) ).replace( "{times}" , ratio.toLocaleString( [] , { maximumFractionDigits: 1 } ) ) );
  },

  paintNote( facts ) {
    const states = facts.map( ( each ) => each.climate.state );
    const state = [ "off" , "waiting" , "failed" ].find( ( each ) => states.includes( each ) ) || "on";
    const { climate } = facts[ 0 ];
    Dom.text( Dom.get( "compare-note" ) , I18n.get( "compare.note_" + state ).replace( "{first}" , climate.first_year ).replace( "{last}" , climate.last_year ) );
  },

  // --- The chart ---

  // A place's values for the days of the year, or null while there are none.
  values( each ) {
    if ( this.metric === "strength" ) return each.year.strength;
    if ( this.metric === "length" ) return each.year.length.map( ( length ) => length / 3600000 );
    if ( each.climate.state !== "ok" ) return null;
    const year = this.day.slice( 0 , 4 );
    return each.year.length.map( ( _ , index ) => each.climate.sun_hours[ Number( ClockRules.addDays( year + "-01-01" , index ).slice( 5 , 7 ) ) - 1 ] );
  },

  valueText( value ) {
    if ( value === null ) return I18n.get( "sun.none" );
    if ( this.metric === "strength" ) return I18n.get( "compare.energy_unit" ).replace( "{value}" , value.toFixed( 1 ) );
    return SunMath.lengthText( value * 3600000 );
  },

  // Drawn again only when a line changes; the mark for the day moves alone.
  paintChart( facts ) {
    Dom.get( "compare-metric" ).querySelector( "[value=real]" ).disabled = !this.clouds();
    const year = this.day.slice( 0 , 4 );
    const key = JSON.stringify( [ year , this.metric , ...facts.map( ( each ) => [ this.spotKey( each.place ) , each.place.name , each.place.timezone , each.climate.state ] ) ] );
    if ( this.charted !== key ) {
      this.charted = key;
      this.series = facts.map( ( each ) => ( { place: each.place , values: this.values( each ) } ) );
      this.drawChart( year );
    }
    const x = ClockRules.dayOfYear( this.day ) + 0.5;
    const mark = Dom.get( "compare-chart" ).querySelector( ".compare-day" );
    mark.setAttribute( "x1" , x );
    mark.setAttribute( "x2" , x );
    if ( !this.over ) this.read( this.day );
  },

  drawChart( year ) {
    const svg = SunMath.svg;
    const count = ClockRules.daysIn( Number( year ) );
    const top = this.metric === "length" ? 24 : Math.max( 4 , Math.ceil( Math.max( ...this.series.flatMap( ( each ) => each.values || [ 0 ] ) ) / 4 ) * 4 );
    const line = ( kind , attrs ) => svg( "line" , Object.assign( { class: kind , x1: 0 , x2: 0 , y1: 0 , y2: 100 } , attrs ) );
    const over = line( "compare-over" , { visibility: "hidden" } );
    const plot = svg( "svg" , { class: "compare-plot" , viewBox: "0 0 " + count + " 100" , preserveAspectRatio: "none" , role: "img" ,
      "aria-label": I18n.get( "compare.chart_label" ).replace( "{metric}" , I18n.get( "compare.metric_" + this.metric ) ).replace( "{year}" , year ) } , [
      ...[ 0.5 , 50 , 99.5 ].map( ( y ) => line( "compare-grid" , { x2: count , y1: y , y2: y } ) ),
      ...this.series.map( ( each , index ) => ( each.values ? svg( "polyline" , { class: "compare-line compare-line-" + ( index ? "two" : "one" ) ,
        points: each.values.map( ( value , day ) => ( day + 0.5 ) + "," + ( 100 - 98 * value / top - 1 ).toFixed( 2 ) ).join( " " ) } ) : null ) ).filter( Boolean ),
      line( "compare-day" ),
      over,
    ] );
    const dayAt = ( event ) => {
      const box = plot.getBoundingClientRect();
      const index = Math.floor( ( event.clientX - box.left ) / box.width * count );
      return ClockRules.addDays( year + "-01-01" , Math.max( 0 , Math.min( count - 1 , index ) ) );
    };
    plot.addEventListener( "click" , ( event ) => Shade.go( dayAt( event ) , Shade.minutes ) );
    plot.addEventListener( "pointermove" , ( event ) => {
      this.over = true;
      const day = dayAt( event );
      const x = ClockRules.dayOfYear( day ) + 0.5;
      Object.entries( { x1: x , x2: x , visibility: "visible" } ).forEach( ( [ name , value ] ) => over.setAttribute( name , value ) );
      this.read( day );
    } );
    plot.addEventListener( "pointerleave" , () => {
      this.over = false;
      over.setAttribute( "visibility" , "hidden" );
      this.read( this.day );
    } );
    this.over = false;
    const unit = ( value ) => Dom.el( "span" , { text: I18n.get( this.metric === "strength" ? "compare.axis_energy" : "compare.axis_hours" ).replace( "{value}" , value ) } );
    const months = Array.from( { length: 12 } , ( _ , month ) => Dom.el( "span" , { text: new Date( Date.UTC( 2026 , month , 1 ) ).toLocaleDateString( [] , { timeZone: "UTC" , month: "narrow" } ) } ) );
    Dom.swap( Dom.get( "compare-chart" ),
      Dom.el( "div" , { class: "compare-axis" , attrs: { "aria-hidden": "true" } , children: [ top , top / 2 , 0 ].map( unit ) } ),
      plot,
      Dom.el( "div" , { class: "compare-months" , attrs: { "aria-hidden": "true" } , children: months } ) );
  },

  // The legend, with each line's value on a day.
  read( day ) {
    Dom.text( Dom.get( "compare-reading" ) , ClockRules.dayText( day , { weekday: undefined , month: "long" } ) );
    const index = ClockRules.dayOfYear( day );
    Dom.swap( Dom.get( "compare-legend" ) , ...this.series.map( ( each , which ) => Dom.el( "span" , { class: "d-inline-flex align-items-center gap-2" , children: [
      this.named( each.place , which ),
      Dom.el( "strong" , { text: this.valueText( each.values ? each.values[ index ] : null ) } ),
    ] } ) ) );
  },
};
