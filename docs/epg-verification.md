# EPG accuracy and verification

EPG coverage and EPG identity confidence are separate measurements:

- **Coverage** means cached programmes exist for the current guide window.
- **Confidence** means the available evidence supports that the guide belongs to
  the correct channel.
- **User verified** means the operator explicitly confirmed or locked the map.
- **Potential mismatch** means cached metadata or an independent guide conflicts
  with the current mapping and should be reviewed.

Confidence labels are deterministic evidence classifications, not measured
real-world accuracy percentages.

## Confidence levels

- **High** — strong channel-name agreement plus country/language/variant
  agreement, or independent cached-provider programme agreement.
- **Medium** — a plausible metadata match without enough independent
  corroboration.
- **Low** — weak name similarity, conflicting metadata or conflicting schedules.
- **Unverified** — no usable cached guide or insufficient evidence.

Evidence and warnings are stored with each result. Examples include exact TVG ID
association, channel-name similarity, country and language agreement,
East/West or timeshift variant agreement, guide-window coverage, independent
provider agreement, duplicated upstream data and cross-provider conflicts.

An exact TVG ID does not automatically produce high confidence when the provider
channel name, language, country or feed variant disagrees. A country difference
is downgraded to information when independent cached schedules strongly agree,
because cross-border channels can legitimately share a guide.

## Audit-only behavior

Verification never changes the selected provider, playlist item, channel,
published release, permanent URL or Self-Healing decision. Audits only store
additive evidence documents under `epg_audit` and update the interface.

Run an audit from **Workspace Overview → Playlist EPG Coverage → Audit EPG
accuracy**. Scheduled audits are optional in **Settings → Refresh Schedule &
Validation Limits**. Audits use existing cached schedules and provider metadata:
they do not download extra provider data. They run in the existing job queue,
support cancellation, deduplicate identical jobs and never block normal
publishing.

## Interface

Channel details show provider, matched channel ID, confidence classification,
evidence, warnings, schedule coverage and audit time. The Playlist EPG Coverage
panel can filter by high, medium, low, unverified and potential mismatch, while
coverage and confidence counts remain independent. Smart EPG Matching continues
to support comparing candidates, selecting a mapping, locking and unlocking.
Selecting a mapping marks it **User verified**; resetting to automatic clears
that flag. Locked mappings are never silently replaced.
