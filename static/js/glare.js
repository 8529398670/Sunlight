// The Glare screen: when the sun will be in the driver's eyes on a drive. The
// server plans the drive and works out the sun (app/core/glare.py); this
// asks, and draws the answer.
const Glare = {
  // The two ends as chosen from a search: { name , lat , lon } or null.
  ends: { start: null , end: null },
  answer: null,
  // Which of the answer's routes is on the screen.
  chosen: 0,
  // Counts the checks, so a slow answer never replaces a newer one.
  asked: 0,
  drives: [],
  globe: null,

  init() {
    [ "start" , "end" ].forEach( ( side ) => {
      const input = Dom.get( "glare-" + side );
      input.addEventListener( "input" , () => { this.ends[ side ] = null; Dom.clear( Dom.get( "glare-" + side + "-results" ) ); } );
      input.addEventListener( "keydown" , ( event ) => {
        if ( event.key !== "Enter" || this.ends[ side ] ) return;
        event.preventDefault();
        Dom.press( Dom.get( "glare-" + side + "-search" ) , () => this.search( side ) );
      } );
      Dom.onPress( Dom.get( "glare-" + side + "-search" ) , () => this.search( side ) );
    } );
    Dom.onPress( Dom.get( "glare-swap" ) , () => this.swap() );
    Dom.onPress( Dom.get( "glare-here" ) , () => this.useHere() );
    Dom.onPress( Dom.get( "glare-save" ) , () => this.save() );
    Dom.onSubmit( Dom.get( "glare-form" ) , ( event ) => { event.preventDefault(); return this.check(); } );
    window.addEventListener( "place" , () => this.paintHere() );
    window.addEventListener( "nav" , ( event ) => { if ( event.detail.screen === "glare" ) this.open(); } );
    const now = ClockRules.now( Intl.DateTimeFormat().resolvedOptions().timeZone );
    Dom.get( "glare-date" ).value = now.day;
    Dom.get( "glare-time" ).value = this.clock( now.minutes );
    return this.loadDrives();
  },

  clock( minutes ) {
    return String( Math.floor( minutes / 60 ) ).padStart( 2 , "0" ) + ":" + String( minutes % 60 ).padStart( 2 , "0" );
  },

  // Each time the screen opens: a key added in Settings adds a service.
  async open() {
    this.paintHere();
    try {
      const answer = await Api.glareServices();
      const select = Dom.get( "glare-engine" );
      const before = select.value || this.wantedEngine;
      Dom.swap( select , ...answer.services.map( ( each ) => Dom.el( "option" , { text: each.name , attrs: { value: each.id } } ) ) );
      this.setEngine( before );
      Dom.show( Dom.get( "glare-no-service" ) , answer.services.length === 0 );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
    if ( this.answer ) this.paintMap();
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
  },

  setEnd( side , spot ) {
    this.ends[ side ] = spot;
    const input = Dom.get( "glare-" + side );
    input.value = spot ? spot.name : "";
    Dom.clearFieldError( input );
    Dom.clear( Dom.get( "glare-" + side + "-results" ) );
  },

  // Where matches should come first: around the other end, or else the chosen
  // place. Only roughly, which is all a search needs.
  near( side ) {
    const spot = this.ends[ side === "start" ? "end" : "start" ] || Places.current;
    return spot ? { lat: Number( spot.lat.toFixed( 1 ) ) , lon: Number( spot.lon.toFixed( 1 ) ) } : null;
  },

  async search( side ) {
    const input = Dom.get( "glare-" + side );
    const results = Dom.get( "glare-" + side + "-results" );
    const say = ( text ) => Dom.swap( results , Dom.el( "p" , { class: "text-body-secondary mb-0" , text } ) );
    const words = input.value.trim();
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
      Dom.swap( results , Dom.el( "p" , { class: "form-text mb-1" , text: I18n.get( "glare.pick_one" ) } ) , Dom.el( "div" , { class: "list-group" , children: answer.addresses.map( ( spot ) => Dom.el( "button" , {
        class: "list-group-item list-group-item-action",
        // An address stays out of the activity log.
        attrs: { type: "button" , "data-no-track": "" },
        text: spot.name,
        on: { click: () => {
          this.setEnd( side , spot );
          input.focus();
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
    return this.again();
  },

  // After a change that keeps a finished answer on the screen up to date.
  again() {
    return this.answer && this.ends.start && this.ends.end ? this.check() : null;
  },

  async check() {
    const missing = [ "start" , "end" ].filter( ( side ) => !this.ends[ side ] );
    if ( missing.length ) {
      await Promise.all( missing.map( ( side ) => this.search( side ) ) );
      return;
    }
    const problem = Dom.get( "glare-problem" );
    Dom.show( problem , false );
    const asked = this.asked += 1;
    const spot = ( side ) => ( { lat: this.ends[ side ].lat , lon: this.ends[ side ].lon } );
    const holder = Dom.get( "glare-answer" );
    holder.setAttribute( "aria-busy" , "true" );
    try {
      const answer = await Api.checkGlare( {
        start: spot( "start" ), end: spot( "end" ), date: Dom.get( "glare-date" ).value, leave: Dom.get( "glare-time" ).value,
        engine: Dom.get( "glare-engine" ).value || "osrm", with_line: true,
      } );
      if ( asked !== this.asked ) return;
      // The same roads as before keep the route that was chosen.
      const same = this.answer && this.answer.routes.length === answer.routes.length && this.answer.engine === answer.engine
        && this.answer.routes.every( ( route , index ) => route.meters === answer.routes[ index ].meters );
      this.answer = answer;
      if ( !same ) this.chosen = 0;
      this.fitted = this.fitted && same;
      this.paint();
    } catch ( error ) {
      if ( asked !== this.asked ) return;
      this.answer = null;
      Dom.show( holder , false );
      Dom.text( problem , Dom.worded( error ) );
      Dom.show( problem , true );
    } finally {
      if ( asked === this.asked ) holder.removeAttribute( "aria-busy" );
    }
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
    return I18n.get( "glare.amounts" ).replace( "{strong}" , this.minutes( row.strong_seconds ) ).replace( "{some}" , this.minutes( row.some_seconds ) );
  },

  paint() {
    const route = this.answer.routes[ this.chosen ];
    Dom.show( Dom.get( "glare-answer" ) , true );
    this.paintSummary( route );
    this.paintRoutes();
    this.paintStretches( route );
    this.paintTimes( route );
    this.paintYear( route );
    this.paintMap();
  },

  paintSummary( route ) {
    const strong = this.minutes( route.strong_seconds );
    const some = this.minutes( route.some_seconds );
    const kind = strong ? "strong" : some ? "some" : "none";
    Dom.text( Dom.get( "glare-headline" ) , I18n.get( "glare.headline_" + kind ).replace( "{strong}" , strong ).replace( "{some}" , some ) );
    Dom.text( Dom.get( "glare-when" ) , I18n.get( "glare.when" )
      .replace( "{day}" , ClockRules.dayText( this.answer.leaves.slice( 0 , 10 ) ) )
      .replace( "{leaves}" , this.time( this.answer.leaves ) )
      .replace( "{arrives}" , this.time( route.arrives ) )
      .replace( "{zone}" , this.answer.timezone.replace( /_/g , " " ) )
      .replace( "{service}" , this.answer.engine_name ) );
  },

  distance( meters ) {
    const miles = /-(US|GB|LR|MM)$/i.test( navigator.language );
    const amount = meters / ( miles ? 1609.344 : 1000 );
    return amount.toLocaleString( [] , { maximumFractionDigits: amount < 10 ? 1 : 0 } ) + " " + I18n.get( miles ? "glare.miles" : "glare.kilometers" );
  },

  paintRoutes() {
    const { routes } = this.answer;
    Dom.show( Dom.get( "glare-routes-card" ) , routes.length > 1 );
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
          this.fitted = false;
          this.paint();
          Dom.get( "glare-routes" ).querySelector( "[data-route='" + index + "']" ).focus( { preventScroll: true } );
        } },
      } ) ] } );
    } ) );
  },

  paintStretches( route ) {
    Dom.show( Dom.get( "glare-stretches-card" ) , route.stretches.length > 0 );
    const degrees = ( value ) => Math.max( 0 , Math.round( value ) ) + "°";
    Dom.swap( Dom.get( "glare-stretches" ).querySelector( "tbody" ) , ...route.stretches.map( ( each ) => Dom.el( "tr" , { children: [
      Dom.el( "td" , { text: this.time( each.begins ) + " – " + this.time( each.ends ) } ),
      Dom.el( "td" , { children: [
        Dom.el( "i" , { class: "sun-key glare-key-" + each.level + " d-inline-block align-middle me-1" , attrs: { "aria-hidden": "true" } } ),
        Dom.el( "span" , { text: I18n.get( "glare.level_" + each.level ) } ),
      ] } ),
      Dom.el( "td" , { text: SunMath.compass( each.heading ) } ),
      Dom.el( "td" , { text: SunMath.compass( each.sun_direction ) } ),
      Dom.el( "td" , { text: degrees( each.sun_height ) } ),
    ] } ) ) );
    Pager.label( "glare-stretches" );
  },

  paintTimes( route ) {
    const rows = route.leave_times.map( ( each ) => ( { ...each , name: this.time( each.leave_at ) , id: each.leave_at , now: each.leave_at === this.answer.leaves } ) );
    this.bars( "glare-times" , rows , ( row ) => {
      Dom.get( "glare-date" ).value = row.leave_at.slice( 0 , 10 );
      Dom.get( "glare-time" ).value = row.leave_at.slice( 11 , 16 );
      return this.check();
    } );
    const note = Dom.get( "glare-times-best" );
    const cost = ( row ) => row.strong_seconds * 2 + row.some_seconds;
    const now = rows.find( ( row ) => row.now );
    const at = rows.indexOf( now );
    // The least glare, and of equals the one nearest the time asked about.
    const best = rows.reduce( ( kept , row , index ) => {
      const nearer = Math.abs( index - at ) < Math.abs( rows.indexOf( kept ) - at );
      return cost( row ) < cost( kept ) || ( cost( row ) === cost( kept ) && nearer ) ? row : kept;
    } , now );
    Dom.text( note , best === now ? I18n.get( cost( now ) ? "glare.best_now" : "glare.best_clear" )
      : I18n.get( "glare.best_other" ).replace( "{time}" , best.name ).replace( "{amount}" , this.amounts( best ) ) );
  },

  paintYear( route ) {
    const day = this.answer.leaves.slice( 0 , 10 );
    const rows = route.year.map( ( each ) => ( { ...each , name: ClockRules.dayText( each.date ) , id: each.date , now: each.date === day } ) );
    Dom.text( Dom.get( "glare-year-about" ) , I18n.get( "glare.year_about" )
      .replace( "{weekday}" , new Date( day + "T00:00:00Z" ).toLocaleDateString( [] , { timeZone: "UTC" , weekday: "long" } ) )
      .replace( "{time}" , this.time( this.answer.leaves ) ).replace( "{year}" , day.slice( 0 , 4 ) ) );
    this.bars( "glare-year" , rows , ( row ) => {
      Dom.get( "glare-date" ).value = row.date;
      return this.check();
    } );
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
    Dom.swap( Dom.get( name + "-ends" ) , ...[ rows[ 0 ] , rows[ rows.length - 1 ] ].map( ( row ) => Dom.el( "span" , { text: row.name } ) ) );
    read( now );
    if ( focused ) buttons[ rows.indexOf( now ) ].focus( { preventScroll: true } );
  },

  async paintMap() {
    if ( Nav.current() !== "glare" ) return;
    if ( !this.opening ) this.opening = Globe.create( "glare" );
    this.globe = await this.opening;
    if ( !this.globe || !this.answer ) return;
    this.globe.setRoute( this.answer.routes[ this.chosen ].line , this.fitted );
    this.globe.setTime( Date.parse( this.answer.leaves ) );
    this.fitted = true;
  },

  async loadDrives() {
    this.drives = ( await Api.drives() ).drives;
    Dom.show( Dom.get( "glare-drives-card" ) , this.drives.length > 0 );
    Dom.swap( Dom.get( "glare-drives" ) , ...this.drives.map( ( drive ) => Dom.el( "li" , {
      class: "list-group-item d-flex flex-wrap align-items-center justify-content-between gap-2",
      children: [
        Dom.el( "div" , { class: "glare-drive-text" , children: [
          Dom.el( "div" , { class: "fw-semibold" , text: drive.name } ),
          Dom.el( "div" , { class: "small text-body-secondary" , text: I18n.get( "glare.drive_line" )
            .replace( "{start}" , () => drive.start.name ).replace( "{end}" , () => drive.end.name )
            .replace( "{time}" , ClockRules.minutesText( Number( drive.leave.slice( 0 , 2 ) ) * 60 + Number( drive.leave.slice( 3 ) ) ) ) } ),
        ] } ),
        Dom.rowActions( drive.name , [
          this.driveButton( "glare.open" , "btn-outline-primary" , () => this.openDrive( drive ) ),
          this.driveButton( "glare.rename" , "btn-outline-secondary" , () => this.rename( drive ) , true ),
          this.driveButton( "glare.delete" , "btn-outline-danger" , () => this.remove( drive ) , true ),
        ] , 3 ),
      ],
    } ) ) );
  },

  driveButton( key , look , work , writes ) {
    const button = Dom.el( "button" , { class: "btn btn-sm " + look , text: I18n.get( key ) , attrs: Object.assign( { type: "button" } , writes ? { "data-write": "" } : {} ) } );
    Dom.onPress( button , work );
    return button;
  },

  // A saved drive opens for today, at its usual time.
  openDrive( drive ) {
    this.setEnd( "start" , drive.start );
    this.setEnd( "end" , drive.end );
    Dom.get( "glare-time" ).value = drive.leave;
    this.setEngine( drive.engine );
    Dom.reveal( Dom.get( "glare-form" ) );
    return this.check();
  },

  async save() {
    const missing = [ "start" , "end" ].filter( ( side ) => !this.ends[ side ] );
    if ( missing.length ) {
      await Promise.all( missing.map( ( side ) => this.search( side ) ) );
      return;
    }
    const drive = { start: this.ends.start , end: this.ends.end , leave: Dom.get( "glare-time" ).value , engine: Dom.get( "glare-engine" ).value || "osrm" };
    await Dom.form( {
      title: I18n.get( "glare.save_title" ),
      fields: [ { name: "name" , label: I18n.get( "glare.name_label" ) , value: "" , placeholder: I18n.get( "glare.name_example" ) , required: true , maxLength: 80 } ],
      save: async ( values ) => {
        const saved = await Api.saveDrive( { name: values.name , ...drive } );
        await this.loadDrives();
        Undo.record( {
          label: I18n.get( "undo.drive_saved" ),
          toast: true,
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
