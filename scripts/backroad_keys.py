"""Write Backroad Route Finder's API keys as JSON on stdout, for
`manage import-provider-keys` to read.

Runs INSIDE Backroad's container, fed on stdin, where both apps run:

  docker exec -i -w /app backroad-route-finder python - < scripts/backroad_keys.py \
    | docker exec -i sunlight python -m app manage import-provider-keys --from /dev/stdin

It takes the shared keys, who may use them, and each working account's own.
It changes nothing in Backroad and writes no file: the keys only travel down
the pipe. Never run it on its own at a terminal, which would show them.
"""
import json
import sys

out = sys.stdout
if out.isatty():
    sys.exit( "refusing to print keys to a terminal: pipe this into manage import-provider-keys" )
sys.stdout = sys.stderr   # anything Backroad prints while opening goes to stderr, not into the JSON

from app.core import config , instances  # noqa: E402
from app.models import provider_keys , users  # noqa: E402

cfg = config.load()
manager = instances.Manager.open( cfg )
accounts = []


def read( store , instance ):
    owner = users.get_owner_id( store )
    for user in users.list_users( store ):
        keys = {} if user.disabled else provider_keys.get_user_keys( store , user.id )
        if keys:
            accounts.append( { "instance": instance , "name": user.display_name , "owner": user.id == owner , "keys": keys } )


try:
    read( manager.control , "" )
    for row in manager.active():
        store , release = manager.acquire( row.iid )
        try:
            read( store , row.name )
        finally:
            release()
    data = { "shared": provider_keys.get_all( manager.control , cfg.file ) , "policy": provider_keys.get_policy( manager.control ) , "accounts": accounts }
finally:
    manager.close()

json.dump( data , out )
