import asyncio
import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from backend.api import register_frontend_routes


class PwaStaticTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        root = Path(self.directory.name)
        (root / "assets").mkdir()
        (root / "pwa").mkdir()
        (root / "index.html").write_text("<html>app shell</html>", encoding="utf-8")
        (root / "manifest.webmanifest").write_text('{"name":"IPTV Manager"}', encoding="utf-8")
        (root / "sw.js").write_text("const VERSION='test';", encoding="utf-8")
        (root / "offline.html").write_text("<html>offline</html>", encoding="utf-8")
        for icon in ("icon-192.png", "icon-512.png", "maskable-192.png",
                     "maskable-512.png", "apple-touch-icon.png"):
            (root / "pwa" / icon).write_bytes(b"\x89PNG\r\n\x1a\n")
        self.app = FastAPI()
        register_frontend_routes(self.app, root)

    def request(self, path):
        async def call():
            async with AsyncClient(transport=ASGITransport(app=self.app),
                                   base_url="https://iptv.example") as client:
                return await client.get(path)
        return asyncio.run(call())

    def test_public_pwa_assets_are_served_with_safe_headers(self):
        manifest = self.request("/manifest.webmanifest")
        self.assertEqual(manifest.status_code, 200)
        self.assertIn("manifest+json", manifest.headers["content-type"])
        self.assertEqual(manifest.headers["cache-control"], "public, max-age=3600")

        worker = self.request("/sw.js")
        self.assertEqual(worker.status_code, 200)
        self.assertEqual(worker.headers["service-worker-allowed"], "/")
        self.assertIn("no-store", worker.headers["cache-control"])
        self.assertIn("javascript", worker.headers["content-type"])

        offline = self.request("/offline.html")
        self.assertEqual(offline.status_code, 200)
        self.assertIn("text/html", offline.headers["content-type"])
        self.assertEqual(self.request("/").status_code, 200)

    def test_icons_are_allowlisted_and_unknown_paths_are_404(self):
        self.assertEqual(self.request("/pwa/icon-192.png").status_code, 200)
        self.assertEqual(self.request("/pwa/apple-touch-icon.png").status_code, 200)
        self.assertEqual(self.request("/pwa/not-an-icon.png").status_code, 404)
        self.assertEqual(self.request("/manifest.webmanifest").status_code, 200)


if __name__ == "__main__":
    unittest.main()
