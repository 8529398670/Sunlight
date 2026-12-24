// The place every sun screen works from, in the top bar: the saved places, and
// a menu to add, rename or delete one. Choosing a search result saves it.
//
// A screen that needs a place marks its section data-needs-place, and hears
// "place" on window when another is chosen. With none saved, a card asks for
// one and the screen waits. "places" says the list was read again.
const Places = {
  list: [],
  current: null,

  async init() {
    Dom.get( "place-select" ).addEventListener( "change" , ( event ) => this.choose( event.target.value ) );
    Dom.onSubmit( Dom.get( "place-search-form" ) , ( event ) => this.onSearch( event ) );
    Dom.onPress( Dom.get( "place-default-button" ) , () => this.makeDefault() );
    Dom.onPress( Dom.get( "place-rename-button" ) , () => this.rename() );
    Dom.onPress( Dom.get( "place-delete-button" ) , () => this.remove() );
    Dom.get( "place-first-button" ).addEventListener( "click" , ( event ) => {
      // The same click, reaching the page, would close the menu again.
      event.stopPropagation();
      this.menu().show();
      Dom.get( "place-query" ).focus();
    } );
    window.addEventListener( "nav" , () => this.paint() );
    await this.load();
  },

  // Reads the list again, keeping the chosen place if it is still there.
  async load( chosen ) {
    const answer = await Api.places();
    this.list = answer.places;
    const wanted = chosen || ( this.current && this.current.id );
    const before = this.current;
    this.current = this.list.find( ( place ) => place.id === wanted ) || this.list.find( ( place ) => place.is_default ) || null;
    this.paint();
    if ( !before || !this.current || before.id !== this.current.id ) this.tell();
    window.dispatchEvent( new CustomEvent( "places" ) );
  },

  menu() {
    return bootstrap.Dropdown.getOrCreateInstance( Dom.get( "place-menu-button" ) );
  },

  tell() {
    window.dispatchEvent( new CustomEvent( "place" ) );
  },

  choose( id ) {
    this.current = this.list.find( ( place ) => place.id === id ) || this.current;
    this.paint();
    this.tell();
  },

  label( place ) {
    // A town and its state share a name often enough (New York, New York).
    return [ place.name , place.region , place.country ].filter( ( part , index , all ) => part && all.indexOf( part ) === index ).join( ", " );
  },

  position( place ) {
    const degrees = ( value , plus , minus ) => Math.abs( value ).toFixed( 2 ) + "° " + I18n.get( "sun.compass_" + ( value < 0 ? minus : plus ) );
    return degrees( place.lat , "n" , "s" ) + ", " + degrees( place.lon , "e" , "w" ) + " · " + place.timezone.replace( /_/g , " " );
  },

  paint() {
    const view = document.querySelector( ".view.view-active" );
    const needed = Boolean( view ) && view.hasAttribute( "data-needs-place" );
    Dom.show( Dom.get( "place-bar" ) , needed );
    const have = this.current !== null;
    Dom.all( "[data-place-body]" ).forEach( ( body ) => Dom.show( body , have ) );
    Dom.show( Dom.get( "place-chosen" ) , have );
    Dom.show( Dom.get( "place-select" ) , have );
    Dom.show( Dom.get( "place-none" ) , needed && !have );
    if ( !have ) return;
    const select = Dom.get( "place-select" );
    Dom.swap( select , ...this.list.map( ( place ) => Dom.el( "option" , { text: this.label( place ) , attrs: { value: place.id } } ) ) );
    select.value = this.current.id;
    Dom.text( Dom.get( "place-name" ) , this.label( this.current ) );
    Dom.text( Dom.get( "place-position" ) , this.position( this.current ) );
    Dom.get( "place-default-button" ).disabled = this.current.is_default;
    Dom.text( Dom.get( "place-default-text" ) , I18n.get( this.current.is_default ? "places.is_default" : "places.make_default" ) );
  },

  onSearch( event ) {
    event.preventDefault();
    return this.search( Dom.get( "place-query" ).value.trim() , Dom.get( "place-results" ) , ( place ) => this.pick( place ) );
  },

  // Lists what matches words in results; a click on one calls pick with it.
  async search( words , results , pick ) {
    const say = ( text ) => Dom.swap( results , Dom.el( "p" , { class: "text-body-secondary mb-0" , text } ) );
    try {
      const answer = await Api.searchPlaces( words );
      if ( !answer.places.length ) return say( I18n.get( "places.nothing_found" ) );
      Dom.swap( results , Dom.el( "div" , { class: "list-group" , children: answer.places.map( ( place ) => Dom.el( "button" , {
        class: "list-group-item list-group-item-action",
        attrs: { type: "button" },
        children: [
          Dom.el( "span" , { class: "d-block" , text: this.label( place ) } ),
          Dom.el( "span" , { class: "d-block small text-body-secondary" , text: this.position( place ) } ),
        ],
        on: { click: () => pick( place ) },
      } ) ) } ) );
    } catch ( error ) {
      say( Dom.worded( error ) );
    }
  },

  // The saved place where found is, if there is one.
  sameAs( found ) {
    return this.list.find( ( place ) => Math.abs( place.lat - found.lat ) < 0.005 && Math.abs( place.lon - found.lon ) < 0.005 );
  },

  async pick( found ) {
    const same = this.sameAs( found );
    Dom.clear( Dom.get( "place-results" ) );
    Dom.get( "place-query" ).value = "";
    Undo.saved( Dom.get( "place-search-form" ) );
    this.menu().hide();
    if ( same ) return this.choose( same.id );
    try {
      await this.add( found , true );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
    return undefined;
  },

  // Saves a place, and with choose makes it the one the screens show.
  async add( found , choose ) {
    const before = this.current && this.current.id;
    const saved = await Api.savePlace( found );
    const after = choose ? saved.id : before;
    await this.load( after );
    Undo.record( {
      label: I18n.get( "undo.place_saved" ),
      toast: true,
      undo: async () => { await Api.deletePlace( saved.id ); await this.load( before ); },
      redo: async () => { await Api.restorePlace( saved.id ); await this.load( after ); },
    } );
    return saved;
  },

  async change( label , toast , work , back ) {
    try {
      await Undo.run( { label: I18n.get( label ) , toast , do: work , undo: back } );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
  },

  makeDefault() {
    const place = this.current;
    const before = this.list.find( ( each ) => each.is_default );
    const set = async ( id ) => { await Api.defaultPlace( id ); await this.load(); };
    return this.change( "undo.place_default" , true , () => set( place.id ) , () => set( before.id ) );
  },

  rename() {
    const place = this.current;
    this.menu().hide();
    const set = async ( name ) => { await Api.renamePlace( place.id , name ); await this.load(); };
    return Dom.form( {
      title: I18n.get( "places.rename_title" ),
      fields: [ { name: "name" , label: I18n.get( "places.name_label" ) , value: place.name , required: true , maxLength: 80 } ],
      save: ( values ) => Undo.run( {
        label: I18n.get( "undo.place_renamed" ),
        do: () => set( values.name ),
        undo: () => set( place.name ),
      } ),
    } );
  },

  remove() {
    const place = this.current;
    return this.change( "undo.place_deleted" , true ,
      async () => { await Api.deletePlace( place.id ); await this.load(); } ,
      async () => { await Api.restorePlace( place.id ); await this.load( place.id ); } );
  },
};
