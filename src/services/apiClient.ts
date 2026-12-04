import type {
  Channel, EpgMatchingMode, EpgMatchSuggestion, Playlist, PlaylistValidationReport, StreamSource,
} from '../types/iptv';

export async function request<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/v1' + path, {
    method,
    cache: 'no-store',
    signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(typeof data?.detail === 'string' ? data.detail : `Server returned HTTP ${response.status}`);
  }
  return response.json() as Promise<T>;
}

const id = encodeURIComponent;

export const apiClient = {
  testStream(channel: Channel, streamId = channel.selectedStreamId) {
    return request<Partial<StreamSource>>(
      `/channels/${id(channel.id)}/streams/${id(streamId)}/probe`, 'POST', {});
  },
  fetchSmartEpgSuggestions(channel: Channel, mode: EpgMatchingMode, q = '', signal?: AbortSignal) {
    return request<{ suggestions: EpgMatchSuggestion[] }>(
      `/epg/match/${id(channel.id)}?${new URLSearchParams({ mode, q })}`, 'GET', undefined, signal);
  },
  async searchEpgMappings(channel: Channel, query: string) {
    return (await this.fetchSmartEpgSuggestions(channel, 'manual', query)).suggestions;
  },
  findReplacementStreams(channel: Channel) {
    return request<StreamSource[]>(`/channels/${id(channel.id)}/replacements`);
  },
  async findAlternativeEpgProviders(channel: Channel) {
    const { suggestions } = await this.fetchSmartEpgSuggestions(channel, 'manual');
    return suggestions.filter(s => s.scheduleAvailable).map(s => ({
      providerId: s.suggestionId, providerName: s.providerName, xmltvId: s.exactXmltvId,
      timezone: s.timezone, timezoneOffsetHours: s.timezoneOffsetHours,
      coverageHours: s.scheduleCoverageHours, matchConfidence: s.identityConfidence,
      status: 'verified' as const, lastFetchedAt: s.lastSuccessfulRetrieval ?? '',
    }));
  },
  validatePlaylist(playlist: Playlist, _channelMap: Record<string, Channel>) {
    return request<PlaylistValidationReport>(`/playlists/${id(playlist.id)}/validate`, 'POST', {});
  },
  matchingIds(query: string, signal?: AbortSignal) {
    return request<{ ids: string[]; total: number }>(`/catalog/ids?${query}`, 'GET', undefined, signal);
  },
};
