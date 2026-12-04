"""Build a realistic database with the *main* (pre-upgrade) schema.

This script is intentionally version-agnostic in the data it writes. To create
the release-validation fixture, run it from a worktree checked out at the main
branch revision (74e63c0):

    PYTHONPATH=/path/to/main-worktree DATA_DIR=/tmp/fixture \
        python scripts/build_main_upgrade_fixture.py /tmp/main.sqlite3

The committed fixture under tests/fixtures/ is a copy of that output.
"""
import json
import os
import sqlite3
import sys
from datetime import timedelta
from pathlib import Path

DATA = Path(os.environ["DATA_DIR"])
DATA.mkdir(parents=True, exist_ok=True)

from backend import engine, jobs, schedules, store  # noqa: E402
from backend.catalog import make_channel, stream  # noqa: E402

COUNTRIES = [
    ("US", "United States", "🇺🇸"), ("MX", "Mexico", "🇲🇽"), ("CA", "Canada", "🇨🇦"),
    ("GB", "United Kingdom", "🇬🇧"), ("DE", "Germany", "🇩🇪"), ("FR", "France", "🇫🇷"),
    ("BR", "Brazil", "🇧🇷"), ("AR", "Argentina", "🇦🇷"), ("JP", "Japan", "🇯🇵"),
    ("IN", "India", "🇮🇳"), ("AU", "Australia", "🇦🇺"), ("ZA", "South Africa", "🇿🇦"),
    ("NG", "Nigeria", "🇳🇬"), ("EG", "Egypt", "🇪🇬"), ("ES", "Spain", "🇪🇸"),
    ("IT", "Italy", "🇮🇹"), ("NL", "Netherlands", "🇳🇱"), ("SE", "Sweden", "🇸🇪"),
    ("PL", "Poland", "🇵🇱"), ("TR", "Turkey", "🇹🇷"),
]
CATEGORIES = ["News", "Sports", "Movies", "Kids", "Documentary", "Music"]
NAMES = ["Actualité", "Nachrichten", "Noticias", "ニュース", "समाचार", "Nouvelles",
         "Zürich TV", "Αθήνα", "Москва", "القاهرة"]
CUSTOM_URL = "https://epg.example.org/worldwide.xml"
UPLOAD_URL = "upload:release-fixture"


def guide(feed, title, now):
    root = engine.ET.Element("tv")
    engine.ET.SubElement(root, "channel", id=feed)
    for hour in range(0, 72, 2):
        start = now + timedelta(hours=hour)
        stop = start + timedelta(hours=2)
        programme = engine.ET.SubElement(root, "programme", channel=feed,
                                         start=start.strftime("%Y%m%d%H%M%S %z"),
                                         stop=stop.strftime("%Y%m%d%H%M%S %z"))
        engine.ET.SubElement(programme, "title").text = f"{title} {hour:02d}"
        engine.ET.SubElement(programme, "desc").text = "Synthetic release fixture programme"
    return engine.ET.tostring(root)


def main():
    output = Path(sys.argv[1])
    store.initialize()
    now = engine.now()
    feeds = []
    with store.database() as db:
        for index in range(430):
            code, country_name, flag = COUNTRIES[index % len(COUNTRIES)]
            category = CATEGORIES[index % len(CATEGORIES)]
            feed = f"Fixture{index:03}.{code.lower()}@SD"
            name = f"{NAMES[index % len(NAMES)]} {index:03}"
            status = ("verified" if index % 3 else
                      "unavailable" if index % 7 == 0 else "not_tested")
            sources = [stream(f"https://stream.example.org/{index}/main.m3u8", "Main", "720p")]
            if index % 2:
                sources.append(stream(f"https://stream.example.org/{index}/backup.m3u8", "Backup", "1080p"))
            ch = make_channel(feed, name, sources,
                              country={"code": code, "name": country_name, "flag": flag},
                              feedCountry={"code": code, "name": country_name, "flag": flag},
                              feedCountryCodes=[code], feed="SD", category=category,
                              language="eng,spa" if index % 2 else "eng", scope="national",
                              logo=f"https://logos.example.org/{index}.png")
            ch["streamStatus"] = status
            ch["lastValidatedAt"] = (now - timedelta(hours=index % 12)).isoformat()
            for source in ch["streams"]:
                source["status"] = status
                source["lastCheckedAt"] = ch["lastValidatedAt"]
            if index % 4 == 0:
                url = CUSTOM_URL if index % 8 == 0 else UPLOAD_URL
                key = f"fixture-{index}"
                ch["epgOverride"] = {
                    "providerId": "custom", "providerChannelId": key, "exactXmltvId": key,
                    "selectedSuggestionId": schedules.identity("custom", key, feed, url),
                    "customXmltvUrl": url, "approved": True, "locked": True,
                    "scheduleAvailable": True, "matchStatus": "exact_match", "lastUpdatedAt": now.isoformat(),
                }
                schedules.save(db, "custom", feed, key, guide(feed, name, now), url)
                store.put(db, "epg_verified_alias", {
                    "id": feed, "feedId": feed, "providerId": "custom", "providerChannelId": key,
                    "verifiedAt": now.isoformat()})
            db.execute("INSERT INTO catalog(id,country,name,feed_countries,feed_international,"
                       "epg_mapped,body) VALUES(?,?,?,?,?,?,?)",
                       (feed, code, name, code, 0, int(index % 4 == 0), json.dumps(ch)))
            if index % 3 != 2:
                store.put(db, "channel", ch)
            feeds.append((feed, ch))

        def item(index, feed, preferred="", **extra):
            return {"itemId": f"item-{index:04}", "channelId": feed, "order": index,
                    "publishedId": feed, "enabled": index % 37 != 0,
                    "preferredStreamId": preferred, **extra}

        primary_items = []
        for index, (feed, ch) in enumerate(feeds[:381]):
            extra = {}
            if index % 11 == 0:
                key = f"fixture-{index}"
                extra["epgOverride"] = {
                    "providerId": "custom", "providerChannelId": key, "exactXmltvId": key,
                    "selectedSuggestionId": schedules.identity("custom", key, feed, CUSTOM_URL),
                    "customXmltvUrl": CUSTOM_URL, "approved": True, "locked": True,
                    "scheduleAvailable": True, "matchStatus": "exact_match",
                }
            if index % 13 == 0:
                extra["followVerifiedFeedEpg"] = True
            primary_items.append(item(index, feed, ch["selectedStreamId"], **extra))
        primary = {
            "id": "release-primary", "name": "Release 381", "description": "Existing production playlist",
            "slug": "release-381", "coverAccent": "#6366f1", "iconName": "tv",
            "epgMatchingMode": "automatic", "organizationMode": "country_category_hierarchy",
            "items": primary_items, "folders": [],
            "createdAt": (now - timedelta(days=400)).isoformat(),
            "updatedAt": (now - timedelta(minutes=5)).isoformat(),
            "provenance": "verified_backend",
        }
        secondary = {
            "id": "release-secondary", "name": "Regional Favorites", "description": "Second playlist",
            "slug": "release-regional", "coverAccent": "#22c55e", "iconName": "globe",
            "epgMatchingMode": "automatic", "organizationMode": "country_category_hierarchy",
            "items": [item(1000 + index, feed, ch["selectedStreamId"], organization="folder",
                           folderId="favorites" if index % 2 else "news")
                      for index, (feed, ch) in enumerate(feeds[381:421])],
            "folders": [{"id": "favorites", "name": "Favorites", "parentId": None},
                        {"id": "news", "name": "News", "parentId": None}],
            "createdAt": (now - timedelta(days=200)).isoformat(),
            "updatedAt": (now - timedelta(minutes=10)).isoformat(),
            "provenance": "verified_backend",
        }
        store.put(db, "playlist", primary)
        store.put(db, "playlist", secondary)

        guide_payload = guide("release-guide", "Release", now)
        import gzip
        gz = gzip.compress(guide_payload, mtime=0)
        m3u = ("#EXTM3U\n#EXTINF:-1 tvg-id=\"Fixture000.us@SD\" group-title=\"United States / News\","
               "Fixture 000\nhttps://stream.example.org/0/main.m3u8\n")
        for version in (1, 2):
            health = {"coverage": {"channels": 381, "covered": 360 + version, "current": 300,
                                   "upcoming": 320, "allDates": 350, "programmes": 9000,
                                   "workingStreams": 250, "mapped": 380, "cached": 0, "fresh": 381},
                      "providerFailures": [], "measuredAt": (now - timedelta(hours=version)).isoformat(),
                      "compressedGuideBytes": len(gz)}
            snapshot = {"versionId": str(version), "versionNumber": version,
                        "createdAt": (now - timedelta(days=version)).isoformat(),
                        "channelCount": 381, "epgCoveragePct": 94.0 + version,
                        "workingStreams": 250, "note": "Fixture release",
                        "itemSnapshot": primary["items"]}
            db.execute("INSERT INTO releases VALUES (?,?,?,?,?)",
                       ("dep-primary", version, m3u, gz, json.dumps(health)))
            if version == 1:
                versions = [snapshot]
            else:
                versions = [snapshot, *versions]
        secondary_health = {"coverage": {"channels": 40, "covered": 30, "current": 22,
                                         "upcoming": 25, "allDates": 28, "programmes": 600,
                                         "workingStreams": 30, "mapped": 38, "cached": 0, "fresh": 40},
                            "providerFailures": [], "measuredAt": now.isoformat(),
                            "compressedGuideBytes": len(gz)}
        db.execute("INSERT INTO releases VALUES (?,?,?,?,?)",
                   ("dep-secondary", 1, m3u, gz, json.dumps(secondary_health)))
        deployment_primary = {
            "id": "dep-primary", "playlistId": "release-primary", "name": "Release 381",
            "slug": "release-381", "status": "active", "accessToken": "release-token-fixture",
            "accessTokenEnabled": True, "autoStreamUpdates": True, "autoEpgUpdates": True,
            "refreshIntervalHours": 12, "epgDurationDays": 3, "currentVersion": 2,
            "channelCount": 381, "workingStreams": 250, "epgCoveragePct": 96.0,
            "lastRefreshedAt": (now - timedelta(hours=1)).isoformat(),
            "nextScheduledRefreshAt": (now + timedelta(hours=11)).isoformat(),
            "createdAt": (now - timedelta(days=365)).isoformat(),
            "updatedAt": (now - timedelta(hours=1)).isoformat(),
            "versions": versions, "provenance": "verified_backend",
        }
        deployment_secondary = {
            "id": "dep-secondary", "playlistId": "release-secondary", "name": "Regional",
            "slug": "release-regional", "status": "paused", "accessToken": "secondary-token",
            "accessTokenEnabled": False, "autoStreamUpdates": False, "autoEpgUpdates": True,
            "refreshIntervalHours": 6, "epgDurationDays": 1, "currentVersion": 1,
            "channelCount": 40, "workingStreams": 30, "epgCoveragePct": 75.0,
            "lastRefreshedAt": (now - timedelta(days=3)).isoformat(),
            "nextScheduledRefreshAt": (now + timedelta(hours=6)).isoformat(),
            "createdAt": (now - timedelta(days=100)).isoformat(),
            "updatedAt": (now - timedelta(days=3)).isoformat(),
            "versions": [{"versionId": "1", "versionNumber": 1,
                          "createdAt": (now - timedelta(days=3)).isoformat(),
                          "channelCount": 40, "epgCoveragePct": 75.0, "workingStreams": 30,
                          "note": "Fixture secondary", "itemSnapshot": secondary["items"]}],
            "provenance": "verified_backend",
        }
        store.put(db, "deployment", deployment_primary)
        store.put(db, "deployment", deployment_secondary)

        # Completed, failed, cancelled, queued and interrupted (running) jobs.
        for kind, title, status, summary in (
                ("catalog_refresh", "Refresh IPTV-org catalogs", "completed", "Indexed 430 feeds"),
                ("deployment_refresh", "Publish playlist", "completed", "Published version 2"),
                ("stream_validation", "Validate streams", "failed", "TimeoutError"),
                ("epg_retrieval", "Retrieve EPG", "cancelled", None),
                ("channel_discovery", "Worldwide discovery", "queued", None),
                ("deployment_refresh", "Scheduled playlist refresh", "running", None)):
            job = jobs.enqueue(db, kind, title, {"id": "dep-primary"} if kind == "deployment_refresh" else {})
            patch = {"status": status, "progress": 100 if status in {"completed", "failed", "cancelled"} else 35,
                     "processedItems": 381 if status == "completed" else 120,
                     "totalItems": 381}
            if summary:
                patch["summary"] = summary
            if status in {"completed", "failed", "cancelled"}:
                patch["completedAt"] = (now - timedelta(minutes=20)).isoformat()
            jobs.update(db, job, **patch)
        discovery = {
            "id": "discovery-fixture", "kind": "channel_discovery", "title": "Worldwide discovery",
            "state": "paused", "scope": {"filters": {"countries": ["US", "MX", "DE"]}, "total": 430},
            "eligibleIds": [feed for feed, _ in feeds[:200]], "batchSize": 50,
            "currentIndex": 100, "results": {feed: {
                "id": feed, "name": ch["name"], "countryCode": ch["countryCode"],
                "countryFlag": ch["countryFlag"], "category": ch["category"],
                "streamStatus": ch["streamStatus"], "streamVerified": ch["streamStatus"] == "verified",
                "epgStatus": "verified" if index % 4 == 0 else "potential",
                "epgVerified": index % 4 == 0, "bothVerified": index % 4 == 0 and index % 3 != 0,
                "cached": False, "provider": "", "checkedAt": now.isoformat()}
                for index, (feed, ch) in enumerate(feeds[:100])},
            "provider": "fixture", "batchDurations": [1200, 1500],
            "startedAt": (now - timedelta(hours=2)).isoformat(),
            "updatedAt": (now - timedelta(hours=1)).isoformat(),
            "createdAt": (now - timedelta(hours=2)).isoformat(), "jobId": "fixture-job",
        }
        store.put(db, "discovery", discovery)
        store.put(db, "provider_failure", {"id": "provider.example", "count": 2,
                                           "retry": (now + timedelta(minutes=30)).isoformat()})
        store.put(db, "settings", {"theme": "system", "serverBaseUrl": "https://iptv.example.org",
                                   "streamValidationTimeoutSec": 8, "concurrentValidationLimit": 2,
                                   "includeInternationalFeeds": True}, "user")
        store.put(db, "settings", {
            "refreshed": (now - timedelta(hours=2)).isoformat(),
            "countries": [{"code": c, "name": n, "flag": f} for c, n, f in COUNTRIES],
            "categories": [{"id": c.lower(), "name": c} for c in CATEGORIES],
            "languages": [{"code": "eng", "name": "English"}, {"code": "spa", "name": "Spanish"}],
            "regions": [{"code": "EU", "name": "Europe"}, {"code": "AMER", "name": "Americas"}],
            "schemaVersion": 4}, "catalog")
    source = sqlite3.connect(DATA / "manager.sqlite3")
    target = sqlite3.connect(output)
    try:
        source.backup(target)
    finally:
        target.close()
        source.close()
    print(f"wrote {output} ({output.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
