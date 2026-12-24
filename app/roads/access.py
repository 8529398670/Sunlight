"""What the rest of the app calls to use the routing engines
(app/roads/providers).

- access_for( request ): which engines this person may ask, with the keys they
  would be asked with (their own, or the owner's shared ones where the owner's
  policy lets them: app/models/provider_keys.py), the engine addresses from
  config.yaml's providers section, and the timeout. Access.usable and
  Access.why_not say whether an engine can be asked and, if not, why;
- drive( access , points , engine_id , ask ): one engine's candidate routes
  through points, cached (base.cached_fetch), for the Glare screen;
- Access.default(): the engine asked unless another is chosen. DEFAULT_ENGINE,
  Google, for whoever has a key for it, or else SPARE_ENGINE, OSRM, which
  needs none;
- follow( access , line ): the roads under a line drawn elsewhere, from
  Valhalla, the one engine asked that can say.

A key is never returned to a screen; it only travels to the engine it belongs to.
"""
from __future__ import annotations

from dataclasses import dataclass , field

from starlette.requests import Request

from app.core.config import Config
from app.core.db import Store
from app.core.security import actor_from , bound_store , manager_from
from app.models import provider_keys
from app.models.users import get_owner_id
from app.roads.providers import ENGINES , Candidate , ProviderError
from app.roads.providers.base import Ask , Points , cached_fetch
from app.roads.providers.valhalla import TRACE

DEFAULT_ENGINE = "google"
SPARE_ENGINE = "osrm"

# An engine slower than this is given up on, whatever providers.timeout_s
# allows the Test button.
DRIVE_TIMEOUT_S = 15.0


@dataclass( frozen=True )
class Access:
    """Where each engine is and the key this person asks it with: what makes it
    usable. own_required are the engines whose shared key this person may not
    use (the owner's policy), for why_not."""

    keys: dict[ str , str ] = field( repr=False )
    urls: dict[ str , str ]
    timeout: float
    own_required: frozenset[ str ] = frozenset()

    def usable( self , engine_id: str ) -> bool:
        engine = ENGINES[ engine_id ]
        if engine.url_key and not self.urls.get( engine_id ):
            return False
        if engine.needs_key and not self.keys.get( engine_id ):
            # GraphHopper self-hosted needs no key; the hosted one does.
            return engine_id == "graphhopper" and "graphhopper.com" not in self.urls.get( engine_id , "" )
        return True

    def why_not( self , engine_id: str ) -> str:
        """Why an engine cannot be asked; empty when it can."""
        engine = ENGINES[ engine_id ]
        if self.usable( engine_id ):
            return ""
        if engine.url_key and not self.urls.get( engine_id ):
            return f"switched off (providers.{engine.url_key} is empty)"
        if engine_id in self.own_required:
            return "needs your own API key: add it on the Providers card"
        return "no API key yet: add your own on the Providers card, or ask the owner for a shared one"

    def default( self ) -> str:
        return DEFAULT_ENGINE if self.usable( DEFAULT_ENGINE ) else SPARE_ENGINE

    def usable_ids( self ) -> list[ str ]:
        """The usable engines, free ones first, each group in the order
        ENGINES lists them."""
        ready = [ engine_id for engine_id in ENGINES if self.usable( engine_id ) ]
        return sorted( ready , key=lambda engine_id: ENGINES[ engine_id ].needs_key )

    def status( self ) -> dict[ str , dict[ str , object ] ]:
        """Every engine: whether it is usable, and why not when it is not."""
        return { engine_id: { "usable": self.usable( engine_id ) , "why_not": self.why_not( engine_id ) } for engine_id in ENGINES }


def get_config( request: Request ) -> Config:
    """The running configuration, read once per request (app/routes/helpers.py
    has the same; this module may not import that package, which imports it)."""
    return request.app.state.settings.get()


def get_store( request: Request ) -> Store:
    """The database this request is bound to: its own instance's, or control.db
    for the owner's own screens. Never another."""
    store = bound_store( request )
    if store is None:
        raise RuntimeError( "this request is bound to no database" )
    return store


def engine_urls( request: Request ) -> dict[ str , str ]:
    providers = get_config( request ).file.providers
    return { engine_id: getattr( providers , engine.url_key ) for engine_id , engine in ENGINES.items() if engine.url_key }


def is_owner( request: Request ) -> bool:
    """The owner: in control, or as the seat in an instance (the seat is each
    instance's owner), by session or key."""
    actor = actor_from( request )
    return actor is not None and actor.user.id == get_owner_id( get_store( request ) )


def control_store( request: Request ) -> Store:
    """control.db, where the whole server's routing engine key policy and any
    shared key config.yaml could not take are kept (app/models/provider_keys.py).
    Nothing of an instance is ever read from it."""
    return manager_from( request ).control


def access_for( request: Request ) -> Access:
    """The engines as the signed-in person may use them: their own keys, and
    the owner's shared ones where the policy lets them (provider_keys.effective)."""
    cfg = get_config( request )
    store = get_store( request )
    actor = actor_from( request )
    owner = is_owner( request )
    control = control_store( request )
    shared = provider_keys.get_all( control , cfg.file )
    own = provider_keys.get_user_keys( store , actor.user.id ) if actor is not None else {}
    policy = provider_keys.get_policy( control )
    keys , _ = provider_keys.effective( shared , own , policy , owner )
    own_required = frozenset() if owner else frozenset( engine_id for engine_id , mode in policy.items() if mode == provider_keys.OWN )
    return Access( keys=keys , urls=engine_urls( request ) , timeout=float( cfg.file.providers.timeout_s ) , own_required=own_required )


def drive( access: Access , points: Points , engine_id: str = "" , ask: Ask | None = None ) -> list[ Candidate ]:
    """The routes engine_id, or else the default engine, gives through points ([ ( lat , lon ) , ... ], at
    least two), best first. Raises ProviderError when the engine is unknown or
    unusable for this person, or fails. Answers are cached by engine, points,
    ask and key (base.cached_fetch), so asking again is free."""
    engine_id = engine_id or access.default()
    if engine_id not in ENGINES:
        raise ProviderError( "unknown engine" )
    if len( points ) < 2:
        raise ProviderError( "a drive needs a start and an end" )
    if not access.usable( engine_id ):
        raise ProviderError( access.why_not( engine_id ) )
    return cached_fetch( ENGINES[ engine_id ] , points , ask or Ask() , access.keys.get( engine_id , "" ) , access.urls.get( engine_id , "" ) ,
                         min( access.timeout , DRIVE_TIMEOUT_S ) )


def follow( access: Access , line: Points ) -> Candidate:
    """The roads under line, with their names and times. Raises ProviderError
    as drive does. The caller checks that the answer covers the line."""
    if not access.usable( "valhalla" ):
        raise ProviderError( access.why_not( "valhalla" ) )
    return cached_fetch( TRACE , line , Ask() , "" , access.urls.get( "valhalla" , "" ) , min( access.timeout , DRIVE_TIMEOUT_S ) )[ 0 ]
