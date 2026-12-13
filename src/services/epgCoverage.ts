import type { PlaylistEpgCoverage } from '../types/iptv';

export type CoverageFilter =
  | { type: 'all' }
  | { type: 'status'; value: PlaylistEpgCoverage['status'] }
  | { type: 'confidence'; value: NonNullable<PlaylistEpgCoverage['confidence']> }
  | { type: 'mismatch' }
  | { type: 'country' | 'provider'; value: string };

export function coverageStats(rows: PlaylistEpgCoverage[]) {
  const countries = new Map<string, { total: number; verified: number }>();
  const providers = new Map<string, { name: string; verified: number }>();
  const counts = { verified: 0, partial: 0, potential: 0, missing: 0 };
  const confidence = { high: 0, medium: 0, low: 0, unverified: 0, mismatch: 0, userVerified: 0 };
  let lastRefresh: string | null = null;
  for (const row of rows) {
    counts[row.status]++;
    if (row.confidence) confidence[row.confidence]++;
    if (row.potentialMismatch) confidence.mismatch++;
    if (row.userVerified) confidence.userVerified++;
    const country = countries.get(row.countryCode) ?? { total: 0, verified: 0 };
    country.total++;
    if (row.status === 'verified') {
      country.verified++;
      if (row.providerId) {
        const provider = providers.get(row.providerId) ?? { name: row.providerName || row.providerId, verified: 0 };
        provider.verified++;
        providers.set(row.providerId, provider);
      }
    }
    countries.set(row.countryCode, country);
    if (row.lastRefresh && (!lastRefresh || Date.parse(row.lastRefresh) > Date.parse(lastRefresh))) lastRefresh = row.lastRefresh;
  }
  return { ...counts, confidence, total: rows.length,
    percent: rows.length ? Math.round(counts.verified / rows.length * 100) : 0,
    countries, providers, lastRefresh };
}

export function filterCoverage(rows: PlaylistEpgCoverage[], filter: CoverageFilter) {
  switch (filter.type) {
    case 'all': return rows;
    case 'status': return rows.filter(row => row.status === filter.value);
    case 'confidence': return rows.filter(row => row.confidence === filter.value);
    case 'mismatch': return rows.filter(row => row.potentialMismatch);
    case 'country': return rows.filter(row => row.countryCode === filter.value);
    case 'provider': return rows.filter(row => row.status === 'verified' && row.providerId === filter.value);
  }
}
