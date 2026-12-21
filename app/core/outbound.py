"""The app's own requests to the public services it reads: place and address
search, time zones and Willy Weather. The route services have their own
(app/roads/providers/base.py). Each caller names one fixed host. A redirect is followed only
to that same host over https, so a reply can never point a request anywhere
else, and the time and size are bounded.

The User-Agent is generic on purpose: these services learn nothing about this
app or who runs it.
"""
from __future__ import annotations

import http.client
import ssl
from urllib.parse import urljoin , urlsplit

USER_AGENT = "Mozilla/5.0 (compatible; python-http-client)"
TIMEOUT_SECONDS = 10
BYTES_MOST = 3 * 1024 * 1024
REDIRECTS_MOST = 4


class FetchError( Exception ):
    """The service did not give a usable answer. The message is for the log."""


def fetch( host: str , target: str ) -> tuple[ str , str ]:
    """The body at https://host/target, and the path it finally came from."""
    context = ssl.create_default_context()
    for _ in range( REDIRECTS_MOST + 1 ):
        connection = http.client.HTTPSConnection( host , timeout=TIMEOUT_SECONDS , context=context )
        try:
            connection.request( "GET" , target , headers={ "User-Agent": USER_AGENT , "Accept": "*/*" } )
            response = connection.getresponse()
            if response.status in ( 301 , 302 , 303 , 307 , 308 ):
                parts = urlsplit( urljoin( f"https://{host}{target}" , response.getheader( "Location" , "" ) ) )
                if parts.scheme != "https" or parts.netloc != host:
                    raise FetchError( f"{host} redirected elsewhere" )
                target = parts.path + ( f"?{parts.query}" if parts.query else "" )
                continue
            if response.status != 200:
                raise FetchError( f"{host} answered {response.status}" )
            body = response.read( BYTES_MOST + 1 )
        except ( OSError , http.client.HTTPException ) as error:
            raise FetchError( f"{host}: {error}" ) from None
        finally:
            connection.close()
        if len( body ) > BYTES_MOST:
            raise FetchError( f"{host} sent too much" )
        return body.decode( "utf-8" , "replace" ) , target
    raise FetchError( f"{host} redirected too many times" )
