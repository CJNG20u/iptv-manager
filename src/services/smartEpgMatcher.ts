import type { Channel, ChannelEpgMappingConfig, EpgMatchStatus, EpgMatchSuggestion, PlaylistItem } from '../types/iptv';

export const MATCH_STATUS_META: Record<
  EpgMatchStatus,
  { label: string; tone: 'emerald' | 'sky' | 'amber' | 'rose' | 'neutral'; description: string }
> = {
  exact_match: {
    label: 'Exact match',
    tone: 'emerald',
    description: 'Feed ID, country, regional variant, timezone, and schedule all verified.',
  },
  recommended_match: {
    label: 'Recommended match',
    tone: 'emerald',
    description: 'High-confidence regional & timezone compatibility with verified guide.',
  },
  possible_match: {
    label: 'Possible match',
    tone: 'sky',
    description: 'Likely channel match, but regional variant or feed identity requires confirmation.',
  },
  regional_mismatch: {
    label: 'Regional mismatch',
    tone: 'amber',
    description: 'Channel name matches, but regional feed (East/West/Local) differs.',
  },
  country_mismatch: {
    label: 'Country mismatch',
    tone: 'rose',
    description: 'Name similarity across different countries; incompatible broadcast schedule.',
  },
  timezone_mismatch: {
    label: 'Timezone mismatch',
    tone: 'amber',
    description: 'Feed timezone or +1h time-shift offset conflicts with channel broadcast.',
  },
  missing_schedule: {
    label: 'Missing schedule',
    tone: 'rose',
    description: 'Channel identity recognized, but provider returned zero programme blocks.',
  },
  unverified_source: {
    label: 'Unverified source',
    tone: 'neutral',
    description: 'Custom or unprobed XMLTV feed; schedule accuracy has not been validated.',
  },
};

function getNextThreeDayLabels(): string[] {
  const base = new Date();
  return [0, 1, 2].map((off) => {
    const d = new Date(base.getTime() + off * 24 * 60 * 60 * 1000);
    return d.toLocaleDateString([], { month: 'short', day: '2-digit' });
  });
}

function getDateLabelsForHours(hours: number): string[] {
  if (hours <= 0) return [];
  const days = Math.min(3, Math.max(1, Math.ceil(hours / 24)));
  return getNextThreeDayLabels().slice(0, days);
}


export function generateSuggestionPreviewSchedule(_channel: Channel, suggestion: EpgMatchSuggestion) {
  return suggestion.programmes ?? [];
}

export function resolvePlaylistItemEpgConfig(
  channel: Channel,
  item?: PlaylistItem
): ChannelEpgMappingConfig {
  const override = item?.epgOverride ?? channel.epgOverride;

  const selectedProv =
    channel.epgProviders.find((p) => p.providerId === channel.selectedEpgProviderId) ??
    channel.epgProviders[0];

  const defaultStatus: EpgMatchStatus =
    channel.epgMatchStatus ??
    (channel.epgStatus === 'missing' || channel.epgStatus === 'not_tested' || channel.epgStatus === 'potential'
      ? 'missing_schedule'
      : channel.epgIssue === 'timezone_mismatch'
      ? 'timezone_mismatch'
      : channel.epgStatus === 'verified'
      ? 'exact_match'
      : 'possible_match');

  const defaultConfig: ChannelEpgMappingConfig = {
    selectedSuggestionId: selectedProv ? selectedProv.providerId : null,
    providerId: selectedProv?.providerSite ?? selectedProv?.providerId ?? null,
    providerName: selectedProv?.providerName ?? null,
    providerChannelName: channel.name,
    exactXmltvId: selectedProv?.xmltvId ?? channel.xmltvChannelId,
    providerChannelId: selectedProv?.providerChannelId,
    regionalFeed: channel.feed.regionLabel,
    timezone: selectedProv?.timezone ?? channel.feed.timezone,
    timezoneOffsetHours: selectedProv?.timezoneOffsetHours ?? channel.feed.timezoneOffsetHours,
    fallbackProviderIds:
      channel.epgFallbackProviderIds ??
      channel.epgProviders.slice(1).map((p) => p.providerId),
    locked: Boolean(channel.epgMappingLocked),
    approved: channel.epgApproved ?? channel.epgStatus === 'verified',
    removed: false,
    matchStatus: defaultStatus,
    identityConfidence:
      channel.epgIdentityConfidence ?? selectedProv?.matchConfidence ?? 0,
    scheduleAvailable: channel.scheduleDurationHours > 0,
    lastUpdatedAt: channel.lastValidatedAt ?? new Date().toISOString(),
  };
  if (!override) return defaultConfig;
  return {
    ...defaultConfig,
    ...override,
    fallbackProviderIds: override.fallbackProviderIds ?? [],
    matchStatus: MATCH_STATUS_META[override.matchStatus] ? override.matchStatus : 'unverified_source',
    identityConfidence: override.identityConfidence ?? 0,
    scheduleAvailable: override.scheduleAvailable ?? (override.selectedSuggestionId === defaultConfig.selectedSuggestionId
      && override.approved && defaultConfig.scheduleAvailable),
  };
}
