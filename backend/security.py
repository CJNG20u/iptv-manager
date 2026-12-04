"""Authentication, network-origin and abuse controls for the management API."""
import base64
import hmac
import ipaddress
import os
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from urllib.parse import urlsplit

WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


def admin_credentials():
    username = os.getenv("ADMIN_USERNAME", "admin")
    password = os.getenv("ADMIN_PASSWORD", "")
    password_file = os.getenv("ADMIN_PASSWORD_FILE", "").strip()
    if not password and password_file:
        try:
            password = Path(password_file).read_text(encoding="utf-8").strip()
        except OSError:
            password = ""
    return username, password


def allow_public_admin():
    return os.getenv("ADMIN_ALLOW_INSECURE_REMOTE", "").casefold() in {"1", "true", "yes", "on"}


def require_admin_password():
    return os.getenv("REQUIRE_ADMIN_PASSWORD", "").casefold() in {"1", "true", "yes", "on"}


def password_min_length():
    try:
        return max(8, int(os.getenv("MIN_ADMIN_PASSWORD_LENGTH", "12")))
    except ValueError:
        return 12


def password_policy_error(username, password):
    """Return a human-readable policy failure, or None when acceptable."""
    if not require_admin_password():
        return None
    if not password:
        return ("ADMIN_PASSWORD is required because REQUIRE_ADMIN_PASSWORD is enabled. "
                "Set ADMIN_PASSWORD or ADMIN_PASSWORD_FILE.")
    if password.casefold() in {"admin", "password", "changeme", "iptv", "letmein"}:
        return "ADMIN_PASSWORD is a well-known default; choose a unique password."
    if username and password.casefold() == username.casefold():
        return "ADMIN_PASSWORD must not equal ADMIN_USERNAME."
    minimum = password_min_length()
    if len(password) < minimum:
        return f"ADMIN_PASSWORD must be at least {minimum} characters."
    return None


def valid_credentials(header, username, password):
    if not header.startswith("Basic "):
        return False
    try:
        supplied = base64.b64decode(header[6:], validate=True)
    except (ValueError, TypeError):
        return False
    expected = f"{username}:{password}".encode()
    # Constant-time comparison for the complete credential pair.
    return hmac.compare_digest(supplied, expected)


def _ip(value):
    try:
        address = ipaddress.ip_address(str(value).strip())
    except ValueError:
        return None
    if address.version == 6 and address.ipv4_mapped:
        return address.ipv4_mapped
    return address


def trusted_proxies():
    return {value.strip().casefold() for value in os.getenv("TRUSTED_PROXY_IPS", "").split(",") if value.strip()}


def client_address(request):
    peer = request.client.host if request.client else ""
    forwarded = request.headers.get("x-forwarded-for", "")
    # Forwarded headers are only honoured when the direct peer is explicitly
    # listed. Docker's internal bridge addresses are private by default.
    if peer.casefold() in trusted_proxies() and forwarded:
        candidate = forwarded.split(",", 1)[0].strip()
        if _ip(candidate):
            return candidate
    return peer


def is_public_address(value):
    address = _ip(value)
    # Unknown/test ASGI peers are treated as local so that offline installs and
    # the test client keep working without weakening a real public deployment.
    if address is None:
        return False
    return address.is_global and not (address.is_private or address.is_loopback
                                      or address.is_link_local or address.is_multicast
                                      or address.is_unspecified)


PROXY_HEADERS = ("x-forwarded-for", "x-real-ip", "cf-connecting-ip", "forwarded")


def request_is_public(request):
    """Treat proxied requests as public unless the proxy is explicitly trusted.

    A TLS terminator on the Docker host makes every client look like a private
    peer. Without this check an unauthenticated management interface could be
    published by a reverse proxy even though the direct peer is loopback.
    """
    if is_public_address(client_address(request)):
        return True
    peer = request.client.host if request.client else ""
    if any(request.headers.get(name) for name in PROXY_HEADERS):
        return peer.casefold() not in trusted_proxies()
    return False


def same_origin(request):
    """Return True for same-origin writes, including TLS-terminating proxies."""
    origin = request.headers.get("origin")
    if not origin:
        return True
    allowed = {value.strip() for value in os.getenv("TRUSTED_ORIGINS", "").split(",") if value.strip()}
    if origin in allowed:
        return True
    parts = urlsplit(origin)
    host = request.headers.get("host", "")
    if parts.scheme not in {"http", "https"} or not parts.netloc:
        return False
    return parts.netloc.casefold() == host.casefold()


def security_headers(response, request):
    headers = response.headers
    headers.setdefault("X-Content-Type-Options", "nosniff")
    headers.setdefault("X-Frame-Options", "DENY")
    headers.setdefault("Referrer-Policy", "no-referrer")
    headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    headers.setdefault("X-Robots-Tag", "noindex, nofollow")
    headers.setdefault("Content-Security-Policy", "frame-ancestors 'none'; object-src 'none'; base-uri 'self'")
    forwarded = request.headers.get("x-forwarded-proto", "").split(",", 1)[0].strip().casefold()
    if request.url.scheme == "https" or forwarded == "https":
        headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    return response


class RateLimiter:
    def __init__(self, limit=None, window=60.0):
        self.limit = limit
        self.window = window
        self.lock = threading.Lock()
        self.hits = defaultdict(deque)

    def configured_limit(self):
        if self.limit is not None:
            return self.limit
        try:
            return max(0, int(os.getenv("RATE_LIMIT_WRITE_PER_MINUTE", "600")))
        except ValueError:
            return 600

    def allow(self, key):
        limit = self.configured_limit()
        if limit <= 0:
            return True, 0.0
        now = time.monotonic()
        with self.lock:
            bucket = self.hits[key]
            while bucket and bucket[0] <= now - self.window:
                bucket.popleft()
            if len(bucket) >= limit:
                return False, max(1.0, bucket[0] + self.window - now)
            bucket.append(now)
            if len(self.hits) > 4096:
                stale = [name for name, values in self.hits.items()
                         if not values or values[-1] <= now - self.window]
                for name in stale:
                    del self.hits[name]
            return True, 0.0

    def reset(self):
        with self.lock:
            self.hits.clear()


write_limiter = RateLimiter()


def reset_rate_limits():
    write_limiter.reset()
