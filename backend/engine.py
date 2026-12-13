"""Schedule discovery and retrieval adapted from CJNG20u/xlab-iptv-epg."""
import json
import logging
import os
import re
import signal
import subprocess
import time
import xml.etree.ElementTree as ET
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

from defusedxml.ElementTree import fromstring

from . import cancellation, regional_epg

EPG = Path(os.getenv("GRABBER_DIR", "/opt/epg"))
OVERRIDES = Path(__file__).with_name("assets") / "epg-mappings.json"
MAX_GUIDE = 64 * 1024 * 1024
GRAB_BUDGET = 90 * 60
LOG = logging.getLogger(__name__)
class ProviderUnavailable(ValueError):
    pass

PRIORITY_FEEDS = {"Fox.us@WTVT", "ABC.us@WWSB"}
# TV Azteca and Samsung identify this OTT feed as Azteca Uno delayed by one hour.
AZTECA_DELAYED = "AztecaUno.mx@Plus1"
AZTECA_NATIONAL = "AztecaUno.mx@SD"
PROVIDER_PRIORITY = {"tvpassport.com": 0, "gatotv.com": 0, "roku-local": 0, "fnx.org": 0,
                     "capital21.cdmx.gob.mx": 0, "tvcuatro.tv": 0, "epgshare-mx1": 0,
                     "ontvtonight.com": 1,
                     "mi.tv": 1, "tvtv.us": 3}
BULK_PROVIDERS = {"i.mjh.nz", "epg.iptvx.one", "epgshare01.online"}
# These upstream IDs point at international schedules, despite their USA feed IDs.
WRONG_USA_MAPPINGS = {
    ("CartoonNetwork.us@West", "mi.tv", "cl#cartoon-network"),
    ("CartoonNetwork.us@West", "gatotv.com", "cartoon_network_pacifico"),
    ("FoodNetwork.us@East", "chaines-tv.orange.fr", "90406"),
    ("HGTV.us@East", "web.magentatv.de", "3583"),
}
MEXICO_REPAIR_IDS = {
    "AzCinema.mx@SD", "CineLatino.mx@SD", "DePeliculaLatinAmerica.mx@SD",
    "GoldenPremier.mx@SD", "MultiPremier.mx@SD", "AzCorazon.mx@SD",
    "TlnovelasLatinAmerica.mx@SD", "TlnovelasMexico.mx@SD", "Azteca7.mx@SD",
    "LasEstrellasLatinAmerica.mx@SD", "DiscoveryHomeHealthLatinAmerica.mx@South",
}
UNVERIFIED_AZTECA7_SOURCES = {("mi.tv", "hn#azteca-7"), ("tvpassport.com", "azteca-7/30990")}
MEXICO_PLACEHOLDERS = {"a confirmar", "programación de azteca 7"}
CHANNEL_ID = re.compile(r"[A-Za-z0-9_-]+\.[a-z]{2}@[A-Za-z0-9_-]+")
EXTINF = re.compile(r'#EXTINF:-?\d+(?:\s+[\w-]+="[^"]*")*,\s*\S.*')
HOST = re.compile(r"(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(?::[0-9]{1,5})?")
TIMESTAMP = re.compile(r"\d{14}(?: [+-]\d{4})?")
NETWORK_FAILURE = re.compile(r"ERR:.*(?:timed?\s*out|timeout|ENOTFOUND|EAI_AGAIN|ECONN|status code 429)",
                             re.IGNORECASE)

def discover_providers(channels):
    overrides = defaultdict(list)
    if OVERRIDES.exists():
        for row in json.loads(OVERRIDES.read_text()):
            if row["channel"] in channels:
                overrides[row["site"], row["site_id"]].append(row["channel"])
    providers = defaultdict(dict)
    for path in sorted((EPG / "sites").glob("*/*.channels.xml")):
        site = path.parent.name
        # These adapters ingest bulk XMLTV feeds and can download very large schedules.
        if site in BULK_PROVIDERS:
            continue
        if not (path.parent / f"{site}.config.js").is_file():
            continue
        try:
            root = ET.parse(path).getroot()
        except ET.ParseError as exc:
            LOG.warning("Skipping mappings in %s: %s", path.name, exc)
            continue
        for mapping in root.findall("channel"):
            key = mapping.get("site_id")
            if mapping.get("site") != site or not key or not (mapping.text or "").strip():
                continue
            official = mapping.get("xmltv_id")
            targets = dict.fromkeys([official, *overrides.get((site, key), [])])
            for cid in targets:
                if cid not in channels:
                    continue
                if (cid, site, key) in WRONG_USA_MAPPINGS:
                    continue
                if cid == "Azteca7.mx@SD" and (site, key) in UNVERIFIED_AZTECA7_SOURCES:
                    continue
                existing = providers[site].get(cid)
                language = "es" if cid.split("@")[0].endswith(".mx") else "en"
                if existing is None or (existing.get("lang") != language
                                        and mapping.get("lang") == language):
                    entry = ET.Element("channel", {**mapping.attrib, "xmltv_id": cid})
                    entry.text = mapping.text
                    providers[site][cid] = entry
    for site, (_, sources) in regional_epg.SOURCES.items():
        for cid in sources.keys() & channels.keys():
            providers[site][cid] = ET.Element("channel", site=site, site_id=sources[cid],
                                              xmltv_id=cid)
    return providers

def grab_compatible_guide(mappings, workdir, timeout, started, *, usa=False, previous_date=False, days=3,
                          cancelled=None, request_timeout=15000):
    cancellation.check(cancelled)
    selected = ET.Element("channels")
    selected.extend(mappings.values())
    channels = workdir / "selected.channels.xml"
    output = workdir / "guide.xml"
    ET.ElementTree(selected).write(channels, encoding="utf-8", xml_declaration=True)
    output.unlink(missing_ok=True)
    # The preceding local listings date can still be on air after midnight UTC.
    lookback = usa or previous_date
    first_date = started - timedelta(days=1) if lookback else started
    command = ["node", "-r", "@swc-node/register", "scripts/commands/epg/grab.ts",
               "--channels", str(channels), "--output", str(output), "--days", str(days + int(lookback)),
               "--maxConnections", "2", "--timeout", str(int(request_timeout)), "--delay", "250"]
    env = {**os.environ, "DATA_DIR": str(EPG / "temp/data"),
           "CURR_DATE": first_date.strftime("%Y-%m-%dT00:00:00Z")}
    log_path = workdir / "provider.log"
    with log_path.open("wb") as log, log_path.open(errors="replace") as progress:
        with subprocess.Popen(command, cwd=EPG, env=env, start_new_session=True,
                              stdout=log, stderr=subprocess.STDOUT) as process:
            try:
                result = wait_for_grabber(process, progress, timeout, cancelled)
            except (subprocess.TimeoutExpired, ProviderUnavailable, cancellation.JobCancelled):
                if process.poll() is None:
                    os.killpg(process.pid, signal.SIGKILL)
                raise
            if result:
                raise subprocess.CalledProcessError(result, command)
    cancellation.check(cancelled)
    with output.open("rb") as handle:
        return handle.read(MAX_GUIDE + 1)

def wait_for_grabber(process, progress, timeout, cancelled=None):
    deadline = time.monotonic() + timeout
    network_errors = 0
    successful = False
    while True:
        if cancelled is not None and cancelled():
            raise cancellation.JobCancelled
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise subprocess.TimeoutExpired(process.args, timeout)
        try:
            return process.wait(timeout=min(3, remaining))
        except subprocess.TimeoutExpired:
            for line in progress:
                if re.search(r"\([1-9]\d* programs\)", line):
                    successful = True
                if NETWORK_FAILURE.search(line):
                    network_errors += 1
            if network_errors >= 6 and not successful:
                raise ProviderUnavailable("six network failures without any programmes")

def now():
    return datetime.now(timezone.utc)

@lru_cache(maxsize=100_000)
def xmltv_time(value):
    if not TIMESTAMP.fullmatch(value):
        raise ValueError("Invalid XMLTV timestamp")
    if len(value) == 14:
        value += " +0000"
    return datetime.strptime(value, "%Y%m%d%H%M%S %z").astimezone(timezone.utc)

def parse_guide(content):
    if len(content) > MAX_GUIDE:
        raise ValueError("XMLTV output exceeds the size limit")
    root = fromstring(content)
    if root.tag != "tv":
        raise ValueError("Expected an XMLTV tv element")
    return root

def read_programmes(content, ids, start, end):
    return select_programmes(parse_guide(content), ids, start, end)

def select_programmes(root, ids, start, end):
    declared = {element.get("id") for element in root.findall("channel")}
    programmes = defaultdict(dict)
    for entry in root.findall("programme"):
        cid = entry.get("channel")
        if cid not in ids or cid not in declared:
            continue
        titles = {(title.text or "").strip().casefold() for title in entry.findall("title")}
        if cid in MEXICO_REPAIR_IDS:
            titles -= MEXICO_PLACEHOLDERS
        if not (titles - {""}):
            continue
        try:
            begins = xmltv_time(entry.get("start", ""))
            ends = xmltv_time(entry.get("stop", ""))
        except ValueError:
            continue
        if begins < ends and ends > start and begins < end:
            # Equivalent offsets and repeated entries describe the same airing.
            programmes[cid].setdefault(begins, entry)
    return programmes

def schedule_days(schedule, started, days=3):
    midnight = started.replace(hour=0, minute=0, second=0, microsecond=0)
    return {day for day in range(days)
            if any(slot < midnight + timedelta(days=day + 1)
                   and xmltv_time(entry.get("stop")) > max(started, midnight + timedelta(days=day))
                   for slot, entry in schedule.items())}

def has_current_programme(schedule, started):
    return any(slot <= started < xmltv_time(entry.get("stop"))
               for slot, entry in schedule.items())

def merge_schedule(primary, fallback):
    intervals = [(slot, xmltv_time(entry.get("stop"))) for slot, entry in primary.items()]
    for slot, entry in fallback.items():
        stop = xmltv_time(entry.get("stop"))
        if not any(slot < other_stop and other_start < stop for other_start, other_stop in intervals):
            primary[slot] = entry

def apply_verified_delay(programmes, channels, started, end):
    if AZTECA_DELAYED not in channels or AZTECA_NATIONAL not in programmes:
        return
    shifted = {}
    delay = timedelta(hours=1)
    for slot, entry in programmes[AZTECA_NATIONAL].items():
        begin, stop = slot + delay, xmltv_time(entry.get("stop")) + delay
        if begin >= end or stop <= started:
            continue
        copy = ET.fromstring(ET.tostring(entry))
        copy.set("channel", AZTECA_DELAYED)
        copy.set("start", begin.strftime("%Y%m%d%H%M%S %z"))
        copy.set("stop", stop.strftime("%Y%m%d%H%M%S %z"))
        shifted[begin] = copy
    if shifted:
        merge_schedule(programmes.setdefault(AZTECA_DELAYED, {}), shifted)

def next_batches(providers, pending, preferred, failures):
    batches = defaultdict(dict)
    for cid in pending:
        choices = [site for site in providers if cid in providers[site]]
        if not choices:
            continue
        mexico_primary = ("tvpassport.com" if cid == "Azteca7.mx@SD" else
                          "mi.tv" if cid in MEXICO_REPAIR_IDS else None)
        site = min(choices, key=lambda name: (
            failures.get(name, 0) >= 3,
            name != mexico_primary,
            preferred.get(cid) != [name, providers[name][cid].get("site_id")],
            PROVIDER_PRIORITY.get(name, 2), name,
        ))
        batches[site][cid] = providers[site][cid]
    return batches
