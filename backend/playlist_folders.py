"""Optional organization stored in existing playlist JSON documents."""

from .store import get

MODES = {"country_category", "category", "country", "folder", "ungrouped"}
PLAYLIST_MODES = {"country", "category", "country_category_hierarchy", "custom"}
AUTO_PLAYLIST_MODES = frozenset({"country", "category", "country_category_hierarchy"})
HIERARCHY_SEPARATOR = " / "


def folder_map(folders):
    return {folder["id"]: folder for folder in folders}


def validate_organization(playlist):
    organization_mode = playlist.get("organizationMode")
    if organization_mode is not None and organization_mode not in PLAYLIST_MODES:
        raise ValueError("Invalid playlist organization mode")
    folders = playlist.get("folders", [])
    if not isinstance(folders, list):
        raise ValueError("Invalid playlist folders")
    by_id = {}
    siblings = set()
    for folder in folders:
        if not isinstance(folder, dict):
            raise ValueError("Invalid playlist folder")
        fid, name, parent = folder.get("id"), folder.get("name"), folder.get("parentId")
        if (not isinstance(fid, str) or not fid or fid in by_id or not isinstance(name, str)
                or not name.strip() or (parent is not None and not isinstance(parent, str))):
            raise ValueError("Invalid playlist folder")
        key = parent, name.strip().casefold()
        if key in siblings:
            raise ValueError("A folder with that name already exists here")
        siblings.add(key)
        by_id[fid] = folder
    resolved = set()
    for fid in by_id:
        visited = set()
        while fid is not None and fid not in resolved:
            if fid in visited or fid not in by_id:
                raise ValueError("Invalid playlist folder hierarchy")
            visited.add(fid)
            fid = by_id[fid].get("parentId")
        resolved.update(visited)
    for item in playlist["items"]:
        mode, fid = item.get("organization"), item.get("folderId")
        if mode is not None and (not isinstance(mode, str) or mode not in MODES):
            raise ValueError("Invalid channel organization")
        if mode == "folder" and (not isinstance(fid, str) or fid not in by_id):
            raise ValueError("Choose an existing playlist folder")


def feed_country(channel, countries):
    feed = channel.get("feed") or {}
    codes = list(dict.fromkeys(feed.get("countryCodes") or []))
    code = feed.get("countryCode") or (codes[0] if len(codes) == 1 else "")
    if not code:
        return "International" if feed.get("isInternational") or len(codes) > 1 else "Unknown country"
    name = feed.get("countryName")
    return countries.get(code) or (name if name and name not in {"Unknown", "International"} else code)


def group_title(item, channel, folders, countries, organization_mode=None):
    mode = item.get("organization")
    category = channel["category"]
    if organization_mode in AUTO_PLAYLIST_MODES:
        country = feed_country(channel, countries)
        if organization_mode == "country":
            return country
        if organization_mode == "category":
            return category
        return f"{country}{HIERARCHY_SEPARATOR}{category}"
    if mode == "folder":
        path = []
        fid = item.get("folderId")
        while fid in folders:
            folder = folders[fid]
            path.append(folder["name"])
            fid = folder.get("parentId")
        return " | ".join(reversed(path))
    if mode == "ungrouped":
        return ""
    if mode in {"country", "country_category"}:
        country = feed_country(channel, countries)
        return f"{country} | {category}" if mode == "country_category" else country
    return category if mode == "category" else item.get("customGroup") or category


def catalog_country_names(db):
    catalog = get(db, "settings", "catalog") or {}
    return {country["code"]: country["name"] for country in catalog.get("countries", [])}


def ordered_items(items, folders):
    """Export custom folders in tree order and keep legacy item order otherwise."""
    grouped = {}
    unfiled = []
    by_id = folder_map(folders)
    for item in sorted(items, key=lambda entry: entry["order"]):
        fid = item.get("folderId")
        if item.get("organization") == "folder" and fid in by_id:
            grouped.setdefault(fid, []).append(item)
        else:
            unfiled.append(item)
    children = {}
    for folder in folders:
        children.setdefault(folder.get("parentId"), []).append(folder["id"])
    ordered = []
    pending = list(reversed(children.get(None, [])))
    while pending:
        fid = pending.pop()
        ordered.extend(grouped.get(fid, []))
        pending.extend(reversed(children.get(fid, [])))
    return ordered + unfiled
