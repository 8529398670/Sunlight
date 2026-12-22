// The Glare screen: when the sun will be in the driver's eyes on a drive. The
// server plans the drive and works out the sun (app/core/glare.py); this
// asks, and draws the answer.
const Glare = {
  // The two ends as chosen from a search: { name , lat , lon } or null.
  ends: { start: null , end: null },
  // The stops between them, in the order driven: keys of ends too, each
  // "stop-" and a number that is never used again.
  stops: [],
  stopsMade: 0,
  // The roads an imported drive was drawn with, as the server encodes them,
  // and the places they were drawn between: { roads , places } or null. They
  // hold only while the form has those places.
  drawn: null,
  // As many as the server takes (STOPS_MOST in app/routes/glare.py).
  stopsMost: 10,
  // The drive and the way back, which is planned as a drive of its own. Each
  // has its answer, or the problem there was, and what is chosen on it: one of
  // its routes, and picked: a leg of that, or -1 for the whole route.
  views: {
    there: { answer: null , problem: "" , chosen: 0 , picked: -1 , allSeasons: false , fitted: false },
    back: { answer: null , problem: "" , chosen: 0 , picked: -1 , allSeasons: false , fitted: false },
  },
  // Which of the two is on the screen.
  way: "there",
  // Whether the form folds to one line at the next answer.
  folds: false,
  // Whether another drive was opened, so its answer is to be scrolled to.
  fresh: false,
  // Counts the checks, so a slow answer never replaces a newer one.
  asked: 0,
  // Whether the last of them is still under way.
  checking: false,
  drives: [],
  // The addresses used before, the last one first.
  recent: [],
  // How many of the year's seasons are listed before all are asked for.
  seasonsFirst: 4,
  // How much of the worst glare still counts as the peak.
  peakShare: 0.8,
  // What is on the screen: the chosen route at the chosen time, which while
  // the slider moves is read from the day's levels.
  shown: null,
  // What to do once both ends are chosen: "check" or "save".
  wanted: "check",
  // The line on the year's map at the time of leaving.
  yearTime: null,
  // The lines on the strips at the time of leaving, and the hours of the day
  // the strips show.
  stripTimes: [],
  hoursShown: { from: 6 , to: 20 },
  // Under this many seconds of glare, a time of leaving is clear
  // (WINDOW_SECONDS in app/core/glare.py).
  clearSeconds: 30,
  // The minutes a clear time to leave keeps from any glare.
  clearSpare: 10,
  worstKey: "glare-worst-open",
  // The animation frame that will draw the preview, or 0.
  previewing: 0,
  map: null,

  // What the rest of this reads and changes is the way on the screen.
  get answer() { return this.views[ this.way ].answer; },
  get chosen() { return this.views[ this.way ].chosen; },
  set chosen( index ) { this.views[ this.way ].chosen = index; },
  get picked() { return this.views[ this.way ].picked; },
  set picked( index ) { this.views[ this.way ].picked = index; },
  get allSeasons() { return this.views[ this.way ].allSeasons; },
  set allSeasons( all ) { this.views[ this.way ].allSeasons = all; },
  get fitted() { return this.views[ this.way ].fitted; },
  set fitted( fitted ) { this.views[ this.way ].fitted = fitted; },

  init() {
    [ "start" , "end" ].forEach( ( side ) => this.wire( side ) );
    Dom.onPress( Dom.get( "glare-add-stop" ) , () => {
      this.editing( true );
      const side = this.addStop( null );
      Dom.reveal( Dom.get( "glare-" + side + "-row" ) , "center" );
      Dom.get( "glare-" + side ).focus( { preventScroll: true } );
    } );
    Dom.onPress( Dom.get( "glare-swap" ) , () => this.swap() );
    const link = Dom.get( "glare-link" );
    link.addEventListener( "input" , () => Dom.clearFieldError( link ) );
    link.addEventListener( "keydown" , ( event ) => {
      if ( event.key !== "Enter" ) return;
      event.preventDefault();
      Dom.press( Dom.get( "glare-import" ) , () => this.importLink() )( event );
    } );
    Dom.onPress( Dom.get( "glare-import" ) , () => this.importLink() );
    Dom.get( "glare-follow" ).addEventListener( "change" , () => { this.paintSaved(); this.again(); } );
    Dom.onPress( Dom.get( "glare-here" ) , () => this.useHere() );
    Dom.onPress( Dom.get( "glare-save" ) , () => this.save() );
    Dom.onSubmit( Dom.get( "glare-form" ) , ( event ) => { event.preventDefault(); this.wanted = "check"; this.folds = true; return this.check(); } );
    // Done with an address still to be chosen searches for it.
    Dom.onPress( Dom.get( "glare-edit-toggle" ) , () => {
      const open = Dom.get( "glare-edit" ).hidden;
      if ( !open && this.missing().length ) { this.folds = true; return this.check(); }
      return this.editing( open );
    } );
    Dom.get( "glare-way" ).querySelectorAll( "[data-way]" ).forEach( ( button ) => Dom.onPress( button , () => this.pick( button.getAttribute( "data-way" ) , this.views[ button.getAttribute( "data-way" ) ].picked ) ) );
    const slider = Dom.get( "glare-slider" );
    slider.addEventListener( "input" , () => { this.setTime( Number( slider.value ) ); this.preview(); } );
    slider.addEventListener( "change" , () => this.again() );
    Dom.get( "glare-time" ).addEventListener( "change" , () => { this.setTime( this.minutesOf( Dom.get( "glare-time" ).value ) ); this.again(); } );
    Dom.get( "glare-date" ).addEventListener( "change" , () => this.again() );
    Dom.get( "glare-engine" ).addEventListener( "change" , () => { this.wantedEngine = Dom.get( "glare-engine" ).value; this.again(); } );
    Dom.swap( Dom.get( "glare-slider-hours" ) , ...this.hours() );
    Dom.swap( Dom.get( "glare-hours" ) , ...this.hours() );
    Dom.onPress( Dom.get( "glare-seasons-more" ) , () => {
      this.allSeasons = true;
      this.paintYear( this.answer.routes[ this.chosen ] );
      Dom.get( "glare-seasons" ).children[ this.seasonsFirst ].focus( { preventScroll: true } );
    } );
    const fold = Dom.get( "glare-worst-fold" );
    try { fold.open = window.localStorage.getItem( this.worstKey ) === "1"; } catch ( error ) { /* Private window: closed. */ }
    fold.addEventListener( "toggle" , () => {
      try { window.localStorage.setItem( this.worstKey , fold.open ? "1" : "0" ); } catch ( error ) { /* Private window: only until the reload. */ }
    } );
    window.addEventListener( "place" , () => this.paintHere() );
    window.addEventListener( "nav" , ( event ) => { if ( event.detail.screen === "glare" ) this.open(); } );
    const now = ClockRules.now( Intl.DateTimeFormat().resolvedOptions().timeZone );
    Dom.get( "glare-date" ).value = now.day;
    this.setTime( now.minutes );
    return Promise.all( [ this.loadDrives() , this.loadRecent() ] );
  },

  // The marks under a whole day.
  hours() {
    return [ 0 , 6 , 12 , 18 , 24 ].map( ( hour ) => {
      const mark = Dom.el( "span" , { text: new Date( hour * 3600000 ).toLocaleTimeString( [] , { timeZone: "UTC" , hour: "numeric" } ) } );
      mark.style.left = ( hour / 24 * 100 ) + "%";
      return mark;
    } );
  },

  // The field of one end or stop, its search button and its lists.
  wire( side ) {
    const input = Dom.get( "glare-" + side );
    input.addEventListener( "input" , () => {
      this.ends[ side ] = null;
      Dom.clear( Dom.get( "glare-" + side + "-results" ) );
      this.offer( side );
      this.paintSaved();
    } );
    // A press too: the list may have been closed with the field still focused.
    [ "focus" , "click" ].forEach( ( kind ) => input.addEventListener( kind , () => this.offer( side ) ) );
    const group = input.closest( ".glare-end" );
    group.addEventListener( "focusout" , ( event ) => { if ( !group.contains( event.relatedTarget ) ) this.hideRecent( side ); } );
    group.addEventListener( "keydown" , ( event ) => this.moveInRecent( side , event ) );
    // Pressing the list keeps the field's focus, or it would close first.
    Dom.get( "glare-" + side + "-recent" ).addEventListener( "mousedown" , ( event ) => event.preventDefault() );
    input.addEventListener( "keydown" , ( event ) => {
      if ( event.key !== "Enter" || this.ends[ side ] ) return;
      event.preventDefault();
      Dom.press( Dom.get( "glare-" + side + "-search" ) , () => this.search( side ) )( event );
    } );
    Dom.onPress( Dom.get( "glare-" + side + "-search" ) , () => this.search( side ) );
  },

  // Every place of the drive, in the order driven.
  sides() {
    return [ "start" , ...this.stops , "end" ];
  },

  // The places still to be chosen. An empty stop is no stop.
  missing() {
    return this.sides().filter( ( side ) => !this.ends[ side ] && ( !this.stops.includes( side ) || Dom.get( "glare-" + side ).value.trim() !== "" ) );
  },

  chosenStops() {
    return this.stops.map( ( side ) => this.ends[ side ] ).filter( Boolean );
  },

  placesKey() {
    return this.sides().map( ( side ) => this.ends[ side ] ).filter( Boolean ).map( ( { lat , lon } ) => lat.toFixed( 5 ) + "," + lon.toFixed( 5 ) ).join( ";" );
  },

  // The drawn roads the drive is to follow, or "" to have it planned.
  followed() {
    return this.drawn && this.drawn.places === this.placesKey() && Dom.get( "glare-follow" ).checked ? this.drawn.roads : "";
  },

  // One more stop, after the others: a row of its own, with ids like an end's
  // so the same code serves both. Answers its side.
  addStop( spot ) {
    this.stopsMade += 1;
    const side = "stop-" + this.stopsMade;
    const id = "glare-" + side;
    const icon = ( name , look , work ) => {
      const button = Dom.el( "button" , { class: "btn btn-sm " + look , attrs: { type: "button" , "data-stop-action": name } , children: [ Dom.el( "i" , { class: "bi bi-" + { earlier: "arrow-up" , later: "arrow-down" , remove: "x-lg" }[ name ] , attrs: { "aria-hidden": "true" } } ) ] } );
      Dom.onPress( button , work );
      return button;
    };
    Dom.get( "glare-stops" ).append( Dom.el( "div" , { class: "mb-3" , attrs: { id: id + "-row" } , children: [
      // Beside the label, or a phone has no room left for the address.
      Dom.el( "div" , { class: "d-flex align-items-center justify-content-between mb-2" , children: [
        Dom.el( "label" , { class: "form-label mb-0" , attrs: { for: id } } ),
        Dom.el( "div" , { class: "d-flex gap-1" , children: [
          icon( "earlier" , "btn-outline-secondary" , () => this.moveStop( side , -1 ) ),
          icon( "later" , "btn-outline-secondary" , () => this.moveStop( side , 1 ) ),
          icon( "remove" , "btn-outline-danger" , () => this.removeStop( side ) ),
        ] } ),
      ] } ),
      Dom.el( "div" , { class: "input-group glare-end" , children: [
        Dom.el( "input" , { class: "form-control" , attrs: { id , type: "text" , maxlength: "200" , autocomplete: "off" , "data-no-track": "" , placeholder: I18n.get( "glare.placeholder" ) } } ),
        Dom.el( "button" , { class: "btn btn-outline-secondary" , text: I18n.get( "glare.search" ) , attrs: { id: id + "-search" , type: "button" , "data-stop-action": "search" } } ),
        Dom.el( "div" , { class: "glare-recent list-group shadow" , attrs: { id: id + "-recent" , role: "group" , "aria-label": I18n.get( "glare.recent" ) , hidden: "" } } ),
      ] } ),
      Dom.el( "div" , { class: "mt-2" , attrs: { id: id + "-results" , "aria-live": "polite" } } ),
    ] } ) );
    this.stops.push( side );
    this.ends[ side ] = null;
    this.wire( side );
    this.paintStops();
    if ( spot ) this.setEnd( side , spot );
    return side;
  },

  dropStop( side ) {
    this.stops = this.stops.filter( ( each ) => each !== side );
    delete this.ends[ side ];
    Dom.get( "glare-" + side + "-row" ).remove();
  },

  removeStop( side ) {
    const counted = Boolean( this.ends[ side ] || this.answer );
    this.dropStop( side );
    this.paintStops();
    this.paintSaved();
    Dom.get( "glare-add-stop" ).focus( { preventScroll: true } );
    return counted ? this.again() : null;
  },

  moveStop( side , step ) {
    const from = this.stops.indexOf( side );
    const to = from + step;
    if ( to < 0 || to >= this.stops.length ) return null;
    this.stops.splice( from , 1 );
    this.stops.splice( to , 0 , side );
    this.paintStops();
    this.paintSaved();
    return this.again();
  },

  // The rows in the order of the stops, each numbered by it.
  paintStops() {
    const holder = Dom.get( "glare-stops" );
    const rows = this.stops.map( ( side ) => Dom.get( "glare-" + side + "-row" ) );
    // Only what is out of place moves, or a button would lose its focus.
    const focused = document.activeElement;
    if ( rows.some( ( row , index ) => holder.children[ index ] !== row ) ) holder.append( ...rows );
    if ( holder.contains( focused ) ) focused.focus( { preventScroll: true } );
    rows.forEach( ( row , index ) => {
      const words = ( key ) => I18n.get( "glare.stop_" + key ).replace( "{number}" , index + 1 );
      Dom.text( row.querySelector( "label" ) , words( "label" ) );
      row.querySelectorAll( "[data-stop-action]" ).forEach( ( button ) => {
        const action = button.getAttribute( "data-stop-action" );
        button.setAttribute( "aria-label" , words( action ) );
        if ( action !== "search" ) button.title = words( action );
        if ( action === "earlier" || action === "later" ) Dom.show( button , rows.length > 1 );
      } );
    } );
    Dom.show( Dom.get( "glare-add-stop" ) , this.stops.length < this.stopsMost );
  },

  minutesOf( clock ) {
    return clock ? Number( clock.slice( 0 , 2 ) ) * 60 + Number( clock.slice( 3 , 5 ) ) : 0;
  },

  setTime( minutes ) {
    const slider = Dom.get( "glare-slider" );
    Dom.get( "glare-time" ).value = this.clock( minutes );
    slider.value = minutes;
    slider.setAttribute( "aria-valuetext" , ClockRules.minutesText( minutes ) );
    this.paintSaved();
  },

  clock( minutes ) {
    return String( Math.floor( minutes / 60 ) ).padStart( 2 , "0" ) + ":" + String( minutes % 60 ).padStart( 2 , "0" );
  },

  // Each time the screen opens: a key added in Settings adds a service.
  async open() {
    this.paintHere();
    // Before the services are known: the drive says which one it needs.
    this.openItem();
    try {
      const answer = await Api.glareServices();
      const select = Dom.get( "glare-engine" );
      const before = select.value || this.wantedEngine;
      Dom.swap( select , ...answer.services.map( ( each ) => Dom.el( "option" , { text: each.name , attrs: { value: each.id } } ) ) );
      this.setEngine( before );
      this.paintLine();
      Dom.show( Dom.get( "glare-no-service" ) , answer.services.length === 0 );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
    if ( this.answer ) this.paintMap();
  },

  // The drive the address bar names (/glare/<id>), as it was saved, unless
  // that is on the screen or on its way there.
  openItem() {
    const id = Nav.item();
    if ( !id ) return null;
    const drive = this.drives.find( ( each ) => each.id === id );
    const held = this.savedAs();
    if ( drive && held && held.id === id && drive.leave === Dom.get( "glare-time" ).value && ( this.answer || this.checking ) ) return null;
    if ( drive ) return this.openDrive( drive );
    Nav.setItem( "glare" , "" );
    this.showProblem( I18n.get( "glare.no_such_drive" ) );
    return null;
  },

  // The saved drive the form shows, or undefined.
  savedAs() {
    const { start , end } = this.ends;
    if ( this.missing().length ) return undefined;
    const stops = this.chosenStops();
    const same = ( a , b ) => Math.abs( a.lat - b.lat ) < 0.00002 && Math.abs( a.lon - b.lon ) < 0.00002;
    const matches = this.drives.filter( ( drive ) => same( drive.start , start ) && same( drive.end , end )
      && drive.line === this.followed() && drive.stops.length === stops.length && drive.stops.every( ( stop , index ) => same( stop , stops[ index ] ) ) );
    return matches.find( ( drive ) => drive.leave === Dom.get( "glare-time" ).value ) || matches.find( ( drive ) => drive.id === this.openId ) || matches[ 0 ];
  },

  // The Save button says when this drive, at this time, is saved already, and
  // the address bar carries the saved drive's own address.
  paintSaved() {
    Dom.show( Dom.get( "glare-follow-row" ) , Boolean( this.drawn ) && this.drawn.places === this.placesKey() );
    const drive = this.savedAs();
    const saved = Boolean( drive ) && drive.leave === Dom.get( "glare-time" ).value;
    const button = Dom.get( "glare-save" );
    button.disabled = saved;
    Dom.text( button.querySelector( "span" ) , I18n.get( saved ? "glare.saved" : "glare.save" ) );
    button.title = I18n.get( saved ? "glare.saved" : "glare.save" );
    if ( drive ) this.openId = drive.id;
    this.paintLine();
    if ( drive || !this.missing().length ) Nav.setItem( "glare" , drive ? drive.id : "" );
  },

  short( spot ) {
    return spot.name.split( "," )[ 0 ];
  },

  // The places of the drive in one line, for when the form is folded.
  paintLine() {
    if ( this.missing().length ) return;
    const { start , end } = this.ends;
    const stops = this.chosenStops();
    const service = Dom.get( "glare-engine" ).selectedOptions[ 0 ];
    Dom.text( Dom.get( "glare-line-ends" ) , I18n.get( "glare.line" ).replace( "{start}" , () => start.name ).replace( "{end}" , () => end.name ) );
    Dom.text( Dom.get( "glare-line-more" ) , [
      ...( stops.length ? [ I18n.get( "glare.line_stops" ).replace( "{stops}" , () => stops.map( this.short ).join( ", " ) ) ] : [] ),
      ...( this.followed() ? [ I18n.get( "glare.line_followed" ) ] : service ? [ I18n.get( "glare.line_service" ).replace( "{service}" , () => service.textContent ) ] : [] ),
    ].join( ". " ) );
  },

  // Opens the places of the drive, or folds them to the one line. The day and
  // the time stay either way.
  editing( open ) {
    const part = Dom.get( "glare-edit" );
    const check = Dom.get( "glare-check" );
    const toggle = Dom.get( "glare-edit-toggle" );
    const focused = document.activeElement;
    Dom.show( toggle , Boolean( this.answer ) );
    toggle.setAttribute( "aria-expanded" , String( open ) );
    Dom.text( toggle.querySelector( "span" ) , I18n.get( open ? "glare.done" : "glare.edit" ) );
    toggle.title = I18n.get( open ? "glare.done" : "glare.edit" );
    if ( !open && ( part.contains( focused ) || focused === check ) ) toggle.focus( { preventScroll: true } );
    Dom.show( part , open );
    Dom.show( check , open );
    Dom.show( Dom.get( "glare-line" ) , !open );
    this.paintLine();
  },

  showProblem( words ) {
    const problem = Dom.get( "glare-problem" );
    Dom.text( problem , words );
    Dom.show( problem , true );
  },

  // Addresses used before.
  async loadRecent() {
    this.recent = ( await Api.addresses() ).addresses;
  },

  offer( side ) {
    const list = Dom.get( "glare-" + side + "-recent" );
    const words = this.ends[ side ] ? [] : Dom.get( "glare-" + side ).value.toLowerCase().split( /[\s,]+/ ).filter( Boolean );
    const rows = this.recent.filter( ( spot ) => words.every( ( word ) => spot.name.toLowerCase().includes( word ) ) ).slice( 0 , 8 );
    Dom.swap( list , ...rows.map( ( spot ) => Dom.el( "div" , { class: "list-group-item glare-recent-row d-flex" , children: [
      Dom.el( "button" , {
        class: "btn btn-link link-body-emphasis text-decoration-none",
        attrs: { type: "button" , "data-no-track": "" },
        text: spot.name,
        on: { click: () => { this.hideRecent( side ); this.choose( side , spot ); } },
      } ),
      Dom.el( "button" , {
        class: "btn btn-link link-secondary",
        attrs: { type: "button" , "data-write": "" , "data-no-track": "" , "aria-label": I18n.get( "glare.forget" ).replace( "{name}" , () => spot.name ) },
        children: [ Dom.el( "i" , { class: "bi bi-x-lg" , attrs: { "aria-hidden": "true" } } ) ],
        on: { click: () => this.forget( side , spot ) },
      } ),
    ] } ) ) );
    Dom.show( list , rows.length > 0 );
  },

  hideRecent( side ) {
    Dom.show( Dom.get( "glare-" + side + "-recent" ) , false );
  },

  moveInRecent( side , event ) {
    const list = Dom.get( "glare-" + side + "-recent" );
    if ( list.hidden ) return;
    const input = Dom.get( "glare-" + side );
    if ( event.key === "Escape" ) {
      event.preventDefault();
      input.focus();
      this.hideRecent( side );
      return;
    }
    const step = { ArrowDown: 1 , ArrowUp: -1 }[ event.key ];
    if ( !step ) return;
    const stops = [ input , ...list.querySelectorAll( ".glare-recent-row > button:first-child" ) ];
    const next = stops[ stops.indexOf( document.activeElement ) + step ];
    event.preventDefault();
    if ( next ) next.focus();
  },

  async forget( side , spot ) {
    try {
      await Undo.run( {
        label: I18n.get( "undo.address_deleted" ),
        toast: true,
        do: async () => {
          const held = this.recent.find( ( each ) => each.lat === spot.lat && each.lon === spot.lon );
          if ( held ) await Api.deleteAddress( held.id );
          await this.loadRecent();
        },
        undo: async () => { await Api.saveAddress( spot ); await this.loadRecent(); },
      } );
      if ( !Dom.get( "glare-" + side + "-recent" ).hidden ) this.offer( side );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
  },

  // An end chosen from a list: kept for next time, and with both chosen, on
  // to what was asked for.
  choose( side , spot ) {
    this.setEnd( side , { name: spot.name , lat: spot.lat , lon: spot.lon } );
    if ( !document.documentElement.hasAttribute( "data-view-only" ) ) {
      // Not worth a message: the drive works without it.
      Api.saveAddress( spot ).then( () => this.loadRecent() ).catch( () => {} );
    }
    if ( this.missing().length ) return null;
    const saving = this.wanted === "save";
    this.wanted = "check";
    const checking = this.check();
    return saving ? this.save() : checking;
  },

  engine() {
    return Dom.get( "glare-engine" ).value || this.wantedEngine || "osrm";
  },

  setEngine( id ) {
    const select = Dom.get( "glare-engine" );
    this.wantedEngine = id;
    if ( Array.from( select.options ).some( ( option ) => option.value === id ) ) select.value = id;
  },

  paintHere() {
    const button = Dom.get( "glare-here" );
    Dom.show( button , Places.current !== null );
    if ( Places.current ) Dom.text( button , I18n.get( "glare.here" ).replace( "{place}" , () => Places.current.name ) );
  },

  useHere() {
    const place = Places.current;
    this.setEnd( "start" , { name: Places.label( place ) , lat: place.lat , lon: place.lon } );
    return this.again();
  },

  setEnd( side , spot ) {
    this.ends[ side ] = spot;
    const input = Dom.get( "glare-" + side );
    input.value = spot ? spot.name : "";
    Dom.clearFieldError( input );
    Dom.clear( Dom.get( "glare-" + side + "-results" ) );
    this.paintSaved();
  },

  // Where matches should come first: around the other end, or else the chosen
  // place. Only roughly, which is all a search needs.
  near( side ) {
    const spot = this.ends[ side === "start" ? "end" : "start" ] || Places.current;
    return spot ? { lat: Number( spot.lat.toFixed( 1 ) ) , lon: Number( spot.lon.toFixed( 1 ) ) } : null;
  },

  // The drives in a Google Maps link. One is checked at once; of several, the
  // reader picks.
  async importLink() {
    const input = Dom.get( "glare-link" );
    const results = Dom.get( "glare-link-results" );
    const link = input.value.trim();
    Dom.clear( results );
    if ( link === "" ) {
      Dom.fieldError( input , I18n.get( "glare.link_missing" ) );
      return;
    }
    Dom.clearFieldError( input );
    try {
      const { drives } = await Api.importDrive( link );
      if ( input.value.trim() !== link ) return;
      const take = ( drive ) => {
        input.value = "";
        Dom.clear( results );
        // The way back is planned by the same service as the way there.
        if ( drive.engine ) this.setEngine( drive.engine );
        this.fill( drive );
        this.folds = true;
        if ( drive.line_problem ) Dom.toast( I18n.get( "glare.link_replanned" ).replace( "{problem}" , () => drive.line_problem ) , "error" );
        return this.check();
      };
      if ( drives.length === 1 ) {
        await take( drives[ 0 ] );
        return;
      }
      Dom.swap( results , Dom.el( "p" , { class: "form-text mb-1" , text: I18n.get( "glare.link_pick" ) } ) , Dom.el( "div" , { class: "list-group" , children: drives.map( ( drive ) => {
        const button = Dom.el( "button" , { class: "list-group-item list-group-item-action" , attrs: { type: "button" , "data-no-track": "" } , children: [
          Dom.el( "span" , { class: "d-block fw-semibold" , text: I18n.get( "glare.line" ).replace( "{start}" , () => this.short( drive.start ) ).replace( "{end}" , () => this.short( drive.end ) ) } ),
          ...( drive.stops.length ? [ Dom.el( "span" , { class: "d-block small text-body-secondary" , text: I18n.get( "glare.line_stops" ).replace( "{stops}" , () => drive.stops.map( this.short ).join( ", " ) ) } ) ] : [] ),
        ] } );
        Dom.onPress( button , () => take( drive ) );
        return button;
      } ) } ) );
    } catch ( error ) {
      Dom.fieldError( input , Dom.worded( error ) );
    }
  },

  async search( side ) {
    const input = Dom.get( "glare-" + side );
    const results = Dom.get( "glare-" + side + "-results" );
    const say = ( text ) => Dom.swap( results , Dom.el( "p" , { class: "text-body-secondary mb-0" , text } ) );
    const words = input.value.trim();
    this.hideRecent( side );
    // A Google Maps link in an address field is meant for the import.
    if ( /^https?:\/\//i.test( words ) ) {
      input.value = "";
      Dom.get( "glare-link" ).value = words;
      return this.importLink();
    }
    if ( words.length < 3 ) {
      Dom.fieldError( input , I18n.get( "glare.type_more" ) );
      return;
    }
    Dom.clearFieldError( input );
    try {
      const answer = await Api.searchAddresses( words , this.near( side ) );
      if ( input.value.trim() !== words ) return;
      if ( !answer.addresses.length ) {
        say( I18n.get( "glare.nothing_found" ) );
        return;
      }
      Dom.swap( results , Dom.el( "p" , { class: "form-text mb-1" , text: I18n.get( this.wanted === "save" ? "glare.pick_to_save" : "glare.pick_one" ) } ) , Dom.el( "div" , { class: "list-group" , children: answer.addresses.map( ( spot ) => Dom.el( "button" , {
        class: "list-group-item list-group-item-action",
        // An address stays out of the activity log.
        attrs: { type: "button" , "data-no-track": "" },
        text: spot.name,
        on: { click: () => {
          this.choose( side , spot );
          // Its beginning is what tells two addresses apart.
          input.setSelectionRange( 0 , 0 );
          input.scrollLeft = 0;
        } },
      } ) ) } ) );
    } catch ( error ) {
      say( Dom.worded( error ) );
    }
  },

  swap() {
    const { start , end } = this.ends;
    const typed = [ Dom.get( "glare-start" ).value , Dom.get( "glare-end" ).value ];
    this.setEnd( "start" , end );
    this.setEnd( "end" , start );
    if ( !end ) Dom.get( "glare-start" ).value = typed[ 1 ];
    if ( !start ) Dom.get( "glare-end" ).value = typed[ 0 ];
    this.stops.reverse();
    this.paintStops();
    this.paintSaved();
    return this.again();
  },

  // After a change that keeps a finished answer on the screen up to date.
  again() {
    return !this.missing().length && Dom.get( "glare-date" ).value ? this.check() : null;
  },

  async check() {
    const missing = this.missing();
    if ( missing.length ) {
      await Promise.all( missing.map( ( side ) => this.search( side ) ) );
      return;
    }
    const problem = Dom.get( "glare-problem" );
    Dom.show( problem , false );
    const asked = this.asked += 1;
    this.checking = true;
    // The answer takes the place of a preview not drawn yet.
    window.cancelAnimationFrame( this.previewing );
    this.previewing = 0;
    const spot = ( { lat , lon } ) => ( { lat , lon } );
    const stops = this.chosenStops();
    const holder = Dom.get( "glare-answer" );
    holder.setAttribute( "aria-busy" , "true" );
    // Another answer on the screen fades instead (aria-busy).
    Dom.show( Dom.get( "glare-checking" ) , !this.answer || this.fresh );
    const { start , end } = this.ends;
    const plan = async ( from , to , through , line ) => {
      try {
        const answer = await Api.checkGlare( {
          start: spot( from ), end: spot( to ), stops: through.map( spot ), line, date: Dom.get( "glare-date" ).value, leave: Dom.get( "glare-time" ).value,
          engine: this.engine(), with_line: true,
        } );
        // Those of this answer, for the map and for its name.
        return { answer: { ...answer , stops: through } , problem: "" , to: this.short( to ) };
      } catch ( error ) {
        return { answer: null , problem: Dom.worded( error ) , to: this.short( to ) };
      }
    };
    try {
      const [ there , back ] = await Promise.all( [ plan( start , end , stops , this.followed() ) , plan( end , start , stops.slice().reverse() , "" ) ] );
      if ( asked !== this.asked ) return;
      const first = !this.answer || this.fresh;
      if ( first ) this.way = "there";
      this.take( this.views.there , there );
      this.take( this.views.back , back );
      // One way alone is still an answer.
      if ( !this.answer ) this.way = this.way === "there" ? "back" : "there";
      if ( !this.answer ) {
        this.way = "there";
        Dom.show( holder , false );
        this.showProblem( there.problem );
        this.editing( true );
        return;
      }
      this.fresh = false;
      this.paint();
      if ( first || this.folds ) this.editing( false );
      this.folds = false;
      // The first answer is what was asked for; later ones change in place.
      if ( first ) {
        Dom.get( "glare-drives-card" ).open = false;
        Dom.reveal( Dom.get( "glare-form" ).closest( ".card" ) , "start" );
      }
    } finally {
      if ( asked === this.asked ) this.settled();
    }
  },

  // No check is under way.
  settled() {
    this.checking = false;
    Dom.get( "glare-answer" ).removeAttribute( "aria-busy" );
    Dom.show( Dom.get( "glare-checking" ) , false );
  },

  // A new answer for one way. The same roads as before keep what was chosen.
  take( view , found ) {
    const before = view.answer;
    const { answer } = found;
    const same = Boolean( before && answer ) && before.routes.length === answer.routes.length && before.engine === answer.engine
      && before.routes.every( ( route , index ) => route.meters === answer.routes[ index ].meters && route.legs.length === answer.routes[ index ].legs.length );
    Object.assign( view , found );
    if ( same && !this.fresh ) return;
    Object.assign( view , { chosen: 0 , picked: -1 , allSeasons: false , fitted: false } );
  },

  // Puts a way on the screen, and on it a leg, or -1 for the whole route.
  pick( way , leg ) {
    if ( !this.views[ way ].answer ) return;
    const turned = way !== this.way;
    this.way = way;
    this.picked = leg;
    this.fitted = false;
    if ( turned ) {
      this.paint();
      return;
    }
    this.paintRoads();
    this.paintMap();
  },

  // Times come with the offset they are read on: "2026-09-22T18:50:00-04:00".
  time( stamp ) {
    return ClockRules.minutesText( Number( stamp.slice( 11 , 13 ) ) * 60 + Number( stamp.slice( 14 , 16 ) ) );
  },

  // Under a minute counts as one.
  minutes( seconds ) {
    return seconds > 0 ? Math.max( 1 , Math.round( seconds / 60 ) ) : 0;
  },

  amounts( row ) {
    if ( !row.strong_seconds && !row.some_seconds ) return I18n.get( "glare.amount_none" );
    return I18n.get( !row.strong_seconds ? "glare.amount_some" : !row.some_seconds ? "glare.amount_strong" : "glare.amounts" ).replace( "{strong}" , this.minutes( row.strong_seconds ) ).replace( "{some}" , this.minutes( row.some_seconds ) );
  },

  // The seconds of glare in one of the day's rows of levels.
  countLevels( route , levels ) {
    const each = route.seconds / ( levels.length || 1 );
    const count = ( digit ) => levels.split( digit ).length - 1;
    return { strong_seconds: count( "2" ) * each , some_seconds: count( "1" ) * each };
  },

  // While the slider moves: what the day's levels say about that time. The
  // server answers for the exact time once it is let go.
  preview() {
    // Answers under way are for a time that has been left.
    this.asked += 1;
    this.settled();
    if ( !this.answer || this.previewing ) return;
    this.previewing = window.requestAnimationFrame( () => {
      this.previewing = 0;
      if ( !this.answer ) return;
      const route = this.answer.routes[ this.chosen ];
      const minutes = this.minutesOf( Dom.get( "glare-time" ).value );
      const levels = route.day_levels[ Math.floor( minutes / 5 ) ];
      const names = [ "none" , "some" , "strong" ];
      const { timezone } = this.answer;
      const policy = ClockRules.zonePolicy( timezone , this.answer.leaves.slice( 0 , 10 ) );
      const found = ClockRules.moments( policy , this.answer.leaves.slice( 0 , 10 ) , minutes );
      const at = found.at.length ? found.at[ 0 ] : found.skipped.at;
      this.shown = {
        ...this.countLevels( route , levels ),
        leaves: minutes,
        arrives: ( minutes + Math.round( route.seconds / 60 ) ) % 1440,
        at,
        line: route.line.map( ( piece , index ) => ( { level: names[ levels[ index ] ] , points: piece.points } ) ),
      };
      this.paintSummary( this.shown );
      this.markLegs( route );
      this.markTime();
      this.paintMap();
    } );
  },

  paint() {
    const route = this.answer.routes[ this.chosen ];
    this.shown = {
      strong_seconds: route.strong_seconds,
      some_seconds: route.some_seconds,
      leaves: this.minutesOf( this.answer.leaves.slice( 11 , 16 ) ),
      arrives: this.minutesOf( route.arrives.slice( 11 , 16 ) ),
      at: Date.parse( this.answer.leaves ),
      line: route.line,
    };
    Dom.show( Dom.get( "glare-answer" ) , true );
    Dom.get( "glare-way" ).querySelectorAll( "[data-way]" ).forEach( ( button ) => {
      const way = button.getAttribute( "data-way" );
      button.classList.toggle( "active" , way === this.way );
      button.setAttribute( "aria-pressed" , String( way === this.way ) );
      button.disabled = !this.views[ way ].answer;
    } );
    this.dayRows = this.rowsOf( route );
    this.paintSummary( this.shown );
    this.paintRoutes();
    this.paintLegs( route );
    this.paintRoads();
    this.paintLeave();
    this.paintMonths( route );
    this.paintTimes( route );
    this.paintYear( route );
    this.paintMap();
  },

  // The glare of leaving at every 5 minutes of the day.
  rowsOf( route ) {
    return route.day_levels.map( ( levels , index ) => ( { ...this.countLevels( route , levels ) , minutes: index * 5 } ) );
  },

  // When each leg of the way on the screen has glare, by the time you get to
  // it, with the details of the one that is picked under its row.
  paintRoads() {
    Dom.text( Dom.get( "glare-roads-heading" ) , I18n.get( "glare.roads_heading" ).replace( "{day}" , this.dayName() ) );
    this.swapRows( "glare-roads" , this.legCards.flatMap( ( { name , roads , halves , box } , index ) => {
      const open = index === this.picked;
      const row = Dom.el( "button" , {
        class: "list-group-item list-group-item-action glare-worst",
        attrs: { type: "button" , "data-key": "glare-leg-" + index , "aria-expanded": String( open ) },
        children: [
          Dom.el( "span" , { children: [
            Dom.el( "span" , { class: "d-block fw-semibold" , text: name } ),
            ...( roads ? [ Dom.el( "span" , { class: "d-block small text-body-secondary" , text: roads } ) ] : [] ),
          ] } ),
          this.worstCell( halves ),
        ],
        on: { click: () => this.pick( this.way , index === this.picked ? -1 : index ) },
      } );
      return open ? [ row , box ] : [ row ];
    } ) );
  },

  // The map is above the roads, and may be out of sight.
  mapButton() {
    const button = Dom.el( "button" , { class: "btn btn-sm btn-outline-secondary mt-2" , text: I18n.get( "glare.see_map" ) , attrs: { type: "button" } } );
    Dom.onPress( button , () => Dom.reveal( Dom.get( "glare-map-card" ) , "start" ) );
    return button;
  },

  dayName() {
    return ClockRules.dayText( this.answer.leaves.slice( 0 , 10 ) );
  },

  // The day each way as a strip of color, and in words the times that are
  // clear. Both ways and the months share one stretch of hours, so that they
  // compare.
  paintLeave() {
    const ways = [ "there" , "back" ].map( ( way ) => {
      const { answer , chosen , problem , to } = this.views[ way ];
      const route = answer ? answer.routes[ chosen ] : null;
      return { way , to , problem , route , rows: route ? this.rowsOf( route ) : [] };
    } );
    this.hoursShown = this.hoursOf( ways.filter( ( each ) => each.route ) );
    this.stripTimes = [];
    Dom.text( Dom.get( "glare-leave-heading" ) , I18n.get( "glare.leave_heading" ).replace( "{day}" , this.dayName() ) );
    const note = Dom.get( "glare-leave-note" );
    const hint = I18n.get( "glare.leave_hint" );
    Dom.text( note , hint );
    const digit = ( row ) => ( this.isClear( row ) ? "0" : row.strong_seconds > 0 ? "2" : "1" );
    Dom.swap( Dom.get( "glare-leave" ) , ...ways.map( ( { way , to , problem , route , rows } ) => Dom.el( "div" , { class: "glare-strips mb-2" , children: [
      Dom.el( "div" , { class: "fw-semibold" , text: I18n.get( "glare." + way ) } ),
      ...( route ? [ this.strips( [ rows.map( digit ).join( "" ) ] , {
        read: ( minutes ) => Dom.text( note , I18n.get( "glare.leave_at" ).replace( "{way}" , I18n.get( "glare." + way ) ).replace( "{time}" , ClockRules.minutesText( minutes ) ).replace( "{amount}" , this.told( rows[ Math.floor( minutes / 5 ) ] ) ) ),
        leave: () => Dom.text( note , hint ),
        pick: ( minutes ) => { this.pick( way , this.views[ way ].picked ); this.setTime( minutes ); return this.check(); },
      } ) ] : [] ),
      Dom.el( "div" , { class: "small glare-strips-words" , text: I18n.get( "glare.way_to" ).replace( "{place}" , () => to ) + ". " + ( route ? this.clearTimes( rows ) : I18n.get( "glare.way_failed" ).replace( "{problem}" , () => problem ) ) } ),
    ] } ) ) , this.stripHours() );
    this.markTime();
  },

  // The glare of a time of leaving, in the words the strips go by.
  told( row ) {
    return this.cost( row ) > 0 && this.isClear( row ) ? I18n.get( "glare.summary_glimpse" ) : this.amounts( row );
  },

  isClear( row ) {
    return row.strong_seconds + row.some_seconds < this.clearSeconds;
  },

  // The whole hours around all the glare of the day and the year, both ways.
  hoursOf( ways ) {
    const found = [];
    ways.forEach( ( { route , rows } ) => {
      rows.forEach( ( row ) => { if ( this.cost( row ) ) found.push( row.minutes ); } );
      route.year_levels.forEach( ( levels ) => Array.from( levels ).forEach( ( level , index ) => { if ( level !== "0" ) found.push( index * 1440 / levels.length ); } ) );
    } );
    if ( !found.length ) return { from: 6 , to: 20 };
    const ends = found.reduce( ( kept , each ) => [ Math.min( kept[ 0 ] , each ) , Math.max( kept[ 1 ] , each ) ] , [ 1440 , 0 ] );
    return { from: Math.max( 0 , Math.floor( ends[ 0 ] / 60 ) - 1 ) , to: Math.min( 24 , Math.ceil( ends[ 1 ] / 60 ) + 1 ) };
  },

  // The stretches of a day that are clear to leave in, as the minutes of their
  // first and last time. Each keeps clearSpare from any glare, so that leaving
  // a little early or late is clear too, and one under a quarter of an hour is
  // too short to aim for. before and after say that it goes on to that end of
  // the day.
  clearRuns( rows ) {
    const runs = [];
    rows.forEach( ( row , index ) => {
      if ( !this.isClear( row ) ) return;
      const last = runs[ runs.length - 1 ];
      if ( last && last.last === index - 1 ) last.last = index;
      else runs.push( { first: index , last: index } );
    } );
    return runs.map( ( { first , last } ) => {
      const before = first === 0;
      const after = last === rows.length - 1;
      return { before , after , from: rows[ first ].minutes + ( before ? 0 : this.clearSpare ) , to: rows[ last ].minutes - ( after ? 0 : this.clearSpare ) };
    } ).filter( ( run ) => run.to - run.from >= 10 );
  },

  runText( { before , after , from , to } ) {
    return I18n.get( before ? "glare.clear_before" : after ? "glare.clear_after" : "glare.window" )
      .replace( "{from}" , ClockRules.minutesText( from ) ).replace( "{to}" , ClockRules.minutesText( to ) );
  },

  // The clear times of a day in words.
  clearTimes( rows ) {
    const runs = this.clearRuns( rows );
    if ( !runs.length ) return I18n.get( "glare.clear_never" );
    if ( runs[ 0 ].before && runs[ 0 ].after ) return I18n.get( "glare.clear_always" );
    return I18n.get( "glare.clear_times" ).replace( "{times}" , runs.map( ( run ) => this.runText( run ) ).join( ", " ) );
  },

  // Strips of color over hoursShown, one for each row of levels of a whole
  // day. read gets the minutes and the row pointed at, pick those clicked, and
  // leave is for when the pointer goes. The time slider does the same by keyboard.
  strips( rows , { read , leave , pick } ) {
    const { from , to } = this.hoursShown;
    const steps = rows[ 0 ].length;
    const [ first , last ] = [ from , to ].map( ( hour ) => Math.round( hour / 24 * steps ) );
    const { svg } = SunMath;
    const paths = [ "1" , "2" , "3" ].map( ( level ) => svg( "path" , { class: "glare-strip-" + level , d: rows.map( ( levels , y ) => Array.from( levels.slice( first , last ) ).map( ( each , x ) => ( each === level ? "M" + x + " " + y + "h1v1h-1z" : "" ) ).join( "" ) ).join( "" ) } ) );
    const now = Dom.el( "div" , { class: "glare-strip-now" } );
    this.stripTimes.push( now );
    const holder = Dom.el( "div" , { class: "glare-strip" , attrs: { "aria-hidden": "true" } , children: [
      svg( "svg" , { viewBox: "0 0 " + ( last - first ) + " " + rows.length , preserveAspectRatio: "none" , "shape-rendering": "crispEdges" } , paths ),
      ...rows.slice( 1 ).map( ( _ , index ) => {
        const gap = Dom.el( "div" , { class: "glare-strip-gap" } );
        gap.style.top = ( ( index + 1 ) / rows.length * 100 ) + "%";
        return gap;
      } ),
      now,
    ] } );
    const at = ( event ) => {
      const { left , top , width , height } = holder.getBoundingClientRect();
      const cell = ( share , count ) => Math.max( 0 , Math.min( count - 1 , Math.floor( share * count ) ) );
      return [ ( first + cell( ( event.clientX - left ) / width , last - first ) ) * 1440 / steps , cell( ( event.clientY - top ) / height , rows.length ) ];
    };
    holder.addEventListener( "pointermove" , ( event ) => read( ...at( event ) ) );
    holder.addEventListener( "pointerleave" , leave );
    holder.addEventListener( "click" , ( event ) => pick( ...at( event ) ) );
    return holder;
  },

  // The hours under strips.
  stripHours() {
    const { from , to } = this.hoursShown;
    const marks = [];
    for ( let hour = Math.ceil( from / 3 ) * 3; hour <= to; hour += 3 ) {
      const mark = Dom.el( "span" , { text: new Date( hour * 3600000 ).toLocaleTimeString( [] , { timeZone: "UTC" , hour: "numeric" } ) } );
      mark.style.left = ( ( hour - from ) / ( to - from ) * 100 ) + "%";
      marks.push( mark );
    }
    return Dom.el( "div" , { class: "glare-strips small text-body-secondary" , attrs: { "aria-hidden": "true" } , children: [ Dom.el( "div" , { class: "glare-strip-hours" , children: marks } ) ] } );
  },

  // The year as a strip for every month: its week nearest the middle.
  paintMonths( route ) {
    const days = route.year.map( ( each ) => each.date );
    const year = this.answer.leaves.slice( 0 , 4 );
    const months = Array.from( { length: 12 } , ( _ , month ) => {
      const middle = Date.UTC( Number( year ) , month , 15 );
      return days.reduce( ( kept , day , index ) => ( Math.abs( Date.parse( day ) - middle ) < Math.abs( Date.parse( days[ kept ] ) - middle ) ? index : kept ) , 0 );
    } );
    Dom.text( Dom.get( "glare-months-heading" ) , I18n.get( "glare.months_heading" ).replace( "{year}" , year ).replace( "{place}" , () => this.views[ this.way ].to ) );
    const note = Dom.get( "glare-months-note" );
    const hint = I18n.get( "glare.months_hint" );
    Dom.text( note , hint );
    const mine = Number( this.answer.leaves.slice( 5 , 7 ) ) - 1;
    const rows = months.map( ( index ) => route.year_levels[ index ] );
    Dom.swap( Dom.get( "glare-months" ) , Dom.el( "div" , { class: "glare-strips glare-strips-year" , children: [
      Dom.el( "div" , { class: "glare-strip-months small" , children: months.map( ( _ , month ) => Dom.el( "span" , { class: month === mine ? "fw-bold" : "text-body-secondary" , text: new Date( Date.UTC( 2026 , month , 1 ) ).toLocaleDateString( [] , { timeZone: "UTC" , month: "short" } ) } ) ) } ),
      this.strips( rows , {
        read: ( minutes , month ) => Dom.text( note , I18n.get( "glare.year_at" ).replace( "{day}" , ClockRules.dayText( days[ months[ month ] ] ) ).replace( "{time}" , ClockRules.minutesText( minutes ) )
          .replace( "{level}" , I18n.get( "glare.year_level_" + rows[ month ][ Math.floor( minutes / 1440 * rows[ month ].length ) ] ) ) ),
        leave: () => Dom.text( note , hint ),
        pick: ( minutes , month ) => this.pickDay( days[ months[ month ] ] , minutes ),
      } ),
    ] } ) , this.stripHours() );
  },

  // Rows drawn again, with the focus on the same one.
  swapRows( name , rows ) {
    const holder = Dom.get( name );
    const focused = holder.contains( document.activeElement ) ? document.activeElement.getAttribute( "data-key" ) : null;
    Dom.swap( holder , ...rows );
    const again = focused && rows.find( ( each ) => each.getAttribute( "data-key" ) === focused );
    if ( again ) again.focus( { preventScroll: true } );
  },

  // The windows and peaks of the morning sun and of the evening sun, or that
  // there are none. halves is as halves() answers.
  worstCell( { spells , glimpses } ) {
    const line = ( text ) => Dom.el( "span" , { class: "d-block" , text } );
    const cell = ( level , lines ) => Dom.el( "span" , { class: "glare-worst-cell" , children: [
      Dom.el( "i" , { class: "sun-key flex-shrink-0 mt-1 glare-key-" + level , attrs: { "aria-hidden": "true" } } ),
      Dom.el( "span" , { children: lines } ),
    ] } );
    const without = ( glimpse ) => line( I18n.get( glimpse ? "glare.summary_glimpse" : "glare.amount_none" ) );
    if ( !spells.length ) {
      const glimpse = glimpses.morning || glimpses.evening;
      return cell( glimpse ? "some" : "none" , [ without( glimpse ) ] );
    }
    return Dom.el( "span" , { class: "glare-worst-halves" , children: [ "morning" , "evening" ].map( ( half ) => {
      const mine = spells.filter( ( each ) => each.half === half );
      const level = mine.some( ( each ) => each.level === "strong" ) ? "strong" : mine.length || glimpses[ half ] ? "some" : "none";
      return cell( level , [
        Dom.el( "span" , { class: "d-block small text-body-secondary" , text: I18n.get( "glare.half_" + half ) } ),
        ...( mine.length ? mine.flatMap( ( each ) => this.spellLines( each ) ) : [ without( glimpses[ half ] ) ] ),
      ] );
    } ) } );
  },

  cost( row ) {
    return row.strong_seconds * 2 + row.some_seconds;
  },

  paintSummary( route ) {
    const strong = this.minutes( route.strong_seconds );
    const some = this.minutes( route.some_seconds );
    Dom.text( Dom.get( "glare-drive-heading" ) , I18n.get( "glare.drive_heading" ).replace( "{time}" , ClockRules.minutesText( route.leaves ) ) );
    Dom.text( Dom.get( "glare-headline" ) , this.told( route ) );
    Dom.text( Dom.get( "glare-when" ) , I18n.get( "glare.when" )
      .replace( "{arrives}" , ClockRules.minutesText( route.arrives ) )
      .replace( "{zone}" , this.answer.timezone.replace( /_/g , " " ) ) );
    // Clouds only matter where the sun would.
    const percent = this.answer.clouds[ Math.floor( route.leaves / 60 ) ];
    const clouds = Dom.get( "glare-clouds" );
    Dom.show( clouds , ( strong || some ) && percent !== undefined );
    if ( percent !== undefined ) Dom.text( clouds , I18n.get( "glare.clouds_" + ( percent >= 80 ? "most" : percent >= 40 ? "some" : "clear" ) ).replace( "{percent}" , percent ) );
    this.paintBetter( route );
  },

  // Beside a time with glare, the nearest clear stretches before and after it,
  // or else the time with the least, as buttons that leave then: at the end of
  // the stretch nearest to now.
  paintBetter( now ) {
    const holder = Dom.get( "glare-better" );
    Dom.show( holder , !this.isClear( now ) );
    if ( this.isClear( now ) ) return;
    const runs = this.clearRuns( this.dayRows );
    const before = runs.filter( ( run ) => run.to < now.leaves ).pop();
    const after = runs.find( ( run ) => run.from > now.leaves );
    const least = this.dayRows.reduce( ( kept , row ) => ( this.cost( row ) < this.cost( kept ) ? row : kept ) );
    const clear = [
      ...( before ? [ { text: this.runText( before ) , minutes: before.to } ] : [] ),
      ...( after ? [ { text: this.runText( after ) , minutes: after.from } ] : [] ),
    ];
    const better = clear.length ? clear
      : this.cost( least ) < this.cost( now ) ? [ { text: ClockRules.minutesText( least.minutes ) + ": " + this.amounts( least ) , minutes: least.minutes } ] : [];
    Dom.swap( holder , Dom.el( "span" , { text: I18n.get( clear.length ? "glare.better_clear" : better.length ? "glare.better_least" : "glare.better_none" ) } ) , ...better.map( ( { text , minutes } ) => {
      const button = Dom.el( "button" , { class: "btn btn-sm btn-outline-primary" , text , attrs: { type: "button" } } );
      Dom.onPress( button , () => { this.setTime( minutes ); return this.check(); } );
      return button;
    } ) );
  },

  distance( meters ) {
    const miles = /-(US|GB|LR|MM)$/i.test( navigator.language );
    const amount = meters / ( miles ? 1609.344 : 1000 );
    return amount.toLocaleString( [] , { maximumFractionDigits: amount < 10 ? 1 : 0 } ) + " " + I18n.get( miles ? "glare.miles" : "glare.kilometers" );
  },

  paintRoutes() {
    const { routes } = this.answer;
    Dom.show( Dom.get( "glare-routes-card" ) , routes.length > 1 );
    Dom.text( Dom.get( "glare-routes-heading" ) , I18n.get( "glare.routes_heading" ).replace( "{time}" , this.time( this.answer.leaves ) ) );
    const least = Math.min( ...routes.map( ( route ) => route.strong_seconds * 2 + route.some_seconds ) );
    const differ = routes.some( ( route ) => route.strong_seconds * 2 + route.some_seconds !== least );
    Dom.swap( Dom.get( "glare-routes" ) , ...routes.map( ( route , index ) => {
      const best = differ && route.strong_seconds * 2 + route.some_seconds === least;
      return Dom.el( "div" , { class: "col" , children: [ Dom.el( "button" , {
        class: "btn w-100 h-100 text-start glare-route " + ( index === this.chosen ? "btn-primary" : "btn-outline-secondary" ),
        attrs: { type: "button" , "aria-pressed": String( index === this.chosen ) , "data-route": index },
        children: [
          Dom.el( "span" , { class: "d-block fw-semibold" , text: I18n.get( "glare.route_name" ).replace( "{number}" , index + 1 ) + ( best ? " · " + I18n.get( "glare.least" ) : "" ) } ),
          Dom.el( "span" , { class: "d-block" , text: SunMath.lengthText( route.seconds * 1000 ) + ", " + this.distance( route.meters ) } ),
          Dom.el( "span" , { class: "d-block small" , text: this.amounts( route ) } ),
        ],
        on: { click: () => {
          this.chosen = index;
          this.picked = -1;
          this.fitted = false;
          this.allSeasons = false;
          this.paint();
          Dom.get( "glare-routes" ).querySelector( "[data-route='" + index + "']" ).focus( { preventScroll: true } );
        } },
      } ) ] } );
    } ) );
  },

  // A card for every leg of the drive: the time of leaving, filled in by
  // markLegs, which the slider calls too, under it the whole day, and the year.
  // Its day and year are by the time of getting to the leg: after is how many
  // minutes after leaving that is, in the steps of the day's levels.
  paintLegs( route ) {
    const days = route.legs.map( ( leg ) => route.day_levels.map( ( levels ) => this.countLevels( leg , this.legLevels( leg , levels ) ) ) );
    // One scale for all legs, so that their charts compare.
    const most = Math.max( 60 , ...days.flat().map( ( each ) => each.strong_seconds + each.some_seconds ) );
    const pick = ( minutes ) => { this.setTime( minutes ); return this.check(); };
    this.legCards = route.legs.map( ( leg , index ) => {
      const begins = leg.first_piece * route.seconds / ( route.day_levels[ 0 ].length || 1 ) / 60;
      const after = Math.round( begins / 5 ) * 5;
      const way = SunMath.compass( leg.heading , "glare.way_" );
      const part = ( look ) => Dom.el( "div" , { class: look } );
      const card = { leg , after , halves: this.halves( this.answer , route , leg , after ) , yearAfter: Math.round( begins / 10 ) * 10 , day: this.later( days[ index ] , after / 5 ) , dial: part( "glare-dial" ) , note: part( "small mt-1" ) , times: part( "small text-body-secondary" ) , amount: part( "fw-semibold" ) , sun: part( "small" ) , now: part( "glare-day-now" ) };
      const name = I18n.get( "glare.leg_name" ).replace( "{number}" , index + 1 ).replace( "{direction}" , way );
      card.name = name;
      const [ first , second ] = leg.roads;
      card.roads = second ? I18n.get( "glare.leg_roads" ).replace( "{first}" , () => first ).replace( "{second}" , () => second ) : first || "";
      card.box = Dom.el( "div" , { class: "list-group-item glare-leg" , children: [
        Dom.el( "div" , { class: "d-flex gap-3" , children: [
          card.dial,
          Dom.el( "div" , { class: "glare-leg-text" , children: [
            card.amount,
            card.times,
            card.sun,
            this.mapButton(),
          ] } ),
        ] } ),
        Dom.el( "div" , { class: "row row-cols-1 row-cols-xxl-2 g-4 mt-0" , children: [
          Dom.el( "div" , { class: "col" , children: [
            Dom.el( "div" , { class: "small fw-semibold mb-1" , text: I18n.get( "glare.leg_day" ) } ),
            this.legDay( card , most , pick ),
            Dom.el( "div" , { class: "glare-hours small text-body-secondary" , attrs: { "aria-hidden": "true" } , children: this.hours() } ),
            card.note,
          ] } ),
          Dom.el( "div" , { class: "col" , children: this.legYear( card , route ) } ),
        ] } ),
      ] } );
      return card;
    } );
    this.markLegs( route );
  },

  // A leg's glare for every 5 minutes of getting to it. Pointing at it reads
  // that time and a click leaves in time for it; the time slider does the same by keyboard.
  legDay( card , most , pick ) {
    const bars = ( amount ) => card.day.map( ( each , index ) => {
      const height = 100 * amount( each ) / most;
      return height > 0 ? "M" + index + " 100v-" + height.toFixed( 1 ) + "h1v" + height.toFixed( 1 ) + "z" : "";
    } ).join( "" );
    const { svg } = SunMath;
    const chart = svg( "svg" , { viewBox: "0 0 " + card.day.length + " 100" , preserveAspectRatio: "none" , "aria-hidden": "true" } , [
      svg( "path" , { class: "glare-day-some" , d: bars( ( each ) => each.strong_seconds + each.some_seconds ) } ),
      svg( "path" , { class: "glare-day-strong" , d: bars( ( each ) => each.strong_seconds ) } ),
    ] );
    const holder = Dom.el( "div" , { class: "glare-day" , children: [ chart , card.now ] } );
    const at = ( event ) => {
      const { left , width } = holder.getBoundingClientRect();
      return 5 * Math.max( 0 , Math.min( card.day.length - 1 , Math.floor( ( event.clientX - left ) / width * card.day.length ) ) );
    };
    holder.addEventListener( "pointermove" , ( event ) => this.readLeg( card , at( event ) ) );
    holder.addEventListener( "pointerleave" , () => this.readLeg( card , this.around( this.shown.leaves , card.after ) ) );
    holder.addEventListener( "click" , ( event ) => pick( this.around( at( event ) , -card.after ) ) );
    return holder;
  },

  // Leaves on another day and time, picked from a year.
  pickDay( day , minutes ) {
    Dom.get( "glare-date" ).value = day;
    this.setTime( minutes );
    return this.check();
  },

  // A leg's glare over the whole year, and the seasons to avoid.
  legYear( card , route ) {
    const { leg } = card;
    const days = route.year.map( ( each ) => each.date );
    const glimpse = this.anyLevel( leg.year_levels );
    const map = this.yearMap( leg.year_levels , days , "leg_year" , card.yearAfter );
    card.time = map.time;
    return [
      Dom.el( "div" , { class: "small fw-semibold mb-1" , text: I18n.get( "glare.leg_year" ).replace( "{year}" , days[ 0 ].slice( 0 , 4 ) ) } ),
      ...( glimpse ? map.parts : [] ),
      leg.year.length
        ? Dom.el( "div" , { class: "list-group mt-2" , children: leg.year.map( ( season ) => this.season( season , days , card.yearAfter ) ) } )
        : Dom.el( "div" , { class: "small mt-2" , text: I18n.get( glimpse ? "glare.year_glimpse" : "glare.year_never" ) } ),
    ];
  },

  anyLevel( rows ) {
    return rows.some( ( levels ) => /[^0]/.test( levels ) );
  },

  // A year of levels as a map with a column for every week and the day from
  // top to bottom. The seasons listed beside it are buttons, which do by
  // keyboard what a click on the map does. words is the start of the names of
  // its texts in language.yaml, and after is as in halves. Answers its parts,
  // and the line across it to be moved to the time shown.
  yearMap( leaving , days , words , after = 0 ) {
    const rows = leaving.map( ( levels ) => this.later( levels , after / 1440 * levels.length ) );
    const steps = rows[ 0 ].length;
    const each = 1440 / steps;
    const canvas = Dom.el( "canvas" , { attrs: { width: days.length , height: steps } } );
    const pen = canvas.getContext( "2d" );
    const style = window.getComputedStyle( document.documentElement );
    const fill = ( name , alpha , x , y ) => {
      pen.globalAlpha = alpha;
      pen.fillStyle = style.getPropertyValue( "--glare-" + name ).trim();
      pen.fillRect( x , y , 1 , 1 );
    };
    rows.forEach( ( levels , x ) => Array.from( levels ).forEach( ( level , y ) => {
      if ( level === "0" ) return;
      fill( "some" , 1 , x , y );
      if ( level !== "1" ) fill( "strong" , level === "2" ? 0.5 : 1 , x , y );
    } ) );
    const week = Dom.el( "div" , { class: "glare-year-week" } );
    week.style.left = ( ( days.indexOf( this.answer.leaves.slice( 0 , 10 ) ) + 0.5 ) / days.length * 100 ) + "%";
    const time = Dom.el( "div" , { class: "glare-year-time" } );
    const map = Dom.el( "div" , { class: "glare-year" , attrs: { "aria-hidden": "true" } , children: [ canvas , week , time ] } );
    const note = Dom.el( "div" , { class: "small mt-1" } );
    const hint = I18n.get( "glare." + words + "_hint" );
    Dom.text( note , hint );
    const at = ( event ) => {
      const { left , top , width , height } = map.getBoundingClientRect();
      const cell = ( share , count ) => Math.max( 0 , Math.min( count - 1 , Math.floor( share * count ) ) );
      return { x: cell( ( event.clientX - left ) / width , days.length ) , y: cell( ( event.clientY - top ) / height , steps ) };
    };
    map.addEventListener( "pointermove" , ( event ) => {
      const { x , y } = at( event );
      Dom.text( note , I18n.get( "glare." + words + "_at" ).replace( "{day}" , ClockRules.dayText( days[ x ] ) )
        .replace( "{time}" , ClockRules.minutesText( y * each ) ).replace( "{level}" , I18n.get( "glare." + words + "_level_" + rows[ x ][ y ] ) ) );
    } );
    map.addEventListener( "pointerleave" , () => Dom.text( note , hint ) );
    map.addEventListener( "click" , ( event ) => { const { x , y } = at( event ); return this.pickDay( days[ x ] , this.around( y * each , -after ) ); } );

    const mark = ( text , side , share ) => {
      const label = Dom.el( "span" , { text } );
      label.style[ side ] = share + "%";
      return label;
    };
    const hours = [ 6 , 12 , 18 ].map( ( hour ) => mark( ClockRules.minutesText( hour * 60 ) , "top" , hour / 24 * 100 ) );
    const months = [ 0 , 3 , 6 , 9 ].map( ( month ) => mark( new Date( Date.UTC( 2026 , month , 1 ) ).toLocaleDateString( [] , { timeZone: "UTC" , month: "short" } ) , "left" , month / 12 * 100 ) );
    const frame = Dom.el( "div" , { class: "glare-year-frame small text-body-secondary" , children: [
      Dom.el( "div" , { class: "glare-year-hours" , attrs: { "aria-hidden": "true" } , children: hours } ),
      map,
      Dom.el( "div" , { class: "glare-year-months" , attrs: { "aria-hidden": "true" } , children: months } ),
    ] } );
    return { parts: [ frame , note ] , time };
  },

  // The days and times of a season, for a leg by the time of getting to it.
  seasonText( each , days , after ) {
    const day = ( date ) => ClockRules.dayText( date , { weekday: undefined } );
    const time = ( clock ) => ClockRules.minutesText( this.around( this.minutesOf( clock ) , after ) );
    const always = each.first_day === days[ 0 ] && each.last_day === days[ days.length - 1 ];
    const key = always ? "season_always" : each.first_day === each.last_day ? "season_one" : "season";
    return I18n.get( "glare." + key ).replace( "{from}" , day( each.first_day ) ).replace( "{to}" , day( each.last_day ) )
      .replace( "{leave_from}" , time( each.leave_from ) ).replace( "{leave_to}" , time( each.leave_to ) );
  },

  // A clock time so many minutes later, or earlier.
  around( minutes , after ) {
    return ( ( minutes + after ) % 1440 + 1440 ) % 1440;
  },

  // Rows of a whole day, moved to start that many rows later.
  later( rows , count ) {
    const at = rows.length - count % rows.length;
    return rows.slice( at ).concat( rows.slice( 0 , at ) );
  },

  // The time of leaving, in minutes of the clock, that has the sun at its
  // highest halfway along a leg, or along the whole route.
  noonLeaving( answer , route , leg ) {
    const day = answer.leaves.slice( 0 , 10 );
    const policy = ClockRules.zonePolicy( answer.timezone , day );
    const [ lat , lon ] = route.line[ leg.first_piece + Math.floor( leg.pieces / 2 ) ].points[ 0 ];
    const { noon } = SunMath.day( { lat , lon } , ClockRules.dayStart( policy , day ) );
    const clock = ( noon - ClockRules.wall( day , 0 ) ) / ClockRules.minute + policy.offsetAt( noon );
    const begins = leg.first_piece * route.seconds / route.line.length;
    return this.around( clock - ( begins + leg.seconds / 2 ) / 60 , 0 );
  },

  // The day's glare on a leg, or on the whole route, in minutes of the clock:
  // one window for the morning sun and one for the evening sun, cut where the
  // sun is highest, from the first glare to the last, breaks included. after is
  // how many minutes after leaving the leg begins, which makes them the times
  // of getting to it. leave stays the time of leaving for the peak. glimpses
  // tells which half of the day has any glare at all.
  halves( answer , route , part = null , after = 0 ) {
    const leg = part || { first_piece: 0 , pieces: route.line.length , seconds: route.seconds };
    const rows = route.day_levels.map( ( levels ) => this.countLevels( leg , this.legLevels( leg , levels ) ) );
    const noon = Math.ceil( this.noonLeaving( answer , route , leg ) / 5 ) * 5;
    // As the server counts a time of leaving (windows in app/core/glare.py).
    const least = Math.min( 30 , leg.seconds / 2 ) - 0.5;
    const glimpses = {};
    const spells = [];
    [ [ "morning" , noon + 720 ] , [ "evening" , noon ] ].forEach( ( [ half , starts ] ) => {
      // The half day in the order it passes, over midnight too.
      const steps = Array.from( { length: rows.length / 2 } , ( _ , index ) => {
        const minutes = this.around( starts + index * 5 , 0 );
        const row = rows[ minutes / 5 ];
        return { minutes , cost: this.cost( row ) , strong: row.strong_seconds > 0 , counts: row.strong_seconds + row.some_seconds >= least };
      } );
      glimpses[ half ] = steps.some( ( each ) => each.cost > 0 );
      const glare = steps.filter( ( each ) => each.counts );
      if ( !glare.length ) return;
      const { middle , around , cost } = this.peakOf( steps );
      spells.push( {
        half,
        from: this.around( glare[ 0 ].minutes , after ),
        to: this.around( glare[ glare.length - 1 ].minutes , after ),
        leave: middle,
        peak: this.around( middle , after ),
        around,
        level: glare.some( ( each ) => each.strong ) ? "strong" : "some",
        cost,
      } );
    } );
    return { spells , glimpses };
  },

  // The peak of a half day: the times in a row around its worst with at least
  // peakShare of that glare, as the middle one and the minutes either side.
  // Glare often stays the same for an hour, so one time alone would be chance.
  // Of several such spells that reach the worst, the longest.
  peakOf( steps ) {
    const cost = Math.max( ...steps.filter( ( each ) => each.counts ).map( ( each ) => each.cost ) );
    const runs = [];
    steps.forEach( ( each , index ) => {
      if ( !each.counts || each.cost < cost * this.peakShare ) return;
      let run = runs[ runs.length - 1 ];
      if ( !run || run.last !== index - 1 ) {
        run = { first: index , last: index , worst: false };
        runs.push( run );
      }
      run.last = index;
      if ( each.cost > cost - 0.01 ) run.worst = true;
    } );
    const { first , last } = runs.filter( ( run ) => run.worst ).reduce( ( kept , run ) => ( run.last - run.first > kept.last - kept.first ? run : kept ) );
    const reach = Math.floor( ( last - first ) / 2 );
    return { middle: steps[ first + reach ].minutes , around: Math.max( 1 , reach ) * 5 , cost };
  },

  // The two lines every window is told in.
  spellLines( { from , to , peak , around } ) {
    return [
      Dom.el( "span" , { class: "d-block fw-semibold" , text: I18n.get( from === to ? "glare.window_one" : "glare.window" )
        .replace( "{from}" , ClockRules.minutesText( from ) ).replace( "{to}" , ClockRules.minutesText( to ) ) } ),
      Dom.el( "span" , { class: "d-block small" , text: I18n.get( "glare.window_peak" ).replace( "{peak}" , ClockRules.minutesText( peak ) ).replace( "{minutes}" , around ) } ),
    ];
  },

  // A part of the year with glare, as a button that picks its worst
  // day and time. after is as in halves.
  season( each , days , after = 0 ) {
    const worst = each.worst_at.slice( 0 , 10 );
    const leave = this.minutesOf( each.worst_at.slice( 11 , 16 ) );
    const line = ( look , text ) => Dom.el( "span" , { class: "d-block " + look , text } );
    return Dom.el( "button" , {
      class: "list-group-item list-group-item-action d-flex align-items-start gap-2",
      attrs: { type: "button" },
      children: [
        Dom.el( "i" , { class: "sun-key flex-shrink-0 mt-1 glare-key-" + each.level , attrs: { "aria-hidden": "true" } } ),
        Dom.el( "span" , { children: [
          line( "fw-semibold" , this.seasonText( each , days , after ) ),
          line( "small" , I18n.get( "glare.season_peak" ).replace( "{day}" , ClockRules.dayText( worst , { weekday: undefined } ) ).replace( "{time}" , ClockRules.minutesText( this.around( leave , after ) ) ) ),
        ] } ),
      ],
      on: { click: () => this.pickDay( worst , leave ) },
    } );
  },

  // What a leg has when you get to it at that time.
  readLeg( card , minutes ) {
    Dom.text( card.note , I18n.get( "glare.leg_at" ).replace( "{time}" , ClockRules.minutesText( minutes ) ).replace( "{amount}" , this.amounts( card.day[ Math.floor( minutes / 5 ) ] ) ) );
  },

  legLevels( leg , levels ) {
    return levels.slice( leg.first_piece , leg.first_piece + leg.pieces );
  },

  // The legs at the time on the screen: the sun as it is halfway along each.
  markLegs( route ) {
    const digits = { none: "0" , some: "1" , strong: "2" };
    const levels = this.shown.line.map( ( piece ) => digits[ piece.level ] ).join( "" );
    const each = route.seconds / ( levels.length || 1 );
    const counts = this.legCards.map( ( { leg } ) => this.countLevels( leg , this.legLevels( leg , levels ) ) );
    const costs = counts.map( ( mine ) => mine.strong_seconds * 2 + mine.some_seconds );
    const most = Math.max( ...costs );
    this.legCards.forEach( ( card , index ) => {
      const { leg , box , dial , times , amount , now } = card;
      const mine = counts[ index ];
      const begins = leg.first_piece * each;
      const clock = ( after ) => ClockRules.minutesText( Math.floor( this.shown.leaves + after / 60 ) % 1440 );
      const [ lat , lon ] = this.shown.line[ leg.first_piece + Math.floor( leg.pieces / 2 ) ].points[ 0 ];
      const sun = SunMath.position( { lat , lon } , this.shown.at + ( begins + leg.seconds / 2 ) * 1000 );
      const up = sun.height > SunMath.horizon;
      box.setAttribute( "data-level" , mine.strong_seconds ? "strong" : mine.some_seconds ? "some" : "none" );
      Dom.text( times , clock( begins ) + " – " + clock( begins + leg.seconds ) + ", " + this.distance( leg.meters ) );
      Dom.text( amount , this.amounts( mine ) + ( most > 0 && costs.length > 1 && index === costs.indexOf( most ) ? " · " + I18n.get( "glare.leg_most" ) : "" ) );
      Dom.text( card.sun , up
        ? I18n.get( "glare.leg_sun" ).replace( "{sun}" , SunMath.compass( sun.direction , "glare.way_" ) ).replace( "{height}" , Math.max( 0 , Math.round( sun.height ) ) )
        : I18n.get( "glare.leg_down" ) );
      const here = this.around( this.shown.leaves , card.after );
      now.style.left = ( here / 14.4 ) + "%";
      card.time.style.top = ( this.around( this.shown.leaves , card.yearAfter ) / 14.4 ) + "%";
      this.readLeg( card , here );
      Dom.swap( dial , this.dial( leg.heading , sun , up ) );
    } );
  },

  // Seen from above, north up: the arrow is the way driven, with the angles
  // that count as glare shaded, and the sun is on the rim when it is low.
  dial( heading , sun , up ) {
    const { svg } = SunMath;
    const spot = ( direction , reach ) => [ reach * Math.sin( direction * Math.PI / 180 ) , -reach * Math.cos( direction * Math.PI / 180 ) ];
    const at = ( direction , reach ) => spot( direction , reach ).map( ( value ) => value.toFixed( 1 ) ).join( " " );
    const wedge = ( name , degrees ) => svg( "path" , { class: "glare-dial-" + name , d: "M0 0L" + at( heading - degrees , 90 ) + "A90 90 0 0 1 " + at( heading + degrees , 90 ) + "Z" } );
    const parts = [ svg( "circle" , { class: "sun-dial" , r: 90 } ) , wedge( "some" , 30 ) , wedge( "strong" , 15 ) ];
    [ "n" , "e" , "s" , "w" ].forEach( ( name , index ) => {
      const [ x , y ] = spot( index * 90 , 104 );
      parts.push( svg( "text" , { class: "sun-dial-text" , x , y } , [ I18n.get( "sun.compass_" + name ) ] ) );
    } );
    parts.push( svg( "path" , { class: "glare-dial-way" , d: "M" + at( heading + 180 , 45 ) + "L" + at( heading , 55 ) + "M" + at( heading - 25 , 32 ) + "L" + at( heading , 55 ) + "L" + at( heading + 25 , 32 ) } ) );
    if ( up ) {
      const [ x , y ] = spot( sun.direction , 90 - Math.max( 0 , sun.height ) );
      parts.push( svg( "circle" , { class: "sun-disc" , cx: x , cy: y , r: 12 } ) );
    }
    return svg( "svg" , { viewBox: "-116 -116 232 232" , role: "img" , "aria-label": I18n.get( up ? "glare.leg_dial" : "glare.leg_dial_down" )
      .replace( "{direction}" , SunMath.compass( heading , "glare.way_" ) ).replace( "{sun}" , SunMath.compass( sun.direction , "glare.way_" ) ) } , parts );
  },

  // A list of buttons drawn again, with the focus on the one in the same place.
  swapList( holder , nodes ) {
    const at = Array.from( holder.children ).indexOf( document.activeElement );
    Dom.swap( holder , ...nodes );
    if ( at >= 0 && nodes.length ) nodes[ Math.min( at , nodes.length - 1 ) ].focus( { preventScroll: true } );
  },

  // The worst times of the day: a bar for every quarter of an hour.
  paintTimes( route ) {
    const pick = ( minutes ) => { this.setTime( minutes ); return this.check(); };
    Dom.text( Dom.get( "glare-day-heading" ) , I18n.get( "glare.day_heading" ).replace( "{day}" , this.dayName() ) );
    this.bars( "glare-times" , this.dayRows.filter( ( row ) => row.minutes % 15 === 0 ).map( ( row ) => ( { ...row , name: ClockRules.minutesText( row.minutes ) , now: row.minutes === Math.floor( this.shown.leaves / 15 ) * 15 } ) ) , ( row ) => pick( row.minutes ) );
    const glimpse = this.anyLevel( route.day_levels );
    Dom.show( Dom.get( "glare-times-chart" ) , glimpse );
    Dom.show( Dom.get( "glare-times-none" ) , !route.day.length );
    Dom.text( Dom.get( "glare-times-none" ) , I18n.get( glimpse ? "glare.day_glimpse" : "glare.day_never" ) );
  },

  // The time on the slider in the day and in the year.
  markTime() {
    const bars = Array.from( Dom.get( "glare-times" ).children );
    const at = Math.floor( this.shown.leaves / 15 );
    bars.forEach( ( bar , index ) => {
      bar.setAttribute( "aria-pressed" , String( index === at ) );
      bar.tabIndex = index === at ? 0 : -1;
    } );
    if ( bars[ at ] ) Dom.text( Dom.get( "glare-times-note" ) , bars[ at ].getAttribute( "aria-label" ) );
    if ( this.yearTime ) this.yearTime.style.top = ( this.shown.leaves / 14.4 ) + "%";
    const { from , to } = this.hoursShown;
    const share = ( this.shown.leaves / 60 - from ) / ( to - from );
    this.stripTimes.forEach( ( line ) => {
      Dom.show( line , share >= 0 && share <= 1 );
      line.style.left = ( share * 100 ) + "%";
    } );
  },

  // The worst times of the year, whatever time the drive is left: the seasons
  // to avoid, the worst first, and the map of every week and time.
  paintYear( route ) {
    const days = route.year.map( ( each ) => each.date );
    const glimpse = this.anyLevel( route.year_levels );
    Dom.text( Dom.get( "glare-year-heading" ) , I18n.get( "glare.year_heading" ).replace( "{year}" , days[ 0 ].slice( 0 , 4 ) ) );
    const seasons = this.allSeasons ? route.seasons : route.seasons.slice( 0 , this.seasonsFirst );
    this.swapList( Dom.get( "glare-seasons" ) , ( seasons.length
      ? seasons.map( ( each ) => this.season( each , days ) )
      : [ Dom.el( "p" , { class: "card-text" , text: I18n.get( glimpse ? "glare.year_glimpse" : "glare.year_never" ) } ) ] ) );
    const more = Dom.get( "glare-seasons-more" );
    Dom.text( more , I18n.get( "glare.seasons_more" ).replace( "{count}" , route.seasons.length ) );
    Dom.show( more , seasons.length < route.seasons.length );
    const map = this.yearMap( route.year_levels , days , "year" );
    this.yearTime = map.time;
    Dom.swap( Dom.get( "glare-year-map" ) , ...( glimpse ? map.parts : [] ) );
    this.markTime();
  },

  // Bars of strong and some glare, one a row, each a button that picks its
  // row. One stop for the Tab key; the arrows move along them.
  bars( name , rows , pick ) {
    const holder = Dom.get( name );
    const note = Dom.get( name + "-note" );
    const most = Math.max( 60 , ...rows.map( ( row ) => row.strong_seconds + row.some_seconds ) );
    const words = ( row ) => row.name + ": " + this.amounts( row );
    const now = rows.find( ( row ) => row.now ) || rows[ 0 ];
    const read = ( row ) => Dom.text( note , words( row ) );
    const focused = holder.contains( document.activeElement );
    const buttons = rows.map( ( row , index ) => {
      const part = ( kind ) => {
        const bar = Dom.el( "span" , { class: "glare-bar-" + kind } );
        bar.style.height = ( 100 * row[ kind + "_seconds" ] / most ).toFixed( 1 ) + "%";
        return bar;
      };
      return Dom.el( "button" , {
        class: "glare-bar",
        attrs: { type: "button" , "aria-label": words( row ) , "aria-pressed": String( row === now ) , tabindex: row === now ? "0" : "-1" },
        children: [ part( "some" ) , part( "strong" ) ],
        on: {
          click: () => pick( row ),
          pointerenter: () => read( row ),
          focus: () => read( row ),
          keydown: ( event ) => {
            const step = { ArrowLeft: index - 1 , ArrowRight: index + 1 , Home: 0 , End: rows.length - 1 }[ event.key ];
            if ( step === undefined || !buttons[ step ] ) return;
            event.preventDefault();
            buttons[ index ].tabIndex = -1;
            buttons[ step ].tabIndex = 0;
            buttons[ step ].focus();
          },
        },
      } );
    } );
    holder.onpointerleave = () => read( now );
    Dom.swap( holder , ...buttons );
    read( now );
    if ( focused ) buttons[ rows.indexOf( now ) ].focus( { preventScroll: true } );
  },

  async paintMap() {
    if ( Nav.current() !== "glare" || !this.answer ) return;
    if ( !this.opening ) this.opening = RouteMap.create( "glare" );
    this.map = await this.opening;
    if ( !this.map || !this.answer ) return;
    this.map.onPick( ( piece ) => this.pickPiece( piece ) );
    const leg = this.answer.routes[ this.chosen ].legs[ this.picked ];
    this.map.setRoute( this.shown.line , this.fitted , this.answer.stops , leg ? { first: leg.first_piece , count: leg.pieces } : null );
    this.fitted = true;
  },

  // The road that a piece of the line on the map belongs to.
  pickPiece( piece ) {
    const leg = this.answer.routes[ this.chosen ].legs.findIndex( ( each ) => piece >= each.first_piece && piece < each.first_piece + each.pieces );
    if ( leg >= 0 && leg !== this.picked ) this.pick( this.way , leg );
  },

  async loadDrives() {
    this.drives = ( await Api.drives() ).drives;
    Dom.show( Dom.get( "glare-drives-card" ) , this.drives.length > 0 );
    Dom.swap( Dom.get( "glare-drives" ) , ...this.drives.map( ( drive ) => Dom.el( "li" , {
      class: "list-group-item d-flex flex-wrap align-items-center justify-content-between gap-2",
      children: [
        Dom.el( "div" , { class: "glare-drive-text" , children: [
          Dom.el( "a" , { class: "fw-semibold" , text: drive.name , attrs: { href: "/glare/" + drive.id } } ),
          Dom.el( "div" , { class: "small text-body-secondary" , text: I18n.get( drive.stops.length ? "glare.drive_line_stops" : "glare.drive_line" )
            .replace( "{stops}" , () => drive.stops.map( ( stop ) => stop.name.split( "," )[ 0 ] ).join( ", " ) )
            .replace( "{start}" , () => drive.start.name ).replace( "{end}" , () => drive.end.name )
            .replace( "{time}" , ClockRules.minutesText( Number( drive.leave.slice( 0 , 2 ) ) * 60 + Number( drive.leave.slice( 3 ) ) ) ) } ),
        ] } ),
        Dom.rowActions( drive.name , [
          this.driveButton( "glare.open" , "btn-outline-primary" , () => this.openDrive( drive ) ),
          this.driveButton( "glare.copy_link" , "btn-outline-secondary" , () => this.copyLink( drive ) ),
          this.driveButton( "glare.rename" , "btn-outline-secondary" , () => this.rename( drive ) , true ),
          this.driveButton( "glare.delete" , "btn-outline-danger" , () => this.remove( drive ) , true ),
        ] , 2 ),
      ],
    } ) ) );
    this.paintSaved();
  },

  copyLink( drive ) {
    return Dom.copyText( window.location.origin + "/glare/" + drive.id , I18n.get( "glare.link_copied" ) );
  },

  driveButton( key , look , work , writes ) {
    const button = Dom.el( "button" , { class: "btn btn-sm " + look , text: I18n.get( key ) , attrs: Object.assign( { type: "button" } , writes ? { "data-write": "" } : {} ) } );
    Dom.onPress( button , work );
    return button;
  },

  // A saved drive opens for today, at its usual time.
  openDrive( drive ) {
    this.openId = drive.id;
    // The time first: with the two ends it says which saved drive this is.
    this.setTime( this.minutesOf( drive.leave ) );
    this.setEngine( drive.engine );
    this.fill( drive );
    return this.check();
  },

  // Puts the places of a drive in the form.
  fill( drive ) {
    this.ends.start = null;
    this.stops.slice().forEach( ( side ) => this.dropStop( side ) );
    drive.stops.forEach( ( stop ) => this.addStop( stop ) );
    this.paintStops();
    this.setEnd( "end" , drive.end );
    this.ends.start = drive.start;
    this.drawn = drive.line ? { roads: drive.line , places: this.placesKey() } : null;
    Dom.get( "glare-follow" ).checked = true;
    this.setEnd( "start" , drive.start );
    // Another drive: its answer is shown from the top, as the first one is.
    this.fresh = true;
  },

  async save() {
    const missing = this.missing();
    if ( missing.length ) {
      // Choosing the address then carries on with the save (choose).
      this.wanted = "save";
      await Promise.all( missing.map( ( side ) => this.search( side ) ) );
      Dom.reveal( Dom.get( "glare-" + missing[ 0 ] ).parentElement );
      return;
    }
    this.wanted = "check";
    const { short } = this;
    const drive = { start: this.ends.start , end: this.ends.end , stops: this.chosenStops() , line: this.followed() , leave: Dom.get( "glare-time" ).value , engine: this.engine() };
    await Dom.form( {
      title: I18n.get( "glare.save_title" ),
      fields: [ { name: "name" , label: I18n.get( "glare.name_label" ) , value: I18n.get( "glare.default_name" ).replace( "{start}" , () => short( drive.start ) ).replace( "{end}" , () => short( drive.end ) ).slice( 0 , 80 ) , placeholder: I18n.get( "glare.name_example" ) , required: true , maxLength: 80 } ],
      save: async ( values ) => {
        const saved = await Api.saveDrive( { name: values.name , ...drive } );
        this.openId = saved.id;
        await this.loadDrives();
        Dom.toast( I18n.get( "glare.saved_toast" ) , "ok" , { text: I18n.get( "glare.copy_link" ) , run: () => this.copyLink( saved ) } );
        Undo.record( {
          label: I18n.get( "undo.drive_saved" ),
          undo: async () => { await Api.deleteDrive( saved.id ); await this.loadDrives(); },
          redo: async () => { await Api.restoreDrive( saved.id ); await this.loadDrives(); },
        } );
      },
    } );
  },

  rename( drive ) {
    const set = async ( name ) => { await Api.renameDrive( drive.id , name ); await this.loadDrives(); };
    return Dom.form( {
      title: I18n.get( "glare.rename_title" ),
      fields: [ { name: "name" , label: I18n.get( "glare.name_label" ) , value: drive.name , required: true , maxLength: 80 } ],
      save: ( values ) => Undo.run( { label: I18n.get( "undo.drive_renamed" ) , do: () => set( values.name ) , undo: () => set( drive.name ) } ),
    } );
  },

  async remove( drive ) {
    try {
      await Undo.run( {
        label: I18n.get( "undo.drive_deleted" ),
        toast: true,
        do: async () => { await Api.deleteDrive( drive.id ); await this.loadDrives(); },
        undo: async () => { await Api.restoreDrive( drive.id ); await this.loadDrives(); },
      } );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
  },
};
