import gzip
import json
import re
from uuid import uuid4
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

from .catalog import make_channel, stream
from .playlist_folders import AUTO_PLAYLIST_MODES, folder_map, group_title
from .store import put, timestamp

ASSETS = Path(__file__).with_name("assets")
ATTRIBUTE = re.compile(r'([\w-]+)="([^"]*)"')
INFO = re.compile(r'^(#EXTINF:[^,"]*(?:"[^"]*"[^,"]*)*),(.*)$')


def import_m3u(db, name, data, *, starter=False):
    lines = data.decode("utf-8-sig").splitlines()
    if not lines or not lines[0].startswith("#EXTM3U"):
        raise ValueError("Expected an EXTM3U header")
    identifier = uuid4().hex
    items = []
    pending = None
    seen_ids = set()
    for line in lines[1:]:
        if line.startswith("#EXTINF:"):
            match = INFO.fullmatch(line)
            if not match:
                raise ValueError("Malformed EXTINF entry")
            pending = (match[1], match[2], [])
        elif pending and line.startswith("#"):
            pending[2].append(line)
        elif pending and line.strip():
            info, title, options = pending
            metadata = dict(ATTRIBUTE.findall(info))
            feed = metadata.get("tvg-id") or ""
            code = re.search(r"\.([a-z]{2})(?:@|$)", feed)
            code = code[1].upper() if code else ""
            country = {"code": code, "name": {"US": "USA", "MX": "Mexico"}.get(code, code)}
            cid = feed if starter else f"import-{uuid4().hex}"
            url = line.strip()
            if len(url) > 16384:
                raise ValueError("Stream URL exceeds the size limit")
            if urlsplit(url).scheme not in {"http", "https", "rtsp", "rtmp", "udp", "rtp", "srt"}:
                raise ValueError("Playlist contains an unsupported stream URL")
            source = stream(url, options=options)
            row = db.execute("SELECT body FROM catalog WHERE id=?", (feed,)).fetchone()
            upstream = json.loads(row[0]) if row else None
            ch = make_channel(cid, title, [source], country=country, logo=metadata.get("tvg-logo"))
            if upstream:
                for field in ("feed", "language", "scope", "category", "countryName", "countryFlag"):
                    ch[field] = upstream[field]
            ch["sourceFeedId"] = feed
            put(db, "channel", ch)
            item_id = uuid4().hex
            base_id = feed or cid
            published_id = base_id if base_id not in seen_ids else f"{base_id}~{item_id}"
            seen_ids.add(published_id)
            items.append(dict(itemId=item_id, channelId=cid, order=len(items), publishedId=published_id,
                              customGroup=metadata.get("group-title"), m3uInfo=info, sourceFeedId=feed))
            pending = None
    if pending or not items:
        raise ValueError("Playlist contains incomplete entries or no streams")
    playlist = dict(id=identifier, name=name, description="", slug="playlist-" + identifier[:12],
                    coverAccent="#6366f1", iconName="tv", items=items, createdAt=timestamp(),
                    updatedAt=timestamp(), provenance="verified_backend", m3uHeader=lines[0])
    put(db, "playlist", playlist)
    return playlist


def clean(value):
    return str(value or "").replace('"', "'").replace("\n", " ").replace("\r", " ")


def render(entries, guide_token, header="", folders=(), countries=None, organization_mode=None):
    by_id = folder_map(folders)
    countries = countries or {}
    if organization_mode in AUTO_PLAYLIST_MODES:
        entries = sorted(entries, key=lambda entry: (
            group_title(entry[0], entry[1], by_id, countries, organization_mode).casefold(),
            clean(entry[0].get("customName") or entry[1]["name"]).casefold(),
            entry[2],
        ))
    header = re.sub(r'\s+(?:x-tvg-url|url-tvg)="[^"]*"', "", header or "#EXTM3U")
    lines = [f'{header} x-tvg-url="{guide_token}" url-tvg="{guide_token}"' if guide_token else header]
    root = ET.Element("tv", {"generator-info-name": "Free IPTV EPG Manager"})
    programmes = []
    for item, ch, cid, source, schedule in entries:
        name = clean(item.get("customName") or ch["name"])
        info = item.get("m3uInfo", "#EXTINF:-1")
        attrs = {"tvg-id": cid, "tvg-logo": item.get("customLogoUrl") or ch.get("logoUrl"),
                 "group-title": group_title(item, ch, by_id, countries, organization_mode)}
        for key, value in attrs.items():
            info = re.sub(rf'\s+{key}="[^"]*"', "", info)
            if value:
                info += f' {key}="{clean(value)}"'
        lines += [f"{info},{name}", *source.get("options", []), source["url"]]
        channel = ET.SubElement(root, "channel", id=cid)
        ET.SubElement(channel, "display-name").text = name
        for slot in sorted(schedule):
            upstream = schedule[slot]
            # Preserve offsets and export the portable XMLTV programme fields.
            programme = ET.Element("programme", channel=cid, start=upstream.attrib["start"],
                                   stop=upstream.attrib["stop"])
            for tag in ("title", "sub-title", "desc", "category"):
                for child in upstream.findall(tag):
                    if child.text and child.text.strip():
                        node = ET.SubElement(programme, tag, {k:v for k,v in child.attrib.items() if k == "lang"})
                        node.text = child.text
            programmes.append(programme)
    root.extend(programmes)
    guide = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    return "\n".join(lines) + "\n", gzip.compress(guide, mtime=0)
