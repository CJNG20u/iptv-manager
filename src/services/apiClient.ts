import type {
  Channel, EpgMatchingMode, EpgMatchSuggestion, Playlist, PlaylistValidationReport, StreamSource,
  VerifiedAdditionPreview, WorkspaceEpgPage,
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

export interface WorkspaceEpgFilters {
  q?: string;
  countries?: string[];
  category?: string;
  streamStatus?: string;
}

function workspaceEpgQuery(filters: WorkspaceEpgFilters) {
  return new URLSearchParams({
    countries: (filters.countries ?? []).join(','),
    q: filters.q ?? '',
    category: filters.category ?? 'All',
    stream_status: filters.streamStatus ?? 'All',
  });
}

export const apiClient = {
  workspaceEpgChannels(filters: WorkspaceEpgFilters, page: number, signal?: AbortSignal) {
    return request<WorkspaceEpgPage>(
      `/workspace/epg-channels?${workspaceEpgQuery(filters)}&page=${page}`, 'GET', undefined, signal);
  },
  workspaceEpgIds(filters: WorkspaceEpgFilters, signal?: AbortSignal) {
    return request<{ ids: string[]; total: number }>(
      `/workspace/epg-channels/ids?${workspaceEpgQuery(filters)}`, 'GET', undefined, signal);
  },
  previewVerifiedAdditions(playlistId: string, channelIds: string[], signal?: AbortSignal) {
    return request<VerifiedAdditionPreview>(
      `/playlists/${id(playlistId)}/items/preview`, 'POST', { channelIds }, signal);
  },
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
