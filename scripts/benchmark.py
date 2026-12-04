"""Reproducible synthetic benchmark for the IPTV Manager backend.

Run with the backend dependencies installed:

    python scripts/benchmark.py

The benchmark never touches the production database. It creates a temporary
SQLite workspace with synthetic IPTV-org-style rows, measures the hot read
paths, and prints median/min values for before/after comparisons.
"""
import asyncio
import json
import statistics
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend import discovery, engine, store  # noqa: E402
from backend.catalog import make_channel, stream  # noqa: E402

COUNTRIES = ["US", "MX", "GB", "DE", "FR", "BR", "AR", "JP", "IN", "AU",
             "ZA", "NG", "EG", "CA", "ES", "IT", "NL", "SE", "PL", "TR"]
CATEGORIES = ["News", "Sports", "Movies", "Kids", "Documentary"]


def build(directory, channels=20000):
    store.DATA = Path(directory)
    store.initialize()
    with store.database() as db:
        columns = {row[1] for row in db.execute("PRAGMA table_info(catalog)")}
    full = "search_name" in columns
    rows, docs, country_rows = [], {}, []
    for index in range(channels):
        country = COUNTRIES[index % len(COUNTRIES)]
        category = CATEGORIES[index % len(CATEGORIES)]
        feed = f"Bench{index:05}.{country.lower()}@SD"
        ch = make_channel(
            feed, f"Channel {index % 500} {country} {category}",
            [stream(f"https://example.org/{index}.m3u8")],
            country={"code": country, "name": country},
            feedCountry={"code": country, "name": country},
            feedCountryCodes=[country], feed="SD", category=category,
            language="eng", scope="national")
        if full:
            rows.append((feed, country, ch["name"], country, 0, 1, json.dumps(ch),
                         store.search_text(ch["name"], feed), ch["category"],
                         ch["language"], ch["scope"], ch["resolution"]))
            country_rows.append((feed, country))
        else:
            rows.append((feed, country, ch["name"], country, 0, 1, json.dumps(ch)))
        if index < 400:
            docs[feed] = ch
    with store.database() as db:
        if full:
            db.executemany("INSERT INTO catalog(id,country,name,feed_countries,feed_international,"
                           "epg_mapped,body,search_name,category,language,scope,resolution) "
                           "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)", rows)
            db.executemany("INSERT OR IGNORE INTO catalog_countries VALUES (?,?)", country_rows)
        else:
            db.executemany("INSERT INTO catalog(id,country,name,feed_countries,feed_international,"
                           "epg_mapped,body) VALUES (?,?,?,?,?,?,?)", rows)
        for feed, ch in docs.items():
            store.put(db, "channel", ch)
        store.put(db, "playlist", {"id": "bench", "name": "Bench", "updatedAt": engine.now().isoformat(),
                                   "items": [{"itemId": f"i{index}", "channelId": feed, "order": index}
                                             for index, feed in enumerate(docs)][:381]})
        store.put(db, "settings", {"countries": [{"code": c, "name": c} for c in COUNTRIES],
                                   "categories": [{"id": c, "name": c} for c in CATEGORIES],
                                   "languages": [{"code": "eng", "name": "English"}],
                                   "regions": []}, "catalog")


def timed(label, fn, repeat=5):
    times = []
    for _ in range(repeat):
        started = time.perf_counter()
        fn()
        times.append((time.perf_counter() - started) * 1000)
    print(f"{label:52s} median={statistics.median(times):8.1f} ms  min={min(times):8.1f} ms")


def guide_programmes(count=10000):
    root = engine.ET.Element("tv")
    now = engine.now()
    for index in range(count):
        feed = f"Bench{index % 500:05}.us@SD"
        if index < 500:
            engine.ET.SubElement(root, "channel", id=feed)
        start = now + engine.timedelta(minutes=index)
        stop = start + engine.timedelta(minutes=45)
        programme = engine.ET.SubElement(root, "programme", channel=feed,
                                         start=start.strftime("%Y%m%d%H%M%S %z"),
                                         stop=stop.strftime("%Y%m%d%H%M%S %z"))
        engine.ET.SubElement(programme, "title").text = f"Programme {index}"
    return engine.ET.tostring(root)


def main():
    with tempfile.TemporaryDirectory() as directory:
        build(directory)
        from backend import schedules
        from unittest.mock import patch
        mapping = engine.ET.Element("channel", site_id="key")
        now = engine.now()
        payload = timeline_bytes("Bench00000.us@SD", now)
        with store.database() as db:
            for index in range(381):
                feed = f"Bench{index:05}.{COUNTRIES[index % len(COUNTRIES)].lower()}@SD"
                schedules.save(db, "provider", feed, "key", timeline_bytes(feed, now))
        with patch("backend.schedules.mappings", return_value=[("provider", mapping)]):
            with store.database() as db:
                timed("catalog: country filter (5 countries, page 1)",
                      lambda: discovery.query(db, {"countries": ["US", "MX", "GB", "DE", "FR"]}, 0, 50))
                timed("catalog: search 'Channel 42'",
                      lambda: discovery.query(db, {"q": "Channel 42"}, 0, 50))
                timed("catalog: category filter (News)",
                      lambda: discovery.query(db, {"category": "News"}, 0, 50))
                timed("catalog: ids for 5 countries",
                      lambda: discovery.ids(db, {"countries": ["US", "MX", "GB", "DE", "FR"]}))
            from httpx import ASGITransport, AsyncClient

            from backend import api as api_module
            from backend.api import app

            def state():
                # Measure a cold projection, not the short-lived response cache.
                if hasattr(api_module, "_STATE_CACHE"):
                    api_module._STATE_CACHE = None

                async def call():
                    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
                        response = await client.get("/api/v1/state?include_activity=false")
                        assert response.status_code == 200
                        return response.json()
                asyncio.run(call())

            timed("state: 381-channel workspace with EPG", state, repeat=3)
        payload = guide_programmes()
        ids = {f"Bench{i:05}.us@SD" for i in range(500)}
        timed("xmltv: parse/select 10k programmes",
              lambda: engine.read_programmes(payload, ids, engine.now(), engine.now() + engine.timedelta(days=3)),
              repeat=3)


def timeline_bytes(feed, now):
    root = engine.ET.Element("tv")
    engine.ET.SubElement(root, "channel", id=feed)
    for hour in range(0, 72, 2):
        start = now + engine.timedelta(hours=hour)
        stop = start + engine.timedelta(hours=2)
        programme = engine.ET.SubElement(root, "programme", channel=feed,
                                         start=start.strftime("%Y%m%d%H%M%S %z"),
                                         stop=stop.strftime("%Y%m%d%H%M%S %z"))
        engine.ET.SubElement(programme, "title").text = f"Programme {hour}"
    return engine.ET.tostring(root)


if __name__ == "__main__":
    main()
