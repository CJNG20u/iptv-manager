"""Bounded schedules for feeds without a suitable per-channel grabber adapter."""
import gzip
import html
import io
import json
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from defusedxml.ElementTree import iterparse

from . import cancellation

SOURCES = {
    "roku-local": (
        "https://raw.githubusercontent.com/matthuisman/i.mjh.nz/master/Roku/all.xml.gz",
        {
            "ABC.us@WWSB": "50b18dea9c5c51568c1343fcd3d88ec9",
            "AztecaInternacional.mx@SD": "5e709cfe55d955ec899903cde681a5a4",
            "Buzzr.us@SD": "562baf35c5da56cc91cdea41537b43f9",
            "Circle.us@SD": "f208a84047865b16820dd7110ec2e17f",
            "CourtTV.us@SD": "bf4508c9597e5f618e508ae00b01f66f",
            "EstrellaTV.us@SD": "91dff2b8a62b5fe1bdf64de721032cba",
            "Filmex.mx@SD": "1e2a4ec82eb65f729ad7484337c0bcd4",
            "FilmexClasico.mx@SD": "50cd4d6c632d5172834eb5b77fa395c6",
            "Fox.us@WTVT": "2d7bb74dc4d05bc2be40336d2f9dda7c",
            "GameShowCentral.us@SD": "b89f979c548a5576a27bbe515c906814",
            "LawCrime.us@SD": "8ba514251e1a58b7b53368177baa1041",
            "Localish.us@SD": "8b77c262c90652658b21fdb9ee292ab7",
            "Nosey.us@US": "d216c2141a835cfcbe34a7d1b7d2e078",
            "PBSAntiquesRoadshow.us@SD": "856fca464da0544784204ba8f6161dac",
        },
    ),
    "pluto-gb": (
        "https://raw.githubusercontent.com/matthuisman/i.mjh.nz/master/PlutoTV/gb.xml.gz",
        {"Nosey.us@UK": "5dc2ba1a9c91420009db4858"},
    ),
    "fnx.org": ("https://proweb.myersinfosys.com/fnx/day", {"FNX.us@SD": "FNX NAT"}),
    "capital21.cdmx.gob.mx": (
        "https://www.capital21.cdmx.gob.mx/en-vivo",
        {"Capital21.mx@SD": "https://www.capital21.cdmx.gob.mx/en-vivo#canal"},
    ),
    "tvcuatro.tv": ("https://tvcuatro.tv/4-1/", {"TVCuatro41.mx@SD": "4.1"}),
    "programaciontv.com.mx": (
        "https://programaciontv.com.mx/canal/canal-44-udgtv/",
        {"UDGTV.mx@SD": "Canal 44 - udgtv"},
    ),
    "epgshare-mx1": (
        "https://epgshare01.online/epgshare01/epg_ripper_MX1.xml.gz",
        {
            "AzCorazon.mx@SD": "Canal.TV.Azteca.Corazón.mx",
            "Azteca7.mx@SD": "Canal.Azteca.7..(México).mx",
            "AztecaUno.mx@SD": "Canal.Azteca.Uno.mx",
            "AztecaUno.mx@Plus1": "Canal.Azteca.Uno.-1.Hora.mx",
            "Canal5.mx@SD": "Canal.5.de.México.(XHGC).mx",
            "DistritoComedia.mx@SD": "Canal.Distrito.Comedia.mx",
            "GoldenPremier.mx@SD": "Canal.Golden.Premier.mx",
            "GoldenPremier2.mx@SD": "Canal.Golden.Premier.2.mx",
            "LasEstrellas.mx@SD": "Canal.2.de.México.(Canal.Las.Estrellas.-.XEW).mx",
            "MVSTV.mx@SD": "MVS.TV.mx",
            "MexiquenseTV.mx@SD": "Canal.Mexiquense.TV.mx",
            "NationalGeographic.mx@SD": "Canal.National.Geographic.(México).mx",
            "TlnovelasMexico.mx@SD": "Canal.TLNovelas.(México).mx",
            "bitMe.mx@SD": "Canal.BitMe.mx",
        },
    ),
    "multimediostv.com": (
        "https://www.multimediostv.com/programacion",
        {"MultimediosMonterrey.mx@SD": "Monterrey"},
    ),
}
SOURCE_LIMIT = 5 * 1024 * 1024
XML_LIMIT = 48 * 1024 * 1024
CDMX = ZoneInfo("America/Mexico_City")
MONTERREY = ZoneInfo("America/Monterrey")
PACIFIC = ZoneInfo("America/Los_Angeles")
JSON_LD = re.compile(r'<script\b[^>]*\btype="application/ld\+json"[^>]*>(.*?)</script>', re.S)
TV4_SLOT = re.compile(r'<div class="extvs-pro-width[^"]*\botdias (\d{4}-\d{2}-\d{2})"')
TV4_EVENT = re.compile(r'<h4>\s*([^<]+?)\s*-\s*([^<]+?)\s*</h4>\s*<h3>([^<]+)</h3>')
NEXT_DATA = re.compile(r'<script>self\.__next_f\.push\((.*?)\)</script>', re.S)
BROADCAST_ARRAY = re.compile(r'\[\{"@context":"https://schema.org","@type":"BroadcastEvent"')
MULTIMEDIOS_DAY = re.compile(r'Programación de (\w+) (\d{1,2})</a>')
MULTIMEDIOS_EVENT = re.compile(
    r'<p class="c-programming__hour">(\d{2}:\d{2})</p>\s*'
    r'<h3 class="c-programming__title">\s*(?:<a[^>]*>)?([^<]+)'
)
FNX_EVENT = re.compile(
    r"channel-row__block--time schedule-grid__print-only'>\s*<strong>([^<]+)</strong>\s*"
    r"</div>\s*<!-- Screen-only show block -->\s*<a[^>]+>\s*"
    r"<div data-duration='(\d+)'[^>]+>\s*<div[^>]+>\s*<div class='channel-row__block--title'>"
    r"([^<]+)</div>"
)
WEEKDAYS = ("Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo")


def json_ld_blocks(page):
    for block in JSON_LD.findall(page):
        try:
            yield json.loads(block)
        except ValueError:
            continue


def provider_events(page, station, url):
    blocks = list(json_ld_blocks(page))
    if not any(isinstance(block, dict) and block.get("@type") == "BroadcastService"
               and block.get("name") == station and block.get("url") == url for block in blocks):
        return
    for block in blocks:
        if isinstance(block, list):
            yield from block
    # The public tomorrow tab stores its dated JSON-LD array in the page payload.
    decoder = json.JSONDecoder()
    for chunk in NEXT_DATA.findall(page):
        try:
            message = json.loads(chunk)
            payload = message[1]
        except (ValueError, IndexError, TypeError):
            continue
        if not isinstance(payload, str):
            continue
        payload = payload.replace('\\"', '"')
        for match in BROADCAST_ARRAY.finditer(payload):
            try:
                events, _ = decoder.raw_decode(payload, match.start())
            except ValueError:
                continue
            yield from events


def events_from_json_ld(page, source, url=None):
    if url:
        nodes = provider_events(page, source, url)
    else:
        nodes = (event for block in json_ld_blocks(page)
                 if isinstance(block, dict) and isinstance(block.get("@graph", [block]), list)
                 for event in block.get("@graph", [block]))
    for event in nodes:
        if (not isinstance(event, dict) or event.get("@type") != "BroadcastEvent"
                or (url is None and event.get("publishedOn") != {"@id": source})):
            continue
        try:
            start = datetime.fromisoformat(event["startDate"])
            stop = datetime.fromisoformat(event["endDate"])
        except (ValueError, KeyError, TypeError):
            continue
        if start.tzinfo is not None and stop.tzinfo is not None:
            yield start, stop, event.get("name"), event.get("description")


def events_from_tvcuatro(page):
    def local_time(date, clock):
        clock = clock.strip()
        if clock.startswith("00:"):
            clock = "12:" + clock[3:]
        return datetime.strptime(f"{date} {clock}", "%Y-%m-%d %I:%M %p").replace(tzinfo=CDMX)

    parts = TV4_SLOT.split(page)
    for date, block in zip(parts[1::2], parts[2::2]):
        event = TV4_EVENT.search(block[:1500])
        if not event:
            continue
        try:
            start, stop = (local_time(date, event[i]) for i in (1, 2))
        except ValueError:
            continue
        if stop < start:
            stop += timedelta(days=1)
        yield start, stop, html.unescape(event[3]).strip(), None


def events_from_multimedios(page, station, started):
    if station != "Monterrey" or '<option value="Monterrey" selected>' not in page:
        return
    if 'value="57b4dbf5dbbfc8f16bb63ce1" data-description="Monterrey"' not in page:
        return
    local_date = started.astimezone(MONTERREY).date()
    dates = [local_date + timedelta(days=day) for day in range(-1, 5)]
    by_label = {(WEEKDAYS[date.weekday()], date.day): date for date in dates}
    entries = {}
    parts = MULTIMEDIOS_DAY.split(page)
    for weekday, day, block in zip(parts[1::3], parts[2::3], parts[3::3]):
        date = by_label.get((weekday, int(day)))
        if date is None:
            continue
        for clock, title in MULTIMEDIOS_EVENT.findall(block):
            try:
                start = datetime.strptime(f"{date} {clock}", "%Y-%m-%d %H:%M").replace(tzinfo=MONTERREY)
            except ValueError:
                continue
            entries[start] = html.unescape(title).strip()
    slots = sorted(entries)
    for start, stop in zip(slots, slots[1:]):
        if stop - start <= timedelta(hours=6):
            yield start, stop, entries[start], None


def select_xmltv(root, identifiers, compressed):
    with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as guide:
        data = guide.read(XML_LIMIT + 1)
    if len(data) > XML_LIMIT:
        raise ValueError("Provider XMLTV exceeds its decompression limit")
    for _, entry in iterparse(io.BytesIO(data), events=("end",)):
        cid = identifiers.get(entry.get("channel"))
        if entry.tag == "programme":
            if cid:
                entry.set("channel", cid)
                root.append(entry)
            else:
                entry.clear()


def events_from_fnx(page, date):
    if (f'id="date" value="{date}"' not in page or 'channel="FNX NAT"' not in page
            or 'id="time_zone" value="America/Los_Angeles"' not in page):
        return
    for clock, seconds, title in FNX_EVENT.findall(page):
        duration = int(seconds)
        if not 0 < duration <= 12 * 60 * 60:
            continue
        try:
            local = datetime.strptime(f"{date} {clock.strip()}", "%Y-%m-%d %I:%M%p")
        except ValueError:
            continue
        start = local.replace(tzinfo=PACIFIC)
        if start.utcoffset() != local.replace(tzinfo=PACIFIC, fold=1).utcoffset():
            continue
        start = start.astimezone(timezone.utc)
        yield start, start + timedelta(seconds=duration), html.unescape(title).strip(), None


def grab(provider, mappings, download, started, cancelled=None):
    cancellation.check(cancelled)
    url, _ = SOURCES[provider]
    content = None if provider == "fnx.org" else download(url, SOURCE_LIMIT)
    cancellation.check(cancelled)
    root = ET.Element("tv")
    for cid in mappings:
        ET.SubElement(root, "channel", id=cid)
    if provider in {"roku-local", "pluto-gb", "epgshare-mx1"}:
        select_xmltv(root, {entry.get("site_id"): cid for cid, entry in mappings.items()}, content)
    else:
        page = content.decode("utf-8") if content is not None else ""
        for cid, mapping in mappings.items():
            cancellation.check(cancelled)
            if provider == "tvcuatro.tv":
                events = events_from_tvcuatro(page)
            elif provider == "multimediostv.com":
                events = events_from_multimedios(page, mapping.get("site_id"), started)
            elif provider == "fnx.org":
                dates = [(started + timedelta(days=day)).date() for day in range(-1, 3)]
                events = (event for date in dates for event in events_from_fnx(
                    download_checked(url, date, download, cancelled), date))
            else:
                events = events_from_json_ld(page, mapping.get("site_id"),
                                            url if provider == "programaciontv.com.mx" else None)
            for start, stop, title, description in events:
                if not isinstance(title, str) or not title.strip():
                    continue
                programme = ET.SubElement(root, "programme", channel=cid,
                                          start=start.strftime("%Y%m%d%H%M%S %z"),
                                          stop=stop.strftime("%Y%m%d%H%M%S %z"))
                ET.SubElement(programme, "title", lang="en" if provider == "fnx.org" else "es").text = title
                if isinstance(description, str) and description:
                    ET.SubElement(programme, "desc", lang="es").text = description
    cancellation.check(cancelled)
    return ET.tostring(root, encoding="utf-8")


def download_checked(url, date, download, cancelled):
    cancellation.check(cancelled)
    data = download(f"{url}?date={date}", SOURCE_LIMIT).decode("utf-8")
    cancellation.check(cancelled)
    return data
