# International IPTV and EPG

IPTV Manager is not limited to one country. The catalog comes from IPTV-org
and exposes every country, language, category, region and broadcast area that
the upstream API publishes. The bundled IPTV-org grabber contains provider
adapters used in North America, South America, Europe, Africa, Asia and
Oceania.

## Catalog browsing

- Leave the country filter empty to browse the worldwide catalog.
- Select any country codes, or several at once, to narrow results.
- **Include international feeds** adds region-only feeds such as `r/EU` or
  `r/AMER` when they are relevant to the selected countries.
- Country filtering uses the feed's actual broadcast area (`c/`, `s/`, `ct/`),
  not only the parent channel's country, so regional variants do not leak into
  the wrong country.
- Search is Unicode-aware and accent-insensitive: `zurich` matches `Zürich`,
  while Japanese, Arabic, Cyrillic and other scripts are preserved.
- The catalog is paginated and backed by indexed country/region associations.

## EPG sources

The application supports:

1. Exact IPTV-org provider mappings from the pinned grabber checkout.
2. Curated and regional mappings shipped with the application.
3. Multiple bulk XMLTV providers, with priority and automatic fallback.
4. User-provided XMLTV URLs.
5. User-uploaded XMLTV files for a specific channel.

Open **Settings → XMLTV sources** to add a provider. Each source has:

- a URL and display name,
- optional two-letter country filters (empty means worldwide),
- refresh interval (1/4/6/12/24 hours),
- priority (lower number is preferred),
- timeout,
- enabled/disabled state.

Only one provider is downloaded at a time. A validated generation becomes
visible atomically; a failed update keeps the previous generation. The source
list shows `fresh`, `last_known_good`, `expired` or `empty` cache state.

## Time zones and daylight saving

- XMLTV timestamps are normalized to UTC using the offset in the document.
- Provider-specific offsets such as `+0530`, `-0300` and `+1100` are accepted.
- Daylight-saving transitions therefore compare correctly: an instant before
  and after a transition differs by the real elapsed time.
- Channel metadata records the feed's IANA time zone for display.
- The application does not rewrite provider timestamps into a guessed local
  zone.

## Matching and classification

A feed is matched when its exact XMLTV ID is present, when a curated mapping
exists, or when a previously verified alias is remembered. Automatic fallback
only merges schedules that cover the requested window without overlapping.

The API exposes two related fields:

- `epgStatus`: historical status (`verified`, `potential`, `partial`,
  `missing`, `not_tested`). `verified` means usable programmes exist.
- `epgClassification`: additive, precise classification:
  - `verified` — programmes cover the requested three-day horizon;
  - `partial` — usable programmes exist but the horizon is shorter;
  - `expired` — a mapping was verified previously but the provider has no
    usable programmes now;
  - `missing` — no mapping or no usable data.

Programme information is never invented. A provider that declares a channel
but supplies no programme leaves the channel schedule empty.

## XML parsing safety and compatibility

Real XMLTV files commonly begin with a `<!DOCTYPE tv SYSTEM "xmltv.dtd">`
declaration. The parser accepts a plain DOCTYPE but forbids entity
declarations and external entity resolution, enforces a decompressed size
limit, an element-depth limit and a per-record size limit. A file that tries to
read a local file or expand an entity is rejected.

## Tested regions

Automated fixtures cover:

- North America (`America/New_York`, `America/Mexico_City`)
- South America (`America/Sao_Paulo`, `-0300` offsets)
- Europe (`Europe/Berlin`, DST transition, German and Turkish text)
- Africa (South African and Nigerian channel data)
- Asia (`Asia/Tokyo`, `Asia/Kolkata`, `+0530` offsets, Japanese titles)
- Oceania (`Australia/Sydney`, `+1100` offsets)

These are structural tests. They do not claim that every real provider or
stream will work; provider availability changes over time.

## Known limitations

- Provider adapters are pinned to a specific IPTV-org EPG revision. Refresh the
  catalog does not update upstream adapters.
- Some providers publish less than 24 hours of data or omit channels
  intermittently.
- Encrypted or unsupported streams may remain unverifiable.
- A successful HTTP response is never treated as a playable stream; media
  packets must be observed.
- IPTV-org metadata can contain mistakes. Review a mapping before locking it.
