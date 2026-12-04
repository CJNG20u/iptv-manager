import hashlib
import json
from collections import defaultdict
from datetime import datetime
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .network import download
from .store import database, put, search_text, timestamp
from . import cancellation, discovery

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


def broadcast_countries(areas, valid):
    """Extract country codes from IPTV-org broadcast areas.

    ``c/XX`` is a national area, ``s/XX-...`` a subdivision and
    ``ct/XX...`` a cable/satellite territory. Region-only ``r/...``
    entries are international and deliberately do not identify a country.
    """
    codes = []
    for area in areas:
        if area.startswith("c/"):
            code = area[2:]
        elif area.startswith(("s/", "ct/")):
            code = area.split("/", 1)[1].split("-", 1)[0][:2]
        else:
            continue
        if code in valid and code not in codes:
            codes.append(code)
    return codes


def make_channel(cid, name, sources, **metadata):
    country = metadata.get("country", {})
    feed_country = metadata.get("feedCountry")
    if feed_country is None:
        feed_country = country
    if "feedCountryCodes" in metadata:
        feed_codes = metadata.get("feedCountryCodes") or []
    else:
        feed_codes = [feed_country.get("code")] if feed_country.get("code") else []
    timezone = metadata.get("timezone", "UTC")
    try:
        offset = datetime.now(ZoneInfo(timezone)).utcoffset().total_seconds() / 3600
    except ZoneInfoNotFoundError:
        timezone, offset = "UTC", 0
    return dict(id=cid, name=name, logoText=name[:3].upper(), logoAccent="#818cf8", logoBg="#1e293b",
                logoUrl=metadata.get("logo"), countryCode=country.get("code", ""),
                countryName=country.get("name", "Unknown"), countryFlag=country.get("flag", ""),
                category=metadata.get("category", "General"), language=metadata.get("language", ""),
                scope=metadata.get("scope", "unknown"), feed=dict(
                    feedId=cid, feedName=metadata.get("feed", ""), regionLabel=metadata.get("feed", ""),
                    countryCode=feed_country.get("code", ""), countryName=feed_country.get("name", "Unknown"),
                    countryFlag=feed_country.get("flag", ""), countryCodes=feed_codes,
                    regionCodes=metadata.get("feedRegions", []),
                    broadcastArea=metadata.get("feedBroadcastArea", []),
                    isInternational=bool(metadata.get("feedInternational", not feed_codes)),
                    timezone=timezone, timezoneOffsetHours=offset,
                    isPrimary=metadata.get("primary", True)), resolution=sources[0]["resolution"] if sources else "Unknown",
                streamStatus="not_tested", epgStatus="not_tested", selectedStreamId=sources[0]["id"] if sources else "",
                streams=sources, selectedEpgProviderId=None, epgProviders=[], xmltvChannelId=cid,
                scheduleDurationHours=0, provenance="verified_backend")


def refresh(cancelled=None):
    data = {}
    for name in ("channels", "feeds", "streams", "categories", "countries", "languages", "logos", "regions"):
        cancellation.check(cancelled)
        data[name] = json.loads(download(f"{BASE}{name}.json"))
    cancellation.check(cancelled)
    countries = {row["code"]: row for row in data["countries"]}
    languages = {row["code"]: row["name"] for row in data["languages"]}
    categories = {row["id"]: row["name"] for row in data["categories"]}
    regions = {row["code"]: row["name"] for row in data["regions"]}
    channels = {row["id"]: row for row in data["channels"]}
    logos = {(row["channel"], row["feed"]): row["url"] for row in data["logos"] if row["in_use"]}
    mapped = discovery.potential_feed_ids()
    streams = defaultdict(dict)
    country_rows, region_rows = [], []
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
        areas = feed.get("broadcast_area", [])
        feed_codes = broadcast_countries(areas, countries)
        primary = code if code in feed_codes else feed_codes[0] if feed_codes else ""
        feed_country = countries.get(primary, {"code": "", "name": "International"})
        feed_regions = [regions.get(area[2:], area[2:]) for area in areas if area.startswith("r/")]
        value = make_channel(f"{cid}@{fid}", item["name"], list(streams[cid, fid].values()),
                             country=countries.get(code, {"code": code}), feed=feed["name"],
                             feedCountry=feed_country, feedCountryCodes=feed_codes,
                             feedRegions=feed_regions, feedBroadcastArea=areas,
                             feedInternational=not feed_codes,
                             timezone=next(iter(feed["timezones"]), "UTC"),
                             language=", ".join(languages.get(code, code) for code in feed["languages"]),
                             category=next((categories[c] for c in item["categories"] if c in categories), "General"),
                             scope="national" if f"c/{code}" in areas else
                             "local" if any(a.startswith(("s/", "ct/")) for a in areas) else "unknown",
                             logo=logos.get((cid, fid), logos.get((cid, None))), primary=feed["is_main"])
        value["categories"] = [categories[c] for c in item["categories"] if c in categories]
        rows.append((value["id"], code, value["name"], ",".join(feed_codes),
                      int(not feed_codes), int(value["id"] in mapped), json.dumps(value),
                      search_text(value["name"], value["id"]), value["category"],
                      value["language"], value["scope"], value["resolution"]))
        country_rows.extend((value["id"], code) for code in feed_codes)
        region_rows.extend((value["id"], area[2:]) for area in areas if area.startswith("r/"))
    cancellation.check(cancelled)
    with database() as db:
        db.execute("DELETE FROM catalog")
        db.execute("DELETE FROM catalog_countries")
        db.execute("DELETE FROM catalog_regions")
        db.executemany("INSERT INTO catalog "
                       "(id,country,name,feed_countries,feed_international,epg_mapped,body,"
                       "search_name,category,language,scope,resolution) "
                       "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", rows)
        db.executemany("INSERT OR IGNORE INTO catalog_countries VALUES (?,?)", country_rows)
        db.executemany("INSERT OR IGNORE INTO catalog_regions VALUES (?,?)", region_rows)
        put(db, "settings", {"refreshed": timestamp(), "countries": data["countries"],
                            "categories": data["categories"], "languages": data["languages"],
                            "regions": data["regions"], "schemaVersion": 4}, "catalog")
    return len(rows)
