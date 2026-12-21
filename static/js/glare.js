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
  // The addresses used before, the last one first.
  recent: [],
  // What is on the screen: the chosen route at the chosen time, which while
  // the slider moves is read from the day's levels.
  shown: null,
  // What to do once both ends are chosen: "check" or "save".
  wanted: "check",
  // The animation frame that will draw the preview, or 0.
  previewing: 0,
  globe: null,

  init() {
    [ "start" , "end" ].forEach( ( side ) => {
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
        Dom.press( Dom.get( "glare-" + side + "-search" ) , () => this.search( side ) );
      } );
      Dom.onPress( Dom.get( "glare-" + side + "-search" ) , () => this.search( side ) );
    } );
    Dom.onPress( Dom.get( "glare-swap" ) , () => this.swap() );
    Dom.onPress( Dom.get( "glare-here" ) , () => this.useHere() );
    Dom.onPress( Dom.get( "glare-save" ) , () => this.save() );
    Dom.onSubmit( Dom.get( "glare-form" ) , ( event ) => { event.preventDefault(); this.wanted = "check"; return this.check(); } );
    const slider = Dom.get( "glare-slider" );
    slider.addEventListener( "input" , () => { this.setTime( Number( slider.value ) ); this.preview(); } );
    slider.addEventListener( "change" , () => this.again() );
    Dom.get( "glare-time" ).addEventListener( "change" , () => { this.setTime( this.minutesOf( Dom.get( "glare-time" ).value ) ); this.again(); } );
    Dom.get( "glare-date" ).addEventListener( "change" , () => this.again() );
    Dom.get( "glare-engine" ).addEventListener( "change" , () => { this.wantedEngine = Dom.get( "glare-engine" ).value; this.again(); } );
    Dom.swap( Dom.get( "glare-hours" ) , ...[ 0 , 6 , 12 , 18 , 24 ].map( ( hour ) => {
      const mark = Dom.el( "span" , { text: new Date( hour * 3600000 ).toLocaleTimeString( [] , { timeZone: "UTC" , hour: "numeric" } ) } );
      mark.style.left = ( hour / 24 * 100 ) + "%";
      return mark;
    } ) );
    window.addEventListener( "place" , () => this.paintHere() );
    window.addEventListener( "nav" , ( event ) => { if ( event.detail.screen === "glare" ) this.open(); } );
    const now = ClockRules.now( Intl.DateTimeFormat().resolvedOptions().timeZone );
    Dom.get( "glare-date" ).value = now.day;
    this.setTime( now.minutes );
    return Promise.all( [ this.loadDrives() , this.loadRecent() ] );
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
    this.openItem();
    if ( this.answer ) this.paintMap();
  },

  // The drive the address bar names (/glare/<id>), unless it is open already.
  openItem() {
    const id = Nav.item();
    if ( !id || ( this.savedAs() && this.savedAs().id === id ) ) return null;
    const drive = this.drives.find( ( each ) => each.id === id );
    if ( drive ) return this.openDrive( drive );
    Nav.setItem( "glare" , "" );
    this.showProblem( I18n.get( "glare.no_such_drive" ) );
    return null;
  },

  // The saved drive the form shows, or undefined.
  savedAs() {
    const { start , end } = this.ends;
    if ( !start || !end ) return undefined;
    const same = ( a , b ) => Math.abs( a.lat - b.lat ) < 0.00002 && Math.abs( a.lon - b.lon ) < 0.00002;
    const matches = this.drives.filter( ( drive ) => same( drive.start , start ) && same( drive.end , end ) );
    return matches.find( ( drive ) => drive.leave === Dom.get( "glare-time" ).value ) || matches.find( ( drive ) => drive.id === this.openId ) || matches[ 0 ];
  },

  // The Save button says when this drive, at this time, is saved already, and
  // the address bar carries the saved drive's own address.
  paintSaved() {
    const drive = this.savedAs();
    const saved = Boolean( drive ) && drive.leave === Dom.get( "glare-time" ).value;
    const button = Dom.get( "glare-save" );
    button.disabled = saved;
    Dom.text( button.querySelector( "span" ) , I18n.get( saved ? "glare.saved" : "glare.save" ) );
    if ( drive ) this.openId = drive.id;
    if ( drive || ( this.ends.start && this.ends.end ) ) Nav.setItem( "glare" , drive ? drive.id : "" );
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
    if ( !this.ends.start || !this.ends.end ) return null;
    const saving = this.wanted === "save";
    this.wanted = "check";
    const checking = this.check();
    return saving ? this.save() : checking;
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
    if ( this.ends.end ) return this.check();
    return null;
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

  async search( side ) {
    const input = Dom.get( "glare-" + side );
    const results = Dom.get( "glare-" + side + "-results" );
    const say = ( text ) => Dom.swap( results , Dom.el( "p" , { class: "text-body-secondary mb-0" , text } ) );
    const words = input.value.trim();
    this.hideRecent( side );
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
    return this.again();
  },

  // After a change that keeps a finished answer on the screen up to date.
  again() {
    return this.ends.start && this.ends.end && Dom.get( "glare-date" ).value ? this.check() : null;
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
    // The answer takes the place of a preview not drawn yet.
    window.cancelAnimationFrame( this.previewing );
    this.previewing = 0;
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
      this.paintStrip( null );
      this.showProblem( Dom.worded( error ) );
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
    Dom.get( "glare-answer" ).removeAttribute( "aria-busy" );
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
    this.paintSummary( this.shown );
    this.paintStrip( route );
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
    Dom.text( Dom.get( "glare-headline" ) , I18n.get( "glare.headline_" + ( strong && some ? "both" : kind ) ).replace( "{strong}" , strong ).replace( "{some}" , some ) );
    Dom.text( Dom.get( "glare-when" ) , I18n.get( "glare.when" )
      .replace( "{day}" , ClockRules.dayText( this.answer.leaves.slice( 0 , 10 ) ) )
      .replace( "{leaves}" , ClockRules.minutesText( route.leaves ) )
      .replace( "{arrives}" , ClockRules.minutesText( route.arrives ) )
      .replace( "{zone}" , this.answer.timezone.replace( /_/g , " " ) )
      .replace( "{service}" , this.answer.engine_name ) );
    // Clouds only matter where the sun would.
    const percent = this.answer.clouds[ Math.floor( route.leaves / 60 ) ];
    const clouds = Dom.get( "glare-clouds" );
    Dom.show( clouds , kind !== "none" && percent !== undefined );
    if ( percent !== undefined ) Dom.text( clouds , I18n.get( "glare.clouds_" + ( percent >= 80 ? "most" : percent >= 40 ? "some" : "clear" ) ).replace( "{percent}" , percent ) );
  },

  // The whole day under the slider, one pixel for every 5 minutes: as strong
  // a color as the share of the drive that has glare.
  paintStrip( route ) {
    const canvas = Dom.get( "glare-strip" );
    Dom.show( canvas , Boolean( route ) );
    if ( !route ) return;
    const pen = canvas.getContext( "2d" );
    const style = window.getComputedStyle( document.documentElement );
    const color = ( name ) => style.getPropertyValue( "--glare-" + name ).trim();
    canvas.width = route.day_levels.length;
    route.day_levels.forEach( ( levels , index ) => {
      const { strong_seconds: strong , some_seconds: some } = this.countLevels( route , levels );
      pen.globalAlpha = 0.25;
      pen.fillStyle = color( "none" );
      pen.fillRect( index , 0 , 1 , 1 );
      if ( strong + some < 1 ) return;
      pen.globalAlpha = Math.min( 1 , 0.45 + ( strong + some ) / route.seconds );
      pen.fillStyle = color( "some" );
      pen.fillRect( index , 0 , 1 , 1 );
      if ( !strong ) return;
      pen.globalAlpha = Math.max( 0.35 , strong / ( strong + some ) );
      pen.fillStyle = color( "strong" );
      pen.fillRect( index , 0 , 1 , 1 );
    } );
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
        Dom.el( "span" , { text: each.level === "strong" ? I18n.get( "glare.level_strong_for" ).replace( "{minutes}" , this.minutes( each.strong_seconds ) ) : I18n.get( "glare.level_some" ) } ),
      ] } ),
      Dom.el( "td" , { text: SunMath.compass( each.heading ) } ),
      Dom.el( "td" , { text: SunMath.compass( each.sun_direction ) } ),
      Dom.el( "td" , { text: degrees( each.sun_height ) } ),
    ] } ) ) );
    Pager.label( "glare-stretches" );
  },

  // The whole day: the spells of leaving times to avoid, and a bar for every
  // quarter of an hour.
  paintTimes( route ) {
    const day = this.answer.leaves.slice( 0 , 10 );
    const every = route.day_levels.map( ( levels , index ) => ( { ...this.countLevels( route , levels ) , minutes: index * 5 , name: ClockRules.minutesText( index * 5 ) } ) );
    const pick = ( row ) => { this.setTime( row.minutes ); return this.check(); };
    Dom.text( Dom.get( "glare-day-heading" ) , I18n.get( "glare.day_heading" ).replace( "{day}" , ClockRules.dayText( day ) ) );
    this.bars( "glare-times" , every.filter( ( row ) => row.minutes % 15 === 0 ).map( ( row ) => ( { ...row , now: row.minutes === Math.floor( this.shown.leaves / 15 ) * 15 } ) ) , pick );

    const windows = Dom.get( "glare-windows" );
    Dom.show( windows , route.day.length > 0 );
    Dom.swap( windows , ...route.day.map( ( each ) => {
      const words = ( key ) => I18n.get( key ).replace( "{from}" , this.time( each.leave_from ) ).replace( "{to}" , this.time( each.leave_to ) );
      const strong = each.strong_from !== "";
      return Dom.el( "button" , {
        class: "list-group-item list-group-item-action d-flex align-items-start gap-2",
        attrs: { type: "button" },
        children: [
          Dom.el( "i" , { class: "sun-key flex-shrink-0 mt-1 glare-key-" + ( strong ? "strong" : "some" ) , attrs: { "aria-hidden": "true" } } ),
          Dom.el( "span" , { children: [
            Dom.el( "span" , { class: "d-block fw-semibold" , text: words( each.leave_from === each.leave_to ? "glare.window_one" : "glare.window" ) } ),
            Dom.el( "span" , { class: "d-block small" , text: I18n.get( strong ? "glare.window_strong" : "glare.window_some" )
              .replace( "{from}" , this.time( each.strong_from ) ).replace( "{to}" , this.time( each.strong_to ) )
              .replace( "{worst}" , this.time( each.worst_at ) ).replace( "{amount}" , this.amounts( each ) ) } ),
          ] } ),
        ],
        on: { click: () => pick( { minutes: this.minutesOf( each.worst_at.slice( 11 , 16 ) ) } ) },
      } );
    } ) );

    const cost = ( row ) => row.strong_seconds * 2 + row.some_seconds;
    const now = { ...this.shown , minutes: this.shown.leaves };
    const far = ( row ) => Math.abs( row.minutes - now.minutes );
    // The least glare, and of equals the one nearest the time asked about.
    const best = every.reduce( ( kept , row ) => ( cost( row ) < cost( kept ) || ( cost( row ) === cost( kept ) && far( row ) < far( kept ) ) ? row : kept ) , now );
    const key = route.day.length === 0 && !cost( now ) ? "day_none" : best !== now ? "best_other" : cost( now ) ? "best_now" : "best_clear";
    Dom.text( Dom.get( "glare-times-best" ) , I18n.get( "glare." + key ).replace( "{time}" , ClockRules.minutesText( best.minutes ) ).replace( "{amount}" , this.amounts( best ) ) );
  },

  // The bar of the time on the slider, while it moves.
  markTime() {
    const bars = Array.from( Dom.get( "glare-times" ).children );
    const at = Math.floor( this.shown.leaves / 15 );
    bars.forEach( ( bar , index ) => {
      bar.setAttribute( "aria-pressed" , String( index === at ) );
      bar.tabIndex = index === at ? 0 : -1;
    } );
    if ( bars[ at ] ) Dom.text( Dom.get( "glare-times-note" ) , bars[ at ].getAttribute( "aria-label" ) );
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
    this.globe.setRoute( this.shown.line , this.fitted );
    this.globe.setTime( this.shown.at );
    this.fitted = true;
  },

  async loadDrives() {
    this.drives = ( await Api.drives() ).drives;
    Dom.show( Dom.get( "glare-drives-card" ) , this.drives.length > 0 );
    Dom.swap( Dom.get( "glare-drives" ) , ...this.drives.map( ( drive ) => Dom.el( "li" , {
      class: "list-group-item d-flex flex-wrap align-items-center justify-content-between gap-2",
      children: [
        Dom.el( "div" , { class: "glare-drive-text" , children: [
          Dom.el( "a" , { class: "fw-semibold" , text: drive.name , attrs: { href: "/glare/" + drive.id } } ),
          Dom.el( "div" , { class: "small text-body-secondary" , text: I18n.get( "glare.drive_line" )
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
    this.ends.start = null;
    this.setEnd( "end" , drive.end );
    this.setEnd( "start" , drive.start );
    this.setEngine( drive.engine );
    Dom.reveal( Dom.get( "glare-form" ) );
    return this.check();
  },

  async save() {
    const missing = [ "start" , "end" ].filter( ( side ) => !this.ends[ side ] );
    if ( missing.length ) {
      // Choosing the address then carries on with the save (choose).
      this.wanted = "save";
      await Promise.all( missing.map( ( side ) => this.search( side ) ) );
      Dom.reveal( Dom.get( "glare-" + missing[ 0 ] ).parentElement );
      return;
    }
    this.wanted = "check";
    const short = ( spot ) => spot.name.split( "," )[ 0 ];
    const drive = { start: this.ends.start , end: this.ends.end , leave: Dom.get( "glare-time" ).value , engine: Dom.get( "glare-engine" ).value || "osrm" };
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
