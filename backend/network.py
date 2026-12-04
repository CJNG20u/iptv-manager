"""Bounded HTTP reads with DNS checks and address pinning on every redirect."""
import http.client
import ipaddress
import os
import socket
import ssl
from time import monotonic
from urllib.parse import urljoin, urlsplit


class FetchError(ValueError):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


def endpoint(url, *, public_only=False):
    try:
        parts = urlsplit(url)
        port = parts.port or (443 if parts.scheme == "https" else 80)
        if (parts.scheme not in {"http", "https"} or not parts.hostname
                or parts.username is not None or any(c.isspace() or ord(c) < 32 for c in url)):
            raise ValueError
        allowed = os.getenv("PRIVATE_SOURCE_HOSTS", "").casefold().split(",")
        addresses = socket.getaddrinfo(parts.hostname, port, type=socket.SOCK_STREAM)
        for entry in addresses:
            ip = ipaddress.ip_address(entry[4][0])
            if ip.version == 6 and ip.ipv4_mapped:
                ip = ip.ipv4_mapped
            if (ip.is_multicast or ip.is_unspecified or ip.is_link_local
                    or (not ip.is_global and (public_only or parts.hostname.casefold() not in allowed))):
                raise FetchError("Source resolves to a blocked address")
        return parts, port, addresses[0][4][0]
    except FetchError:
        raise
    except (ValueError, OSError, IndexError):
        raise FetchError("Invalid or unresolved HTTP source") from None


def download(url, limit=16 * 1024 * 1024, *, timeout=15, prefix=False):
    deadline = monotonic() + timeout
    for _ in range(5):
        parts, port, address = endpoint(url)
        remaining = deadline - monotonic()
        if remaining <= 0:
            raise TimeoutError
        cls = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
        conn = cls(parts.hostname, port, timeout=remaining)
        conn._create_connection = lambda _, timeout, source: socket.create_connection((address, port), timeout)
        try:
            path = parts.path or "/"
            if parts.query:
                path += "?" + parts.query
            conn.request("GET", path, headers={"User-Agent": "Free-IPTV-EPG-Manager/0.1"})
            response = conn.getresponse()
            if response.status in {301, 302, 303, 307, 308}:
                location = response.getheader("Location")
                if not location:
                    raise FetchError("Invalid source redirect")
                url = urljoin(url, location)
                continue
            if response.status not in {200, 206}:
                raise FetchError(f"Source returned HTTP {response.status}", response.status)
            data = bytearray()
            while len(data) <= limit:
                if monotonic() >= deadline:
                    raise TimeoutError
                chunk = response.read1(min(65536, limit + int(not prefix) - len(data)))
                if not chunk:
                    break
                data.extend(chunk)
            if len(data) > limit:
                raise FetchError("Source exceeds the download limit")
            return bytes(data)
        finally:
            conn.close()
    raise FetchError("Too many source redirects")


def download_file(url, output, *, limit, timeout, validators=None):
    """Stream a complete response into a caller-owned file, pinning each redirect."""
    deadline = monotonic() + timeout
    for _ in range(5):
        parts, port, address = endpoint(url, public_only=True)
        remaining = deadline - monotonic()
        if remaining <= 0:
            raise TimeoutError("XMLTV download timed out")
        cls = http.client.HTTPSConnection if parts.scheme == "https" else http.client.HTTPConnection
        conn = cls(parts.hostname, port, timeout=min(remaining, 15))
        conn._create_connection = lambda _, timeout, source: socket.create_connection((address, port), timeout)
        try:
            path = (parts.path or "/") + (f"?{parts.query}" if parts.query else "")
            request_headers = {"User-Agent": "Free-IPTV-EPG-Manager/0.1", "Accept-Encoding": "gzip"}
            request_headers.update(validators or {})
            conn.request("GET", path, headers=request_headers)
            response = conn.getresponse()
            if response.status in {301, 302, 303, 307, 308}:
                location = response.getheader("Location")
                if not location:
                    raise FetchError("Invalid source redirect")
                url = urljoin(url, location)
                continue
            headers = {name: response.getheader(name) for name in ("ETag", "Last-Modified")}
            if response.status == 304:
                return 304, 0, headers
            if response.status != 200:
                raise FetchError(f"Source returned HTTP {response.status}", response.status)
            length = response.getheader("Content-Length")
            if length and length.isdecimal() and int(length) > limit:
                raise FetchError("Source exceeds the download limit")
            size = 0
            while True:
                if monotonic() >= deadline:
                    raise TimeoutError("XMLTV download timed out")
                chunk = response.read1(min(65536, limit - size + 1))
                if not chunk:
                    if length and length.isdecimal() and size != int(length):
                        raise FetchError("Incomplete XMLTV download")
                    return 200, size, headers
                size += len(chunk)
                if size > limit:
                    raise FetchError("Source exceeds the download limit")
                output.write(chunk)
        finally:
            conn.close()
    raise FetchError("Too many source redirects")
