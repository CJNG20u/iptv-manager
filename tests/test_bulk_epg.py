import gzip
import io
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from defusedxml.common import EntitiesForbidden

from backend import bulk_epg, engine, store


def guide():
    now = engine.now()
    start = now.strftime("%Y%m%d%H%M%S %z")
    stop = (now + bulk_epg.timedelta(hours=2)).strftime("%Y%m%d%H%M%S %z")
    return (f'<tv><channel id="Example.mx"><display-name lang="es">Example</display-name></channel>'
            f'<programme channel="Example.mx" start="{start}" stop="{stop}"><title>News</title></programme></tv>').encode()


class BulkTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        patcher = patch.object(store, "DATA", Path(directory.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        store.initialize()

    def test_incremental_gzip_and_xml_limits(self):
        plain = list(bulk_epg.records(io.BytesIO(guide())))
        self.assertEqual(len(plain), 2)
        self.assertEqual(list(bulk_epg.records(io.BytesIO(gzip.compress(guide())))), plain)
        # A plain XMLTV DOCTYPE is common and harmless; external entities and
        # entity declarations remain forbidden.
        doctype = (b'<!DOCTYPE tv SYSTEM "http://example.org/xmltv.dtd"><tv>'
                   b'<channel id="Example.mx"><display-name>Example</display-name></channel></tv>')
        self.assertEqual(len(list(bulk_epg.records(io.BytesIO(doctype)))), 1)
        with self.assertRaises(EntitiesForbidden):
            list(bulk_epg.records(io.BytesIO(
                b'<!DOCTYPE tv [<!ENTITY item SYSTEM "file:///etc/passwd">]><tv>&item;</tv>')))
        with self.assertRaisesRegex(ValueError, "decompressed size"):
            list(bulk_epg.records(io.BytesIO(gzip.compress(guide())), limit=25))

    def test_generation_cache_reuse_and_failed_refresh(self):
        def download(url, output, **kwargs):
            output.write(gzip.compress(guide()))
            return 200, output.tell(), {"ETag": '"v1"'}
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET next=? WHERE id='iptv-epg-us'", (time.time() + 10000,))
        source = bulk_epg.claim()
        self.assertIsNone(bulk_epg.claim())
        with patch.object(bulk_epg, "download_file", side_effect=download):
            self.assertTrue(bulk_epg.refresh(source))
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET next=0 WHERE id=?", (source["id"],))
        source = bulk_epg.claim()
        with patch.object(bulk_epg, "download_file", return_value=(304, 0, {})) as fetch:
            self.assertTrue(bulk_epg.refresh(source))
            self.assertEqual(fetch.call_args.kwargs["validators"], {"If-None-Match": '"v1"'})
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET next=0 WHERE id=?", (source["id"],))
        with patch.object(bulk_epg, "download_file", side_effect=ValueError("offline")):
            self.assertFalse(bulk_epg.refresh(bulk_epg.claim()))
        with store.database() as db:
            row = db.execute("SELECT * FROM epg_bulk_sources WHERE id=?", (source["id"],)).fetchone()
            self.assertEqual(row["generation"], source["generation"])
            self.assertEqual(row["status"], "error")
            self.assertEqual(db.execute("SELECT COUNT(*) FROM epg_bulk_programmes").fetchone()[0], 1)

    def test_country_exact_matching_discovery_and_locked_selection(self):
        import json
        from backend import discovery, schedules
        from backend.catalog import make_channel, stream
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET generation='fixture' WHERE id='iptv-epg-mx'")
        bulk_epg.stage(io.BytesIO(guide()), 'iptv-epg-mx', 'fixture')
        feed = make_channel("Example.mx@SD", "Example", [stream("https://example.org/stream")],
                            feedCountry={"code": "MX"}, feed="SD")
        now = engine.now()
        end = now + bulk_epg.timedelta(days=3)
        with store.database() as db:
            db.execute("INSERT INTO catalog(id,country,name,feed_countries,body) VALUES(?,?,?,?,?)",
                       (feed["id"], "MX", "Example", "MX", json.dumps(feed)))
            store.index_catalog_row(db, feed)
            for kind in ("channel_discovery", "find_working_channels"):
                self.assertEqual(discovery.scope(db, {"countries": ["MX"]}, kind)["eligibleIds"], [feed["id"]])
            cached, provider, _ = schedules.selected(db, feed, {}, "automatic", now, end)
            self.assertTrue(cached)
            self.assertEqual(provider, "bulk:iptv-epg-mx")
            affiliate = {**feed, "id": "Example.mx@East"}
            self.assertFalse(schedules.selected(db, affiliate, {}, "automatic", now, end)[0])
            self.assertFalse(schedules.selected(db, {**feed, "feed": {"countryCodes": ["US"]}}, {}, "automatic", now, end)[0])
            manual = next(s for s in schedules.candidates(db, affiliate, now, query="Example", manual=True)
                          if s["providerId"] == provider)
            self.assertEqual(manual["matchStatus"], "possible_match")
            override = dict(providerId=provider, providerChannelId=manual["providerChannelId"],
                            selectedSuggestionId=manual["suggestionId"], approved=True, locked=True)
            self.assertTrue(schedules.selected(db, affiliate, {"epgOverride": override}, "automatic", now, end)[0])
            self.assertFalse(schedules.selected(db, feed, {"epgOverride": {
                "locked": True, "approved": True, "selectedSuggestionId": "other",
            }}, "automatic", now, end)[0])

    def test_source_crud_is_authorized_and_deduplicated(self):
        import base64
        import os
        from test_backend import TestClient
        client = TestClient()
        root = "/api/v1/epg/sources"
        body = dict(name="Fixture", url="https://example.org/feed.xml", countries=["CA", "MX"],
                    intervalHours=4, priority=10, timeout=20)
        with patch.dict(os.environ, {"ADMIN_PASSWORD": ""}):
            self.assertEqual(client.post(root, json=body).status_code, 403)
        headers = {"Authorization": "Basic " + base64.b64encode(b"admin:test-secret").decode()}
        with patch.dict(os.environ, {"ADMIN_PASSWORD": "test-secret", "ADMIN_USERNAME": "admin"}), \
                patch("backend.api.endpoint"):
            self.assertEqual(client.get(root).status_code, 401)
            with patch.object(bulk_epg, "download_file", side_effect=lambda url, output, **kwargs: (
                    200, output.write(gzip.compress(guide())), {})):
                self.assertEqual(client.post(root + "/test", headers=headers, json=body).json()["channels"], 1)
            created = client.post(root, headers=headers, json=body)
            self.assertEqual(created.status_code, 200)
            self.assertEqual(client.post(root, headers=headers, json=body).status_code, 409)
            sid = created.json()["id"]
            path = root + "/" + sid
            result = client.put(path, headers=headers, json={**body, "enabled": False, "priority": 3}).json()
            self.assertEqual(result["priority"], 3)
            self.assertFalse(result["enabled"])
            self.assertEqual(client.post(path + "/refresh", headers=headers, json={}).status_code, 409)
            self.assertEqual(client.get(path + "/channels", headers=headers).json(), {"channels": [], "more": False})
            self.assertEqual(client.delete(path, headers=headers).status_code, 200)
            store.initialize()
            self.assertEqual(len(client.get(root, headers=headers).json()), 2)

    def test_bulk_never_uses_private_host_allowlist(self):
        import os
        import socket
        from backend.network import FetchError, endpoint
        local = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 80))]
        with patch.dict(os.environ, {"PRIVATE_SOURCE_HOSTS": "internal.example"}), \
                patch("backend.network.socket.getaddrinfo", return_value=local):
            self.assertEqual(endpoint("http://internal.example/")[2], "127.0.0.1")
            with self.assertRaises(FetchError):
                endpoint("http://internal.example/", public_only=True)

    def test_batch_uses_bulk_without_reprobing_recent_verified_stream(self):
        from backend import jobs
        from backend.catalog import make_channel, stream
        now = engine.now()
        bulk_epg.stage(io.BytesIO(guide()), "iptv-epg-mx", "fixture")
        feed = make_channel("Example.mx@SD", "Example", [stream("https://example.org/stream")],
                            feedCountry={"code": "MX"}, feed="SD")
        feed["streamStatus"] = feed["streams"][0]["status"] = "verified"
        feed["lastValidatedAt"] = (now - bulk_epg.timedelta(hours=1)).isoformat()
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET generation='fixture' WHERE id='iptv-epg-mx'")
            store.put(db, "channel", feed)
            job = jobs.enqueue(db, "find_working_channels", "Fixture", {})
        with patch.object(jobs, "probe", side_effect=AssertionError("Recently verified stream was retested")), \
                patch("backend.schedules.retrieve", side_effect=AssertionError("Bulk guide was already cached")):
            result, _ = jobs._process_discovery_batch(job, {"kind": "find_working_channels"}, [feed["id"]], now)
            self.assertTrue(result[feed["id"]]["bothVerified"])
            self.assertTrue(result[feed["id"]]["cached"])

    def test_test_lease_defers_scheduled_download(self):
        with store.database() as db:
            db.execute("INSERT INTO epg_bulk_test_leases VALUES (?, ?, ?)",
                       (bulk_epg.DEFAULTS[0][2], "test", time.time() + 600))
        self.assertEqual(bulk_epg.claim()["id"], "iptv-epg-us")
        self.assertIsNone(bulk_epg.claim())

    def test_large_guide_is_indexed_in_batches_and_falls_back_by_priority(self):
        from backend import schedules
        from backend.catalog import make_channel, stream
        from datetime import timedelta
        now = engine.now()
        channels = '<channel id="Example.mx"><display-name>MX - Example</display-name></channel>'
        programmes = []
        for index in range(bulk_epg.BATCH * 2):
            start = now + timedelta(seconds=index)
            end = start + timedelta(seconds=1)
            programmes.append(f'<programme channel="Example.mx" start="{start:%Y%m%d%H%M%S %z}" '
                              f'stop="{end:%Y%m%d%H%M%S %z}"><title>Episode {index}</title></programme>')
        payload = f"<tv>{channels}{''.join(programmes)}</tv>".encode()
        stats = bulk_epg.stage(io.BytesIO(gzip.compress(payload)), "iptv-epg-mx", "fixture")
        self.assertEqual(stats["programmes"], bulk_epg.BATCH * 2)
        bulk_epg.stage(io.BytesIO(guide()), "iptv-epg-us", "fixture")
        ch = make_channel("Example.mx@SD", "Example", [stream("https://example.org/stream")], feed="SD",
                          feedCountry={"code": "MX"})
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET generation='fixture'")
            db.execute("""UPDATE epg_bulk_sources SET body=json_set(body,'$.countries',json('["MX"]'),'$.priority',200)
                          WHERE id='iptv-epg-us'""")
            self.assertEqual(schedules.selected(db, ch, {}, "automatic", now, now + timedelta(days=1))[1],
                             "bulk:iptv-epg-mx")
            db.execute("UPDATE epg_bulk_programmes SET stop=0 WHERE source='iptv-epg-mx'")
            self.assertEqual(schedules.selected(db, ch, {}, "automatic", now, now + timedelta(days=1))[1],
                             "bulk:iptv-epg-us")

    def test_publish_uses_bulk_programmes_and_keeps_last_release_on_expiry(self):
        from backend import jobs
        from backend.catalog import make_channel, stream
        from test_backend import TestClient
        now = engine.now()
        bulk_epg.stage(io.BytesIO(guide()), "iptv-epg-mx", "fixture")
        feed = make_channel("Example.mx@SD", "Example", [stream("https://example.org/stream")],
                            feedCountry={"code": "MX"}, feed="SD")
        item = dict(itemId="item", channelId=feed["id"], order=0, publishedId="permanent-id")
        playlist = dict(id="playlist", updatedAt=now.isoformat(), items=[item])
        deployment = dict(id="deployment", playlistId=playlist["id"], slug="fixture", status="active",
                          currentVersion=0, versions=[], accessTokenEnabled=False, epgDurationDays=3,
                          refreshIntervalHours=12)
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET generation='fixture' WHERE id='iptv-epg-mx'")
            store.put(db, "playlist", playlist)
            store.put(db, "deployment", deployment)
            job = jobs.enqueue(db, "deployment_refresh", "Fixture", {})
        jobs.publish(job, deployment, playlist, [(feed, item)], now, [])
        client = TestClient()
        root = "/playlists/fixture/"
        m3u = client.get(root + "playlist.m3u").text
        xml = client.get(root + "guide.xml").text
        self.assertIn('tvg-id="permanent-id"', m3u)
        self.assertIn('channel="permanent-id"', xml)
        self.assertIn("<title>News</title>", xml)
        with store.database() as db:
            db.execute("UPDATE epg_bulk_programmes SET stop=0")
            deployment = store.get(db, "deployment", deployment["id"])
            job = jobs.enqueue(db, "deployment_refresh", "Provider outage", {})
        with self.assertRaises(ValueError):
            jobs.publish(job, deployment, playlist, [(feed, item)], now, [])
        self.assertEqual(client.get(root + "guide.xml").text, xml)
        bulk_epg.stage(io.BytesIO(guide().replace(b">News<", b">Updated programme<")), "iptv-epg-mx", "next")
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET generation='next' WHERE id='iptv-epg-mx'")
            job = jobs.enqueue(db, "deployment_refresh", "Provider recovered", {})
        jobs.publish(job, deployment, playlist, [(feed, item)], now, [])
        self.assertEqual(client.get(root + "playlist.m3u").text, m3u)
        updated = client.get(root + "guide.xml").text
        self.assertIn('<programme channel="permanent-id"', updated)
        self.assertIn("<title>Updated programme</title>", updated)


    def test_catalog_counts_and_details_depend_on_the_selected_usable_guide(self):
        import json
        from test_backend import TestClient
        from backend.catalog import make_channel, stream
        client = TestClient()
        bulk_epg.stage(io.BytesIO(guide()), "iptv-epg-mx", "fixture")
        def add(db, feed, name, **fields):
            ch = make_channel(feed, name, [stream("https://example.org/live")],
                              feed="SD", feedCountry={"code": "MX"}, **fields)
            db.execute("INSERT INTO catalog(id,country,name,feed_countries,body) VALUES(?,?,?,?,?)",
                       (feed, "MX", name, "MX", json.dumps(ch)))
            store.index_catalog_row(db, ch)
            return ch
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET generation='fixture' WHERE id='iptv-epg-mx'")
            add(db, "Example.mx@SD", "Example")
            add(db, "Example.mx@East", "Example")
            add(db, "Unrelated.mx@SD", "Unrelated")
            db.execute("""INSERT INTO epg_bulk_channels VALUES ('iptv-epg-mx','fixture','Empty.mx',
                          'Empty','empty','es')""")
            add(db, "Empty.mx@SD", "Empty")
            stale = add(db, "Stale.mx@SD", "Stale")
            store.put(db, "channel", {**stale, "epgStatus": "verified"})
        expected = {"verified": ["Example.mx@SD"], "potential": ["Empty.mx@SD", "Example.mx@East"],
                    "missing": ["Stale.mx@SD", "Unrelated.mx@SD"]}
        for status, ids in expected.items():
            result = client.get("/api/v1/catalog", params={"countries": "MX", "epg_status": status}).json()
            self.assertEqual(result["total"], len(ids))
            self.assertCountEqual([row["id"] for row in result["channels"]], ids)
            self.assertEqual(client.get("/api/v1/catalog/ids",
                params={"countries": "MX", "epg_status": status}).json()["total"], len(ids))
            for feed in ids:
                detail = client.get(f"/api/v1/channels/{feed}").json()
                self.assertEqual(detail["channel"]["epgStatus"], status)
                self.assertEqual(bool(detail["programmes"]), status == "verified")
        with store.database() as db:
            db.execute("UPDATE epg_bulk_programmes SET stop=0")
        self.assertEqual(client.get("/api/v1/catalog", params={"countries": "MX", "epg_status": "verified"}).json()["total"], 0)
        self.assertEqual(client.get("/api/v1/catalog", params={"countries": "MX", "epg_status": "potential"}).json()["total"], 3)

    def test_coverage_and_persistent_verified_alias_respect_playlist_overrides(self):
        from backend import schedules
        from backend.catalog import make_channel, stream
        from test_backend import TestClient
        client = TestClient()
        now = engine.now()
        bulk_epg.stage(io.BytesIO(guide()), "iptv-epg-mx", "fixture")
        feed = make_channel("Example.mx@East", "Example East", [stream("https://example.org/live")],
                            feed="East", scope="regional", feedCountry={"code": "MX"})
        provider = "bulk:iptv-epg-mx"
        locked = dict(providerId=provider, providerChannelId="Example.mx",
                      selectedSuggestionId=schedules.identity(provider, "Example.mx", feed["id"]),
                      approved=True, locked=True)
        old = {**locked, "providerChannelId": "expired", "selectedSuggestionId":
               schedules.identity(provider, "expired", feed["id"])}
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET generation='fixture',successful=? WHERE id='iptv-epg-mx'", (now.isoformat(),))
            store.put(db, "channel", feed)
            store.put(db, "playlist", dict(id="playlist", items=[
                dict(itemId="locked", channelId=feed["id"], epgOverride=locked),
                dict(itemId="expired", channelId=feed["id"], epgOverride=old),
                dict(itemId="disabled", channelId=feed["id"], enabled=False),
            ]))
        self.assertEqual(client.put(f"/api/v1/channels/{feed['id']}", json={"epgOverride": locked}).status_code, 200)
        self.assertEqual(client.put(f"/api/v1/channels/{feed['id']}", json={"epgOverride": {}}).status_code, 200)
        state = client.get("/api/v1/state").json()
        self.assertEqual(state["channels"][0]["epgStatus"], "verified")
        self.assertEqual(state["lastBulkEpgRefresh"], now.isoformat())
        rows = {row["itemId"]: row for row in state["epgCoverage"]}
        self.assertEqual(set(rows), {"locked", "expired", "disabled"})
        self.assertEqual(rows["locked"]["providerId"], provider)
        self.assertEqual(rows["locked"]["xmltvId"], "Example.mx")
        self.assertEqual(rows["locked"]["status"], "verified")
        self.assertEqual(rows["expired"]["status"], "potential")
        self.assertEqual(rows["expired"]["xmltvId"], "expired")
        exact = guide().replace(b'Example.mx', b'Example.mx@East').replace(b'>News<', b'>Exact feed<')
        bulk_epg.stage(io.BytesIO(exact), "iptv-epg-mx", "fixture")
        with store.database() as db:
            current = store.channel(db, feed["id"])
            end = schedules.window(now, 3)
            _, _, _, auto_key = schedules.selected_mapping(db, current, {}, "automatic", now, end)
            _, _, _, locked_key = schedules.selected_mapping(db, current, {"epgOverride": locked}, "automatic", now, end)
            self.assertEqual(auto_key, "Example.mx@East")
            self.assertEqual(locked_key, "Example.mx")


    def test_source_defaults_and_successful_refresh_interval(self):
        import json
        with store.database() as db:
            rows = db.execute("SELECT url,body FROM epg_bulk_sources ORDER BY id").fetchall()
        self.assertEqual([row["url"] for row in rows], [
            "https://iptv-epg.org/files/epg-mx.xml", "https://iptv-epg.org/files/epg-us.xml.gz"])
        self.assertEqual([json.loads(row["body"])["intervalHours"] for row in rows], [4, 4])
        start = time.time()
        with patch.object(bulk_epg, "download_file", side_effect=lambda url, output, **kw: (200, output.write(guide()), {})):
            self.assertTrue(bulk_epg.refresh(bulk_epg.claim()))
        with store.database() as db:
            row = db.execute("SELECT next FROM epg_bulk_sources WHERE id='iptv-epg-mx'").fetchone()
        self.assertAlmostEqual(row["next"] - start, 4 * 3600, delta=2)

    def test_select_and_lock_adn40_verifies_the_source_and_publishes_the_global_guide(self):
        import json
        from backend import jobs, schedules
        from backend.catalog import make_channel, stream
        from test_backend import TestClient

        client = TestClient()
        now = engine.now()
        provider = "bulk:iptv-epg-mx"
        feed_id = "ADN40.mx@SD"
        feed = make_channel(feed_id, "ADN40", [stream("https://example.org/adn40")],
                            feedCountry={"code": "MX"}, feed="SD")
        playlist = dict(id="news", updatedAt=now.isoformat(), items=[
            dict(itemId="adn-item", channelId=feed_id, order=0, publishedId="adn-permanent"),
        ])
        deployment = dict(id="news-deployment", playlistId="news", slug="news", status="active",
                          currentVersion=0, versions=[], accessTokenEnabled=False, epgDurationDays=3,
                          refreshIntervalHours=12, autoStreamUpdates=False, autoEpgUpdates=False)
        bulk_epg.stage(io.BytesIO(guide().replace(b"Example.mx", b"adn40.mx")
                                 .replace(b">News<", b">ADN Noticias<")
                                 .replace(b"<programme", b'<channel id="empty.mx"><display-name>Empty</display-name></channel><programme')),
                       "iptv-epg-mx", "adn-guide")
        with store.database() as db:
            db.execute("UPDATE epg_bulk_sources SET generation='adn-guide' WHERE id='iptv-epg-mx'")
            db.execute("INSERT INTO catalog(id,country,name,feed_countries,body) VALUES(?,?,?,?,?)",
                       (feed_id, "MX", "ADN40", "MX", json.dumps(feed)))
            store.index_catalog_row(db, feed)
            store.put(db, "playlist", playlist)
            store.put(db, "deployment", deployment)

        path = f"/api/v1/channels/{feed_id}/epg"
        missing_mapping = dict(providerId=provider, providerChannelId="empty.mx",
                               selectedSuggestionId=schedules.identity(provider, "empty.mx", feed_id), approved=True)
        result = client.request("PATCH", path, json=missing_mapping).json()
        self.assertEqual(result["channel"]["epgStatus"], "potential")
        self.assertFalse(result["channel"]["epgOverride"]["scheduleAvailable"])
        self.assertIn("no usable programmes", result["channel"]["epgVerificationReason"])
        self.assertEqual(result["programmes"], [])
        self.assertEqual(client.get("/api/v1/catalog", params={"q": "ADN 40", "epg_status": "potential"}).json()["total"], 1)
        with store.database() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0], 0)

        match = next(s for s in client.get(f"/api/v1/epg/match/{feed_id}", params={"mode": "manual", "q": "adn40"}).json()["suggestions"]
                     if s["providerId"] == provider)
        self.assertEqual(match["programmes"][0]["title"], "ADN Noticias")
        result = client.request("PATCH", path, json={
            "providerId": match["providerId"], "providerChannelId": match["providerChannelId"],
            "selectedSuggestionId": match["suggestionId"], "approved": True,
        }).json()
        self.assertEqual(result["channel"]["epgStatus"], "verified")
        self.assertEqual(result["programmes"][0]["title"], "ADN Noticias")
        self.assertEqual(client.get("/api/v1/catalog", params={"q": "ADN 40", "epg_status": "potential"}).json()["total"], 0)
        self.assertEqual(client.get("/api/v1/catalog", params={"q": "ADN 40", "epg_status": "verified"}).json()["total"], 1)
        client.request("PATCH", path, json={"locked": True})
        with store.database() as db:
            saved = store.channel(db, feed_id)["epgOverride"]
            self.assertTrue(saved["locked"])
            self.assertEqual(saved["providerChannelId"], "adn40.mx")
            rows = db.execute("SELECT body FROM jobs").fetchall()
        self.assertEqual(len(rows), 1)
        job = json.loads(rows[0]["body"])
        self.assertEqual(job["type"], "deployment_refresh")
        jobs.execute(job)
        self.assertIn('tvg-id="adn-permanent"', client.get("/playlists/news/playlist.m3u").text)
        xml = client.get("/playlists/news/guide.xml").text
        self.assertIn('channel="adn-permanent"', xml)
        self.assertIn("ADN Noticias", xml)

        # A playlist override must not supply the unscoped channel guide.
        playlist["items"][0]["epgOverride"] = {**missing_mapping, "locked": True, "verificationPending": True}
        with store.database() as db:
            store.put(db, "playlist", playlist)
        state = TestClient().get("/api/v1/state").json()
        self.assertEqual(state["catalogTotal"], 1)
        self.assertEqual(state["programmesByChannel"]["adn-item"], [])
        self.assertEqual(state["programmesByChannel"][feed_id][0]["title"], "ADN Noticias")
        self.assertTrue(state["channels"][0]["epgOverride"]["locked"])

    def test_workspace_membership_uses_persisted_data_not_catalog_searches(self):
        import json
        from backend.catalog import make_channel, stream
        from test_backend import TestClient
        client = TestClient()

        def feed(cid):
            return make_channel(cid, cid, [stream("https://example.org/live")], feedCountry={"code": "MX"})
        with store.database() as db:
            for cid in ("Playlist.mx@SD", "Healthy.mx@SD", "Found.mx@SD", "Browse.mx@SD"):
                value = feed(cid)
                db.execute("INSERT INTO catalog(id,country,name,feed_countries,body) VALUES(?,?,?,?,?)",
                           (cid, "MX", cid, "MX", json.dumps(value)))
                store.index_catalog_row(db, value)
            store.put(db, "playlist", dict(id="playlist", items=[dict(itemId="p", channelId="Playlist.mx@SD")]))
            store.put(db, "channel", {**feed("Healthy.mx@SD"), "streamStatus": "verified"})
            store.put(db, "discovery", dict(id="saved", results={"Found.mx@SD": {"epgVerified": True}}))
        read = lambda: client.get("/api/v1/state?include_activity=false").json()
        before = read()
        self.assertEqual({channel["id"] for channel in before["channels"]},
                         {"Playlist.mx@SD", "Healthy.mx@SD", "Found.mx@SD"})
        self.assertEqual(before["catalogTotal"], 4)
        self.assertEqual(client.get("/api/v1/catalog", params={"q": "Browse"}).json()["total"], 1)
        self.assertEqual(client.get("/api/v1/channels/Browse.mx@SD").status_code, 200)
        self.assertEqual(read()["channels"], before["channels"])
