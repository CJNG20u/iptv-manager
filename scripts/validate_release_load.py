"""Release load and concurrency validation.

Builds a synthetic 20,000-feed catalog and a 520-channel playlist, then exercises
catalog reads, concurrent API reads/writes, background discovery scope, stream
validation, deployment publication and worker recovery. It never touches /data.

    python scripts/validate_release_load.py
"""
import asyncio
import gc
import json
import statistics
import sys
import tempfile
import time
import tracemalloc
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend import discovery, engine, jobs, schedules, store  # noqa: E402
from backend.catalog import make_channel, stream  # noqa: E402

COUNTRIES = ["US", "MX", "GB", "DE", "FR", "BR", "AR", "JP", "IN", "AU",
             "ZA", "NG", "EG", "CA", "ES", "IT", "NL", "SE", "PL", "TR"]
CATEGORIES = ["News", "Sports", "Movies", "Kids", "Documentary"]
PLAYLIST_SIZE = 520


def build(directory, channels=20000):
    store.DATA = Path(directory)
    store.initialize()
    rows, docs, feed_ids = [], {}, []
    for index in range(channels):
        country = COUNTRIES[index % len(COUNTRIES)]
        category = CATEGORIES[index % len(CATEGORIES)]
        feed = f"Load{index:05}.{country.lower()}@SD"
        ch = make_channel(
            feed, f"Load Channel {index % 700} {country} {category}",
            [stream(f"https://example.org/{index}.m3u8")],
            country={"code": country, "name": country},
            feedCountry={"code": country, "name": country},
            feedCountryCodes=[country], feed="SD", category=category,
            language="eng", scope="national")
        ch["streamStatus"] = "verified"
        ch["streams"][0]["status"] = "verified"
        ch["streams"][0]["lastCheckedAt"] = engine.now().isoformat()
        rows.append((feed, country, ch["name"], country, 0, 1, json.dumps(ch)))
        if index < PLAYLIST_SIZE:
            docs[feed] = ch
            feed_ids.append(feed)
    with store.database() as db:
        db.executemany("INSERT INTO catalog(id,country,name,feed_countries,feed_international,"
                       "epg_mapped,body) VALUES (?,?,?,?,?,?,?)", rows)
        for feed, ch in docs.items():
            store.put(db, "channel", ch)
        store.put(db, "playlist", {
            "id": "load-playlist", "name": "Load 520", "updatedAt": engine.now().isoformat(),
            "items": [{"itemId": f"i{index}", "channelId": feed, "order": index,
                       "publishedId": feed, "preferredStreamId": docs[feed]["selectedStreamId"]}
                      for index, feed in enumerate(feed_ids)]})
        store.put(db, "deployment", {
            "id": "load-deployment", "playlistId": "load-playlist", "name": "Load",
            "slug": "load", "status": "active", "accessToken": "load-token",
            "accessTokenEnabled": True, "autoStreamUpdates": False, "autoEpgUpdates": False,
            "refreshIntervalHours": 12, "epgDurationDays": 3, "currentVersion": 0,
            "versions": [], "channelCount": 0, "workingStreams": 0, "epgCoveragePct": 0,
            "lastRefreshedAt": "", "nextScheduledRefreshAt": engine.now().isoformat(),
            "createdAt": engine.now().isoformat(), "updatedAt": engine.now().isoformat()})
        store.put(db, "settings", {"countries": [{"code": c, "name": c} for c in COUNTRIES],
                                   "categories": [{"id": c, "name": c} for c in CATEGORIES],
                                   "languages": [{"code": "eng", "name": "English"}],
                                   "regions": []}, "catalog")
    # Give every playlist channel a verified custom schedule so publication and
    # the workspace state exercise real matching and XMLTV serialization.
    now = engine.now()
    payloads = {}
    for index, feed in enumerate(feed_ids):
        key = f"load-{index}"
        root = engine.ET.Element("tv")
        engine.ET.SubElement(root, "channel", id=feed)
        for hour in range(0, 72, 2):
            start = now + timedelta(hours=hour)
            stop = start + timedelta(hours=2)
            programme = engine.ET.SubElement(root, "programme", channel=feed,
                                             start=start.strftime("%Y%m%d%H%M%S %z"),
                                             stop=stop.strftime("%Y%m%d%H%M%S %z"))
            engine.ET.SubElement(programme, "title").text = f"Programme {hour}"
        payloads[feed] = engine.ET.tostring(root)
    with store.database() as db:
        for index, feed in enumerate(feed_ids):
            key = f"load-{index}"
            url = f"https://epg.example.org/{index}.xml"
            schedules.save(db, "custom", feed, key, payloads[feed], url)
            ch = docs[feed]
            ch["epgOverride"] = {
                "providerId": "custom", "providerChannelId": key, "exactXmltvId": key,
                "selectedSuggestionId": schedules.identity("custom", key, feed, url),
                "customXmltvUrl": url, "approved": True, "locked": True,
                "scheduleAvailable": True, "matchStatus": "exact_match"}
            store.put(db, "channel", ch)
    return feed_ids


def timed(label, fn, repeat=3):
    values = []
    for _ in range(repeat):
        started = time.perf_counter()
        result = fn()
        values.append((time.perf_counter() - started) * 1000)
    print(f"{label:52s} median={statistics.median(values):8.1f} ms  max={max(values):8.1f} ms")
    return result


def state_request(client):
    async def call():
        response = await client.get("/api/v1/state?include_activity=false")
        assert response.status_code == 200, response.text
        return response.json()
    return asyncio.run(call())


def main():
    with tempfile.TemporaryDirectory() as directory:
        feed_ids = build(directory)
        from httpx import ASGITransport, AsyncClient
        from backend.api import app

        with store.database() as db:
            timed("catalog: country filter (5 countries)", lambda: discovery.query(
                db, {"countries": ["US", "MX", "GB", "DE", "FR"]}, 0, 50))
            timed("catalog: category filter (News)", lambda: discovery.query(
                db, {"category": "News"}, 0, 50))
            timed("catalog: no country restriction", lambda: discovery.query(
                db, {}, 0, 50))

        async def api_reads():
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
                await client.get("/api/v1/state?include_activity=false")  # warm caches
                started = time.perf_counter()
                responses = await asyncio.gather(*[
                    client.get("/api/v1/state?include_activity=false") for _ in range(10)])
                elapsed = (time.perf_counter() - started) * 1000
                errors = sum(1 for response in responses if response.status_code != 200)
                print(f"{'concurrent API: 10 parallel /state':52s} wall={elapsed:8.1f} ms  errors={errors}")
                started = time.perf_counter()
                responses = await asyncio.gather(*[
                    client.get("/api/v1/catalog", params={"countries": "US,MX,DE", "page": i % 5})
                    for i in range(20)])
                elapsed = (time.perf_counter() - started) * 1000
                errors = sum(1 for response in responses if response.status_code != 200)
                print(f"{'concurrent API: 20 parallel catalog reads':52s} wall={elapsed:8.1f} ms  errors={errors}")

                write_results = await asyncio.gather(*[
                    client.put("/api/v1/settings", json={"theme": f"t{i}"}) for i in range(20)],
                    return_exceptions=True)
                failures = [r for r in write_results if isinstance(r, Exception) or r.status_code >= 500]
                print(f"{'concurrent API: 20 parallel settings writes':52s} failures={len(failures)}")

                tracemalloc.start()
                for _ in range(5):
                    await client.get("/api/v1/state?include_activity=false")
                gc.collect()
                baseline = tracemalloc.take_snapshot()
                for _ in range(15):
                    await client.get("/api/v1/state?include_activity=false")
                gc.collect()
                after = tracemalloc.take_snapshot()
                growth = sum(stat.size_diff for stat in after.compare_to(baseline, "lineno"))
                tracemalloc.stop()
                print(f"{'memory: state reads grown bytes (15 requests)':52s} {growth}")

        asyncio.run(api_reads())

        # Background discovery scope over the full 20k catalog.
        with store.database() as db:
            timed("discovery: scope 20k feeds, 3 countries", lambda: discovery.scope(
                db, {"countries": ["US", "MX", "DE"]}, "channel_discovery", batch_size=100))

        # Stream validation through the real worker path with a synthetic probe.
        with store.database() as db:
            playlist = store.get(db, "playlist", "load-playlist")
            pairs = [(store.channel(db, item["channelId"]), item) for item in playlist["items"]]
            job = jobs.enqueue(db, "stream_validation", "Load validation", {"ids": []})
            jobs.update(db, job, status="running")
        with patch("backend.jobs.probe", return_value={"status": "verified",
                                                       "checkedAt": engine.now().isoformat()}):
            timed("stream validation: 520 channels", lambda: jobs.check_streams(
                job, pairs, all_streams=False), repeat=1)

        # Deployment publication through the real renderer and release transaction.
        with store.database() as db:
            job = jobs.enqueue(db, "deployment_refresh", "Load publish",
                               {"id": "load-deployment", "preserveSchedules": True}, "load-deployment")
            jobs.update(db, job, status="running")
        timed("deployment publish: 520 channels", lambda: jobs.execute(job), repeat=1)
        with store.database() as db:
            dep = store.get(db, "deployment", "load-deployment")
            print(f"{'deployment result':52s} version={dep['currentVersion']} "
                  f"channels={dep['channelCount']} coverage={dep['epgCoveragePct']}%")
            release = db.execute("SELECT length(m3u),length(guide) FROM releases "
                                 "WHERE deployment='load-deployment' AND version=?",
                                 (dep["currentVersion"],)).fetchone()
            print(f"{'published artifact sizes':52s} m3u={release[0]} guide.gz={release[1]}")

        # Worker recovery after an interruption.
        with store.database() as db:
            interrupted = jobs.enqueue(db, "epg_retrieval", "Interrupted", {"ids": feed_ids[:10]})
            jobs.update(db, interrupted, status="running")
            recovered = jobs.recover_interrupted(db)
            status = db.execute("SELECT status FROM jobs WHERE id=?", (interrupted["id"],)).fetchone()[0]
            print(f"{'worker recovery':52s} recovered={recovered} interrupted_job={status}")


if __name__ == "__main__":
    main()
