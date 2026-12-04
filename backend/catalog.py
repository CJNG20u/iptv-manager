import hashlib
import json
from collections import defaultdict
from datetime import datetime
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .network import download
from .store import database, put, timestamp

BASE = "https://iptv-org.github.io/api/"
RESOLUTIONS = {"4K", "1080p", "720p", "576i", "480p"}


def stream(url, label=None, quality=None, options=None):
    path = urlsplit(url).path.lower()
    format = ("HLS" if path.endswith(".m3u8") else "DASH" if path.endswith(".mpd")
              else "MP4" if path.endswith(".mp4") else "MPEG-TS")
    return dict(id=hashlib.sha256(url.encode()).hexdigest()[:24], url=url,
                label=label or "Source stream", format=format, resolution=resolution(quality),
                codec="Unknown", status="not_tested", options=options or [])


def resolution(value):
    return value if value in RESOLUTIONS else "Unknown"


def make_channel(cid, name, sources, **metadata):
    country = metadata.get("country", {})
    timezone = metadata.get("timezone", "UTC")
    try:
        offset = datetime.now(ZoneInfo(timezone)).utcoffset().total_seconds() / 3600
    except ZoneInfoNotFoundError:
        timezone, offset = "UTC", 0
    return dict(id=cid, name=name, logoText=name[:3].upper(), logoAccent="#818cf8", logoBg="#1e293b",
                logoUrl=metadata.get("logo"), countryCode=country.get("code", ""),
                countryName=country.get("name", "Unknown"), countryFlag=country.get("flag", ""),
                category=metadata.get("category", "General"), language=metadata.get("language", ""),
                scope=metadata.get("scope", "unknown"), feed=dict(feedId=cid, feedName=metadata.get("feed", ""),
                regionLabel=metadata.get("feed", ""), timezone=timezone, timezoneOffsetHours=offset,
                isPrimary=metadata.get("primary", True)), resolution=sources[0]["resolution"] if sources else "Unknown",
                streamStatus="not_tested", epgStatus="not_tested", selectedStreamId=sources[0]["id"] if sources else "",
                streams=sources, selectedEpgProviderId=None, epgProviders=[], xmltvChannelId=cid,
                scheduleDurationHours=0, provenance="verified_backend")


def refresh():
    data = {name: json.loads(download(f"{BASE}{name}.json"))
            for name in ("channels", "feeds", "streams", "categories", "countries", "languages", "logos")}
    countries = {row["code"]: row for row in data["countries"]}
    languages = {row["code"]: row["name"] for row in data["languages"]}
    categories = {row["id"]: row["name"] for row in data["categories"]}
    channels = {row["id"]: row for row in data["channels"]}
    logos = {(row["channel"], row["feed"]): row["url"] for row in data["logos"] if row["in_use"]}
    streams = defaultdict(dict)
    for row in data["streams"]:
        if not row["channel"] or not row["feed"] or urlsplit(row["url"]).scheme not in {"http", "https"}:
            continue
        options = [f"#EXTVLCOPT:http-{key}={row[field]}" for key, field in
                   (("user-agent", "user_agent"), ("referrer", "referrer")) if row[field]]
        streams[row["channel"], row["feed"]][row["url"]] = stream(
            row["url"], row["title"], row["quality"], options)
    rows = []
    for feed in data["feeds"]:
        cid, fid = feed["channel"], feed["id"]
        item = channels.get(cid)
        if not item or item["is_nsfw"]:
            continue
        code = item["country"]
        value = make_channel(f"{cid}@{fid}", item["name"], list(streams[cid, fid].values()),
                             country=countries.get(code, {"code": code}), feed=feed["name"],
                             timezone=next(iter(feed["timezones"]), "UTC"),
                             language=", ".join(languages.get(code, code) for code in feed["languages"]),
                             category=next((categories[c] for c in item["categories"] if c in categories), "General"),
                             scope="national" if f"c/{code}" in feed["broadcast_area"] else
                             "local" if any(a.startswith(("s/", "ct/")) for a in feed["broadcast_area"]) else "unknown",
                             logo=logos.get((cid, fid), logos.get((cid, None))), primary=feed["is_main"])
        value["categories"] = [categories[c] for c in item["categories"] if c in categories]
        rows.append((value["id"], code, value["name"], json.dumps(value)))
    with database() as db:
        db.execute("DELETE FROM catalog")
        db.executemany("INSERT INTO catalog VALUES (?,?,?,?)", rows)
        put(db, "settings", {"refreshed": timestamp(), "countries": data["countries"],
                            "categories": data["categories"], "languages": data["languages"]}, "catalog")
    return len(rows)
