"""What every outgoing request to a routing engine shares: the User-Agent,
which is SUN's generic one, so no service learns anything about this app or
who runs it."""
from __future__ import annotations

from app.core.outbound import USER_AGENT

__all__ = [ "USER_AGENT" ]
