import { COUNTRY_MAP, generateChannelSchedule, getCurrentAndNextProgramme } from '../data/demoCatalog';
import {
  Channel,
  ChannelEpgMappingConfig,
  EpgMatchStatus,
  EpgMatchSuggestion,
  EpgMatchingMode,
  EpgProgramme,
  PlaylistItem,
} from '../types/iptv';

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

/**
 * Generates a shifted or region-specific preview schedule for a specific suggestion
 * so users can genuinely compare two EPG sources side-by-side.
 */
export function generateSuggestionPreviewSchedule(
  channel: Channel,
  suggestion: EpgMatchSuggestion
): EpgProgramme[] {
  if (!suggestion.scheduleAvailable || suggestion.scheduleCoverageHours <= 0) {
    return [];
  }

  // Synthesize a temporary Channel view aligned to this suggestion's parameters
  const tempChannel: Channel = {
    ...channel,
    id: suggestion.exactXmltvId || channel.id,
    epgStatus: suggestion.scheduleCoverageHours >= 48 ? 'verified' : 'partial',
    epgIssue: suggestion.matchStatus === 'timezone_mismatch' ? 'timezone_mismatch' : 'none',
    scheduleDurationHours: suggestion.scheduleCoverageHours,
    selectedEpgProviderId: suggestion.providerId,
    epgProviders: [
      {
        providerId: suggestion.providerId,
        providerName: suggestion.providerName,
        xmltvId: suggestion.exactXmltvId,
        timezone: suggestion.timezone,
        timezoneOffsetHours: suggestion.timezoneOffsetHours,
        coverageHours: suggestion.scheduleCoverageHours,
        matchConfidence: suggestion.identityConfidence,
        status: suggestion.scheduleCoverageHours >= 48 ? 'verified' : 'partial',
        lastFetchedAt: suggestion.lastSuccessfulRetrieval || new Date().toISOString(),
      },
    ],
  };

  const baseProgrammes = generateChannelSchedule(tempChannel);
  const deltaHours = suggestion.timezoneOffsetHours - channel.feed.timezoneOffsetHours;
  if (deltaHours === 0) {
    return baseProgrammes.map((p) => ({ ...p, providerName: suggestion.providerName }));
  }

  // Shift times to realistically illustrate East/West or +1h time-shifted feed divergence
  const shiftMs = deltaHours * 3600 * 1000;
  return baseProgrammes.map((p) => ({
    ...p,
    id: `${suggestion.suggestionId}-${p.id}`,
    startTime: new Date(new Date(p.startTime).getTime() + shiftMs).toISOString(),
    endTime: new Date(new Date(p.endTime).getTime() + shiftMs).toISOString(),
    providerName: suggestion.providerName,
  }));
}

/**
 * Computes ranking score strictly using exact feed identity, country,
 * regional compatibility, timezone, and verified schedule availability—never name alone.
 */
export function computeSuggestionRankScore(
  channel: Channel,
  candidate: {
    identityConfidence: number;
    countryCode: string;
    regionalFeed: string;
    timezoneOffsetHours: number;
    scheduleAvailable: boolean;
    scheduleCoverageHours: number;
    matchStatus: EpgMatchStatus;
  }
): number {
  let score = candidate.identityConfidence * 0.45;
  if (candidate.countryCode === channel.countryCode) score += 20;
  else score -= 35;

  if (
    candidate.regionalFeed.toLowerCase().includes(channel.feed.regionLabel.toLowerCase().split(' ')[0]) ||
    candidate.matchStatus === 'exact_match'
  ) {
    score += 15;
  } else if (candidate.matchStatus === 'regional_mismatch') {
    score -= 22;
  }

  if (candidate.timezoneOffsetHours === channel.feed.timezoneOffsetHours) {
    score += 12;
  } else {
    score -= 18;
  }

  if (candidate.scheduleAvailable) {
    score += Math.min(18, candidate.scheduleCoverageHours / 4);
  } else {
    score -= 25;
  }

  return Math.round(score * 10) / 10;
}

/**
 * Generates realistic, ranked Smart EPG Matching suggestions for any channel,
 * including exact/recommended matches AND realistic incompatible variants
 * (e.g., West Coast +3h, foreign country namesake, +1 time-shifted feed, or missing-schedule adapter)
 * so users see why blind name matching fails.
 */
export function buildSmartEpgSuggestions(
  channel: Channel,
  extraCustomSuggestions: EpgMatchSuggestion[] = []
): EpgMatchSuggestion[] {
  const suggestions: EpgMatchSuggestion[] = [];
  const baseSchedule = generateChannelSchedule(channel);
  const { current, next } = getCurrentAndNextProgramme(baseSchedule);

  // 1. Primary & alternative providers already attached to the channel
  channel.epgProviders.forEach((prov, idx) => {
    const isExact =
      prov.status === 'verified' &&
      channel.epgIssue !== 'timezone_mismatch' &&
      prov.coverageHours >= 48 &&
      idx === 0;

    const matchStatus: EpgMatchStatus =
      channel.epgIssue === 'timezone_mismatch'
        ? 'timezone_mismatch'
        : prov.coverageHours === 0
        ? 'missing_schedule'
        : isExact
        ? 'exact_match'
        : prov.status === 'verified'
        ? 'recommended_match'
        : 'possible_match';

    const identityConfidence = prov.matchConfidence;
    const scheduleAvailable = prov.coverageHours > 0;

    const reason =
      matchStatus === 'exact_match'
        ? `Exact XMLTV feed ID (${prov.xmltvId}), ${channel.countryName} region, and ${prov.timezone} match with ${prov.coverageHours}h verified schedule.`
        : matchStatus === 'timezone_mismatch'
        ? `Channel identity matches ${channel.name}, but adapter timestamps show an alignment offset relative to ${prov.timezone}.`
        : matchStatus === 'recommended_match'
        ? `High-confidence secondary adapter matching ${channel.countryName} (${channel.feed.regionLabel}) and ${prov.timezone}.`
        : `Partial schedule coverage (${prov.coverageHours}h); ${prov.issueNote || 'some overnight blocks unconfirmed.'}`;

    const sug: EpgMatchSuggestion = {
      suggestionId: `sug-${channel.id}-${prov.providerId}`,
      providerId: prov.providerId,
      providerName: prov.providerName,
      providerChannelName: channel.name,
      exactXmltvId: prov.xmltvId,
      providerChannelId: `${prov.providerId}:${channel.id.replace('.', '_')}`,
      countryCode: channel.countryCode,
      countryName: channel.countryName,
      countryFlag: channel.countryFlag,
      language: channel.language,
      regionalFeed: channel.feed.regionLabel,
      timezone: prov.timezone,
      timezoneOffsetHours: prov.timezoneOffsetHours,
      identityConfidence,
      scheduleAvailable,
      scheduleCoverageHours: prov.coverageHours,
      availableScheduleDates: getDateLabelsForHours(prov.coverageHours),
      currentProgramme: current
        ? { title: current.title, startTime: current.startTime, endTime: current.endTime }
        : null,
      upcomingProgramme: next
        ? { title: next.title, startTime: next.startTime, endTime: next.endTime }
        : null,
      lastSuccessfulRetrieval: prov.lastFetchedAt,
      matchStatus,
      matchReason: reason,
      rankScore: 0,
      provenance: 'demo',
    };
    sug.rankScore = computeSuggestionRankScore(channel, sug);
    suggestions.push(sug);
  });

  // 2. Add a realistic candidate if channel currently has NO providers (so Review/Manual users have actionable choices)
  if (channel.epgProviders.length === 0) {
    const candidateProvider =
      channel.countryCode === 'JP'
        ? { id: 'epgshare', name: 'EPGShare' }
        : channel.countryCode === 'DE'
        ? { id: 'iptv-org', name: 'IPTV-org' }
        : channel.countryCode === 'US'
        ? { id: 'tvpassport', name: 'TVPassport' }
        : { id: 'iptv-org', name: 'IPTV-org' };

    const isMissingScheduleOnly = !channel.id.includes('ClassicalHarmony');
    const sug: EpgMatchSuggestion = {
      suggestionId: `sug-${channel.id}-candidate`,
      providerId: candidateProvider.id,
      providerName: candidateProvider.name,
      providerChannelName: `${channel.name} (${channel.scope === 'local' ? 'Regional' : 'National'})`,
      exactXmltvId: channel.xmltvChannelId,
      providerChannelId: `${candidateProvider.id}:${channel.id.toLowerCase()}`,
      countryCode: channel.countryCode,
      countryName: channel.countryName,
      countryFlag: channel.countryFlag,
      language: channel.language,
      regionalFeed: channel.feed.regionLabel,
      timezone: channel.feed.timezone,
      timezoneOffsetHours: channel.feed.timezoneOffsetHours,
      identityConfidence: isMissingScheduleOnly ? 86 : 64,
      scheduleAvailable: false,
      scheduleCoverageHours: 0,
      availableScheduleDates: [],
      currentProgramme: null,
      upcomingProgramme: null,
      lastSuccessfulRetrieval: null,
      matchStatus: isMissingScheduleOnly ? 'missing_schedule' : 'possible_match',
      matchReason: isMissingScheduleOnly
        ? `Provider recognizes ${channel.id} identity (86%), but upstream guide returned 0 verified programme blocks.`
        : `Name similarity candidate in ${channel.countryName}, awaiting manual verification and schedule probe.`,
      rankScore: 0,
      provenance: 'demo',
    };
    sug.rankScore = computeSuggestionRankScore(channel, sug);
    suggestions.push(sug);
  }

  // 3. Always include realistic regional / timezone / cross-country trap candidates so users see Smart Matching in action
  const shiftedOffset = channel.feed.timezoneOffsetHours - 3;
  const shiftedRegionalLabel =
    channel.countryCode === 'US' || channel.countryCode === 'CA'
      ? 'West Coast / Pacific (-3h)'
      : `${channel.feed.regionLabel} (+1h Timeshift)`;
  const shiftedSuggestion: EpgMatchSuggestion = {
    suggestionId: `sug-${channel.id}-timeshift`,
    providerId: 'roku',
    providerName: 'Roku / Regional Mirror',
    providerChannelName: `${channel.name} ${channel.countryCode === 'US' ? 'West' : '+1'}`,
    exactXmltvId: `${channel.id.split('.')[0]}West.${channel.countryCode.toLowerCase()}`,
    providerChannelId: `roku:${channel.id.split('.')[0].toLowerCase()}-shift`,
    countryCode: channel.countryCode,
    countryName: channel.countryName,
    countryFlag: channel.countryFlag,
    language: channel.language,
    regionalFeed: shiftedRegionalLabel,
    timezone: channel.countryCode === 'US' ? 'America/Los_Angeles' : channel.feed.timezone,
    timezoneOffsetHours: shiftedOffset,
    identityConfidence: 78,
    scheduleAvailable: true,
    scheduleCoverageHours: 72,
    availableScheduleDates: getNextThreeDayLabels(),
    currentProgramme: current
      ? {
          title: `${current.title} (Delayed Feed)`,
          startTime: new Date(new Date(current.startTime).getTime() + 3 * 3600 * 1000).toISOString(),
          endTime: new Date(new Date(current.endTime).getTime() + 3 * 3600 * 1000).toISOString(),
        }
      : {
          title: 'Regional Delayed Broadcast',
          startTime: new Date().toISOString(),
          endTime: new Date(Date.now() + 3600 * 1000).toISOString(),
        },
    upcomingProgramme: next
      ? {
          title: `${next.title} (Delayed Feed)`,
          startTime: new Date(new Date(next.startTime).getTime() + 3 * 3600 * 1000).toISOString(),
          endTime: new Date(new Date(next.endTime).getTime() + 3 * 3600 * 1000).toISOString(),
        }
      : null,
    lastSuccessfulRetrieval: new Date(Date.now() - 45 * 60000).toISOString(),
    matchStatus:
      channel.countryCode === 'US' || channel.countryCode === 'CA'
        ? 'regional_mismatch'
        : 'timezone_mismatch',
    matchReason: `Channel name matches "${channel.name}", but regional feed (${shiftedRegionalLabel}) and UTC offset differ by 3h — blocked from automatic assignment.`,
    rankScore: 0,
    provenance: 'demo',
  };
  shiftedSuggestion.rankScore = computeSuggestionRankScore(channel, shiftedSuggestion);
  suggestions.push(shiftedSuggestion);

  // 4. Foreign country namesake mismatch example
  const otherCountryCode =
    channel.countryCode === 'GB'
      ? 'AU'
      : channel.countryCode === 'ES'
      ? 'MX'
      : channel.countryCode === 'DE'
      ? 'CH'
      : 'GB';
  const otherCountry = COUNTRY_MAP[otherCountryCode] ?? COUNTRY_MAP.GB;
  const foreignSuggestion: EpgMatchSuggestion = {
    suggestionId: `sug-${channel.id}-foreign`,
    providerId: 'epgshare',
    providerName: 'EPGShare International',
    providerChannelName: `${channel.name} (${otherCountry.code})`,
    exactXmltvId: `${channel.id.split('.')[0]}.${otherCountry.code.toLowerCase()}`,
    providerChannelId: `epgshare:${channel.id.split('.')[0].toLowerCase()}.${otherCountry.code.toLowerCase()}`,
    countryCode: otherCountry.code,
    countryName: otherCountry.name,
    countryFlag: otherCountry.flag,
    language: channel.language,
    regionalFeed: `${otherCountry.name} Domestic`,
    timezone: otherCountry.defaultTimezone,
    timezoneOffsetHours: 0,
    identityConfidence: 44,
    scheduleAvailable: true,
    scheduleCoverageHours: 48,
    availableScheduleDates: getDateLabelsForHours(48),
    currentProgramme: {
      title: `${otherCountry.name} Regional Programming`,
      startTime: new Date().toISOString(),
      endTime: new Date(Date.now() + 3600 * 1000).toISOString(),
    },
    upcomingProgramme: {
      title: `${otherCountry.name} Evening Bulletin`,
      startTime: new Date(Date.now() + 3600 * 1000).toISOString(),
      endTime: new Date(Date.now() + 7200 * 1000).toISOString(),
    },
    lastSuccessfulRetrieval: new Date(Date.now() - 90 * 60000).toISOString(),
    matchStatus: 'country_mismatch',
    matchReason: `Similar channel title in ${otherCountry.name}, but country (${otherCountry.code} vs ${channel.countryCode}) and broadcast market do not match.`,
    rankScore: 0,
    provenance: 'demo',
  };
  foreignSuggestion.rankScore = computeSuggestionRankScore(channel, foreignSuggestion);
  suggestions.push(foreignSuggestion);

  // Merge custom user-added suggestions
  for (const custom of extraCustomSuggestions) {
    suggestions.push({
      ...custom,
      rankScore: computeSuggestionRankScore(channel, custom),
    });
  }

  return suggestions.sort((a, b) => b.rankScore - a.rankScore);
}

/**
 * Searches demonstration EPG catalog for manual alternative EPG mapping queries.
 */
export function searchManualEpgCandidates(
  channel: Channel,
  query: string
): EpgMatchSuggestion[] {
  const q = query.trim().toLowerCase();
  const base = buildSmartEpgSuggestions(channel, channel.customSuggestions);
  if (!q) return base;

  const extraPool: EpgMatchSuggestion[] = [
    {
      suggestionId: `sug-manual-${channel.id}-tvinsider`,
      providerId: 'tvinsider',
      providerName: 'TV Insider',
      providerChannelName: `${channel.name} HD`,
      exactXmltvId: channel.xmltvChannelId,
      providerChannelId: `tvinsider:${channel.id.toLowerCase()}`,
      countryCode: channel.countryCode,
      countryName: channel.countryName,
      countryFlag: channel.countryFlag,
      language: channel.language,
      regionalFeed: `${channel.feed.regionLabel} HD`,
      timezone: channel.feed.timezone,
      timezoneOffsetHours: channel.feed.timezoneOffsetHours,
      identityConfidence: 91,
      scheduleAvailable: true,
      scheduleCoverageHours: 72,
      availableScheduleDates: getNextThreeDayLabels(),
      currentProgramme: {
        title: `${channel.category} Live Broadcast`,
        startTime: new Date().toISOString(),
        endTime: new Date(Date.now() + 3600 * 1000).toISOString(),
      },
      upcomingProgramme: {
        title: `${channel.category} Feature Hour`,
        startTime: new Date(Date.now() + 3600 * 1000).toISOString(),
        endTime: new Date(Date.now() + 7200 * 1000).toISOString(),
      },
      lastSuccessfulRetrieval: new Date(Date.now() - 20 * 60000).toISOString(),
      matchStatus: 'recommended_match',
      matchReason: `Manual search matched ${channel.countryName} HD feed on TV Insider with 72h schedule.`,
      rankScore: 88,
      provenance: 'demo',
    },
    {
      suggestionId: `sug-manual-${channel.id}-gatotv`,
      providerId: 'gatotv',
      providerName: 'GatoTV',
      providerChannelName: `${channel.name} LatAm / Iberia`,
      exactXmltvId: `${channel.id.split('.')[0]}.es`,
      providerChannelId: `gatotv:${channel.id.split('.')[0].toLowerCase()}`,
      countryCode: channel.countryCode === 'ES' || channel.countryCode === 'MX' ? channel.countryCode : 'ES',
      countryName: channel.countryCode === 'MX' ? 'Mexico' : 'Spain',
      countryFlag: channel.countryCode === 'MX' ? '🇲🇽' : '🇪🇸',
      language: 'Spanish',
      regionalFeed: 'Iberia / LatAm Feed',
      timezone: 'Europe/Madrid',
      timezoneOffsetHours: 1,
      identityConfidence: channel.language === 'Spanish' ? 89 : 52,
      scheduleAvailable: true,
      scheduleCoverageHours: 48,
      availableScheduleDates: getDateLabelsForHours(48),
      currentProgramme: {
        title: 'Programación Regional',
        startTime: new Date().toISOString(),
        endTime: new Date(Date.now() + 3600 * 1000).toISOString(),
      },
      upcomingProgramme: null,
      lastSuccessfulRetrieval: new Date(Date.now() - 55 * 60000).toISOString(),
      matchStatus: channel.language === 'Spanish' ? 'possible_match' : 'country_mismatch',
      matchReason:
        channel.language === 'Spanish'
          ? 'Matches Spanish-language regional directory; verify feed timezone before locking.'
          : 'Country and language mismatch with target channel.',
      rankScore: channel.language === 'Spanish' ? 68 : 20,
      provenance: 'demo',
    },
  ];

  const combined = [...base, ...extraPool];
  return combined.filter((s) => {
    const hay = `${s.providerName} ${s.providerChannelName} ${s.exactXmltvId} ${s.providerChannelId} ${s.countryName} ${s.regionalFeed} ${s.language}`.toLowerCase();
    return hay.includes(q);
  });
}

/**
 * Resolves the effective EPG mapping configuration for a playlist item
 * (using the playlist's independent override if set, or falling back to channel default).
 */
export function resolvePlaylistItemEpgConfig(
  channel: Channel,
  item?: PlaylistItem
): ChannelEpgMappingConfig {
  if (item?.epgOverride) {
    return item.epgOverride;
  }

  const selectedProv =
    channel.epgProviders.find((p) => p.providerId === channel.selectedEpgProviderId) ??
    channel.epgProviders[0];

  const defaultStatus: EpgMatchStatus =
    channel.epgMatchStatus ??
    (channel.epgStatus === 'missing' || channel.epgStatus === 'not_tested'
      ? 'missing_schedule'
      : channel.epgIssue === 'timezone_mismatch'
      ? 'timezone_mismatch'
      : channel.epgStatus === 'verified'
      ? 'exact_match'
      : 'possible_match');

  return {
    selectedSuggestionId: selectedProv ? `sug-${channel.id}-${selectedProv.providerId}` : null,
    providerId: selectedProv?.providerId ?? null,
    providerName: selectedProv?.providerName ?? null,
    providerChannelName: channel.name,
    exactXmltvId: selectedProv?.xmltvId ?? channel.xmltvChannelId,
    providerChannelId: selectedProv
      ? `${selectedProv.providerId}:${channel.id.replace('.', '_')}`
      : undefined,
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
}

/**
 * Evaluates a channel under an Automatic Matching Mode policy.
 * Never automatically assigns a known incompatible regional/country/timezone mismatch.
 * Respects locked mappings unconditionally.
 */
export function evaluateAutoMatchForChannel(
  channel: Channel,
  mode: EpgMatchingMode,
  existingConfig: ChannelEpgMappingConfig
): {
  action: 'skipped_locked' | 'assigned_exact' | 'awaiting_review' | 'manual_only' | 'no_compatible_match';
  nextConfig: ChannelEpgMappingConfig;
  bestSuggestion: EpgMatchSuggestion | null;
} {
  if (existingConfig.locked) {
    return {
      action: 'skipped_locked',
      nextConfig: existingConfig,
      bestSuggestion: null,
    };
  }

  if (mode === 'manual') {
    return {
      action: 'manual_only',
      nextConfig: existingConfig,
      bestSuggestion: null,
    };
  }

  const suggestions = buildSmartEpgSuggestions(channel, channel.customSuggestions);
  const compatible = suggestions.filter(
    (s) =>
      s.matchStatus !== 'regional_mismatch' &&
      s.matchStatus !== 'country_mismatch' &&
      s.matchStatus !== 'timezone_mismatch' &&
      s.matchStatus !== 'unverified_source'
  );

  const bestExact = compatible.find(
    (s) =>
      (s.matchStatus === 'exact_match' || s.matchStatus === 'recommended_match') &&
      s.identityConfidence >= 90 &&
      s.scheduleAvailable
  );

  if (mode === 'automatic') {
    if (!bestExact) {
      return {
        action: 'no_compatible_match',
        nextConfig: existingConfig,
        bestSuggestion: compatible[0] ?? null,
      };
    }

    return {
      action: 'assigned_exact',
      bestSuggestion: bestExact,
      nextConfig: {
        ...existingConfig,
        selectedSuggestionId: bestExact.suggestionId,
        providerId: bestExact.providerId,
        providerName: bestExact.providerName,
        providerChannelName: bestExact.providerChannelName,
        exactXmltvId: bestExact.exactXmltvId,
        providerChannelId: bestExact.providerChannelId,
        regionalFeed: bestExact.regionalFeed,
        timezone: bestExact.timezone,
        timezoneOffsetHours: bestExact.timezoneOffsetHours,
        matchStatus: bestExact.matchStatus,
        identityConfidence: bestExact.identityConfidence,
        scheduleAvailable: bestExact.scheduleAvailable,
        approved: true,
        removed: false,
        lastUpdatedAt: new Date().toISOString(),
      },
    };
  }

  // Review required mode: attach top compatible suggestion but keep approved: false until user confirms
  const topCandidate = compatible[0] ?? null;
  if (!topCandidate) {
    return {
      action: 'no_compatible_match',
      nextConfig: existingConfig,
      bestSuggestion: null,
    };
  }

  return {
    action: 'awaiting_review',
    bestSuggestion: topCandidate,
    nextConfig: {
      ...existingConfig,
      selectedSuggestionId: topCandidate.suggestionId,
      providerId: topCandidate.providerId,
      providerName: topCandidate.providerName,
      providerChannelName: topCandidate.providerChannelName,
      exactXmltvId: topCandidate.exactXmltvId,
      providerChannelId: topCandidate.providerChannelId,
      regionalFeed: topCandidate.regionalFeed,
      timezone: topCandidate.timezone,
      timezoneOffsetHours: topCandidate.timezoneOffsetHours,
      matchStatus: topCandidate.matchStatus,
      identityConfidence: topCandidate.identityConfidence,
      scheduleAvailable: topCandidate.scheduleAvailable,
      approved: false,
      removed: false,
      lastUpdatedAt: new Date().toISOString(),
    },
  };
}
