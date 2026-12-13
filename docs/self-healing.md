# Self-Healing Playlist Publishing

Self-Healing is an optional policy on an existing deployment. It keeps the
saved playlist intact and only changes which saved items are included in the
next published M3U/XMLTV release. Permanent deployment URLs, slugs, tokens,
playlist IDs and EPG mappings do not change.

## Enable it

1. Open **Deployments** and create or edit a deployment.
2. Enable **Self-Healing Playlist** in the configuration step.
3. Choose one policy:
   - **Stream only** — omit a channel when no verified working stream is available.
   - **Stream + EPG** — omit when either the stream or usable guide data is unavailable. Recommended.
   - **EPG only** — omit when usable guide data is unavailable.
4. Save and publish. Existing deployments default to disabled and keep their
   previous behavior until Self-Healing is explicitly enabled.

The same controls are available per deployment, not globally.

## Temporary states

- **Active** — currently included in the published release.
- **Pending verification** — insufficient evidence to exclude safely. The
  channel remains published while validation continues.
- **Temporarily excluded** — confirmed unavailable under the selected policy.
  It remains saved in the playlist and is omitted only from the release.
- **Recovering** — evidence has improved, but the recovery cooldown has not
  elapsed yet. It remains excluded until the next successful evaluation.

For streams, exclusion requires repeated failed evidence
(`consecutiveFailures` or `failureCount` of at least two). A single transient
probe failure leaves the channel pending. Verified alternative sources from the
same feed are considered before exclusion. EPG absence is excluded only when no
known provider outage is active; provider outage errors leave the channel
pending. Cached guides are reused while they cover the configured guide window.

## Recovery and safeguards

Excluded channels remain in the saved playlist and continue to be evaluated by
normal scheduled refreshes and stream revalidation. A recovered channel is
restored to its original position, group and folder behavior. Recovery uses a
15-minute cooldown to avoid rapid removal/restoration flapping.

The release is rejected and the previous last-known-good release is retained
when:

- every configured channel would be excluded;
- more than half of configured channels would be excluded for any reason;
- provider failures exist and more than 30% of configured channels would be
  excluded, indicating a widespread outage;
- the existing EPG coverage/date/programme degradation guard would fail.

State and recent transition events are stored in the deployment document, so
container restarts do not lose exclusion history. They are additive JSON fields;
no database table or column migration is required.

## Diagnostics

The deployment card shows configured, published, temporarily excluded, pending
and restored counts plus the last Self-Healing update. Excluded rows show the
channel name, reason, last successful validation and last retry. **Revalidate
excluded** queues the existing deployment refresh job with stream revalidation
enabled. The Activity Logs record transitions such as channel excluded/restored
and Self-Healing publication postponed messages.
