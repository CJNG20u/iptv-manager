import json
import subprocess
from time import monotonic
from urllib.parse import urljoin

from .network import FetchError, download
from .store import timestamp


def media_packets(sample, timeout):
    """Inspect bytes already downloaded through the SSRF-protected transport."""
    try:
        container = "mov" if sample[4:8] in {b"ftyp", b"styp", b"moof", b"sidx"} else "mpegts"
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-protocol_whitelist", "pipe", "-f", container,
             "-probesize", "262144", "-analyzeduration", "1000000", "-show_entries",
             "packet=stream_index", "-of", "json", "pipe:0"],
            input=sample, capture_output=True, timeout=max(0.1, min(timeout, 3)), check=False,
        )
        return result.returncode == 0 and bool(json.loads(result.stdout).get("packets"))
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return False


def probe(source, timeout=8):
    started = monotonic()
    result = dict(checkedAt=timestamp(), status="reachable")
    url = source["url"]
    if not url.startswith(("http://", "https://")):
        return {**result, "status": "unsupported"}
    try:
        for _ in range(4):
            remaining = timeout - (monotonic() - started)
            if remaining <= 0:
                raise TimeoutError
            data = download(url, 262144, timeout=remaining, prefix=True)
            if not data.startswith(b"#EXTM3U"):
                if len(data) >= 188 * 4 and all(data[i * 188] == 0x47 for i in range(4)):
                    if media_packets(data, timeout - (monotonic() - started)):
                        result["status"] = "verified"
                elif data[4:8] in {b"ftyp", b"styp", b"moof", b"sidx"}:
                    # A playable fragmented MP4 needs real packets, not just an
                    # HTTP 200 response.
                    result["status"] = ("verified" if media_packets(
                        data, timeout - (monotonic() - started)) else "reachable")
                elif b"<MPD" in data[:1024]:
                    result["status"] = "reachable"
                else:
                    result["status"] = "unsupported"
                break
            lines = data.decode(errors="replace").splitlines()
            if any(line.startswith("#EXT-X-KEY:") and "METHOD=NONE" not in line for line in lines):
                break
            if not any(line.startswith(("#EXT-X-STREAM-INF:", "#EXTINF:")) for line in lines):
                result["status"] = "unsupported"
                break
            location = next((line for line in lines[1:] if line.strip() and not line.startswith("#")), None)
            if not location:
                break
            url = urljoin(url, location)
        result["latencyMs"] = round((monotonic() - started) * 1000)
    except TimeoutError:
        result.update(status="timeout", errorMessage="Stream check timed out")
    except FetchError as exc:
        result.update(status="authentication_required" if exc.status in {401, 403} else "unavailable",
                      errorMessage=str(exc))
    except (OSError, ValueError):
        result.update(status="unavailable", errorMessage="Media source could not be read")
    return result
