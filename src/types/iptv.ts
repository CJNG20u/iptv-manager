export type PageId =
  | 'dashboard'
  | 'discover'
  | 'playlists'
  | 'epg'
  | 'deployments'
  | 'logs'
  | 'settings';

export type ThemeId = 'midnight' | 'emerald' | 'oled' | 'light';
export type ThemeMode = ThemeId | 'dark' | 'system';

export type ApiConnectionMode = 'backend';

export type DataProvenance = 'verified_backend';

export type ChannelCategory =
  | 'Movies'
  | 'Entertainment'
  | 'Series'
  | 'Kids'
  | 'Family'
  | 'Documentary'
  | 'Lifestyle'
  | 'Cooking'
  | 'Sports'
  | 'News'
  | 'Music'
  | 'General'
  | 'Education'
  | 'Comedy'
  | 'Classic';

export const ALL_CATEGORIES: ChannelCategory[] = [
  'Movies',
  'Entertainment',
  'Series',
  'Kids',
  'Family',
  'Documentary',
  'Lifestyle',
  'Cooking',
  'Sports',
  'News',
  'Music',
  'General',
  'Education',
  'Comedy',
  'Classic',
];

export type StreamStatus = 'verified' | 'unavailable' | 'not_tested' | 'reachable' | 'timeout' | 'unsupported' | 'authentication_required';
export type EpgStatus = 'verified' | 'potential' | 'partial' | 'missing' | 'not_tested';
export type EpgClassification = 'verified' | 'partial' | 'missing' | 'expired';
export type EpgConfidence = 'high' | 'medium' | 'low' | 'unverified';
export type EpgAgreement = 'agreed' | 'conflict' | 'partial' | 'duplicate' | 'single' | 'insufficient';
export type EpgAuditStatus = 'current' | 'stale' | 'not_audited';

export interface EpgContributor {
  providerId: string;
  providerChannelId: string;
  shiftHours: number;
}

export interface EpgProviderComparison {
  providerId: string;
  providerChannelId: string;
  overlap: number;
  agreementPct: number | null;
  outcome: 'agreed' | 'conflict' | 'partial' | 'insufficient';
}

export interface EpgConfidenceEvidence {
  code: string;
  label: string;
  detail: string;
}

export interface EpgMismatchWarning extends EpgConfidenceEvidence {
  severity: 'info' | 'warning' | 'critical';
}
export type StreamResolution = '4K' | '1080p' | '720p' | '576i' | '480p' | 'Unknown';
export type ChannelScope = 'national' | 'local' | 'unknown';

// Smart EPG Matching Types
export type EpgMatchStatus =
  | 'exact_match'
  | 'recommended_match'
  | 'possible_match'
  | 'regional_mismatch'
  | 'country_mismatch'
  | 'timezone_mismatch'
  | 'missing_schedule'
  | 'unverified_source';

export type EpgMatchingMode = 'automatic' | 'review_required' | 'manual';

export interface EpgMatchSuggestion {
  programmes?: EpgProgramme[];

  suggestionId: string;
  providerId: string;
  providerName: string;
  providerChannelName: string;
  exactXmltvId: string;
  providerChannelId: string;
  countryCode: string;
  countryName: string;
  countryFlag: string;
  language: string;
  regionalFeed: string;
  timezone: string;
  timezoneOffsetHours: number;
  // Identity matching confidence (0-100), explicitly distinct from schedule availability
  identityConfidence: number;
  scheduleAvailable: boolean;
  scheduleCoverageHours: number;
  availableScheduleDates: string[];
  currentProgramme: {
    title: string;
    startTime: string;
    endTime: string;
  } | null;
  upcomingProgramme: {
    title: string;
    startTime: string;
    endTime: string;
  } | null;
  lastSuccessfulRetrieval: string | null;
  matchStatus: EpgMatchStatus;
  matchReason: string;
  rankScore: number;
  isCustom?: boolean;
  customXmltvUrl?: string;
  provenance: DataProvenance;
}

export interface ChannelEpgMappingConfig {
  selectedSuggestionId: string | null;
  providerId: string | null;
  providerName: string | null;
  providerChannelName?: string;
  exactXmltvId: string;
  providerChannelId?: string;
  regionalFeed?: string;
  timezone?: string;
  timezoneOffsetHours?: number;
  customXmltvUrl?: string | null;
  fallbackProviderIds: string[];
  locked: boolean;
  approved: boolean;
  removed: boolean;
  userVerified?: boolean;
  verifiedMappingId?: string;
  confirmMappingId?: string;
  matchStatus: EpgMatchStatus;
  identityConfidence: number;
  scheduleAvailable: boolean;
  lastUpdatedAt: string;
}

export interface CountryInfo {
  code: string;
  name: string;
  flag: string;
  region: 'Europe' | 'Americas' | 'Asia-Pacific' | 'Middle East & Africa';
  defaultTimezone: string;
}

export interface StreamSource {
  id: string;
  label: string;
  url: string;
  format: 'HLS' | 'MPEG-TS' | 'DASH' | 'MP4';
  resolution: StreamResolution;
  bitrateKbps?: number;
  codec: string;
  status: StreamStatus;
  latencyMs?: number;
  lastCheckedAt?: string;
  errorMessage?: string;
  // Additive adaptive-validation telemetry persisted by the worker.
  successCount?: number;
  failureCount?: number;
  consecutiveFailures?: number;
  reliabilityScore?: number;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  nextValidationAt?: string;
  validationIntervalHours?: number;
}

export interface StreamReliability {
  score: number;
  status: StreamStatus;
  successes: number;
  failures: number;
  consecutiveFailures: number;
  latencyMs?: number | null;
  lastCheckedAt?: string | null;
  lastSuccessAt?: string | null;
  lastFailureAt?: string | null;
  nextValidationAt?: string | null;
  unstable: boolean;
  verifiedStreams: number;
  sourceCount: number;
  bestStreamId?: string | null;
}

export interface EpgProviderMatch {
  providerSite?: string;
  providerChannelId?: string;
  providerId: string;
  providerName: string;
  xmltvId: string;
  timezone: string;
  timezoneOffsetHours: number;
  coverageHours: number;
  matchConfidence: number; // 0-100
  status: 'verified' | 'partial' | 'incomplete';
  lastFetchedAt: string;
  issueNote?: string;
}

export interface EpgProgramme {
  id: string;
  channelId: string;
  title: string;
  subtitle?: string;
  description: string;
  category: string;
  startTime: string; // ISO timestamp
  endTime: string; // ISO timestamp
  durationMin: number;
  episodeNum?: string;
  rating?: string;
  isLive?: boolean;
  providerName: string;
}

export interface ChannelFeed {
  feedId: string;
  feedName: string;
  regionLabel: string;
  countryCode?: string;
  countryName?: string;
  countryFlag?: string;
  countryCodes?: string[];
  regionCodes?: string[];
  broadcastArea?: string[];
  isInternational?: boolean;
  timezone: string;
  timezoneOffsetHours: number;
  isPrimary: boolean;
}

export interface Channel {
  logoUrl?: string;
  epgOverride?: ChannelEpgMappingConfig;
  id: string; // e.g., "BBCNews.uk"
  name: string;
  network?: string;
  logoText: string;
  logoAccent: string; // Hex color for studio monogram emblem
  logoBg: string;
  countryCode: string;
  countryName: string;
  countryFlag: string;
  category: ChannelCategory;
  language: string;
  scope: ChannelScope;
  feed: ChannelFeed;
  resolution: StreamResolution;
  streamStatus: StreamStatus;
  epgStatus: EpgStatus;
  epgClassification?: EpgClassification;
  epgConfidence?: EpgConfidence;
  epgConfidenceScore?: number;
  epgConfidenceEvidence?: EpgConfidenceEvidence[];
  epgMismatchWarnings?: EpgMismatchWarning[];
  epgPotentialMismatch?: boolean;
  epgAgreement?: EpgAgreement;
  epgIndependentSources?: number;
  epgUserVerified?: boolean;
  epgAuditedAt?: string;
  epgAuditStatus?: EpgAuditStatus;
  epgMappingId?: string | null;
  epgContributors?: EpgContributor[];
  epgProviderComparisons?: EpgProviderComparison[];
  epgLocked?: boolean;
  epgVerificationReason?: string | null;
  selectedStreamId: string;
  streams: StreamSource[];
  streamReliability?: StreamReliability;
  bestStreamId?: string;
  selectedEpgProviderId: string | null;
  epgProviders: EpgProviderMatch[];
  xmltvChannelId: string;
  scheduleDurationHours: number; // 0 if missing
  currentProgramme?: EpgProgramme | null;
  upcomingProgramme?: EpgProgramme | null;
  hasCurrentProgramme?: boolean;
  hasUpcomingProgramme?: boolean;
  scheduleStartTime?: string | null;
  scheduleEndTime?: string | null;
  lastValidatedAt?: string;
  epgIssue?: 'none' | 'missing' | 'incomplete_gaps' | 'timezone_mismatch';
  // Smart EPG Matching state at channel level
  epgMappingLocked?: boolean;
  epgMatchStatus?: EpgMatchStatus;
  epgIdentityConfidence?: number;
  epgApproved?: boolean;
  epgFallbackProviderIds?: string[];
  customSuggestions?: EpgMatchSuggestion[];
  provenance: DataProvenance;
}

export interface WorkspaceEpgChannel extends Channel {
  playlistIds: string[];
}

export interface WorkspaceEpgPage {
  channels: WorkspaceEpgChannel[];
  total: number;
  page: number;
  pageSize: number;
  pages: number;
  more: boolean;
}

export interface VerifiedAdditionPreview {
  selected: number;
  existing: number;
  repeated: number;
  newCount: number;
  newIds: string[];
  working: number;
  unavailable: number;
  untested: number;
  unverified: number;
  workingNew: number;
  unavailableNew: number;
  untestedNew: number;
  unverifiedNew: number;
  finalCount: number;
  playlistUpdatedAt: string;
}

export interface VerifiedAdditionResult {
  playlist: Playlist;
  added: number;
  channels: Channel[];
  jobs: BackgroundJob[];
}

export type PlaylistOrganization = 'country_category' | 'category' | 'country' | 'folder' | 'ungrouped';
export type PlaylistOrganizationMode = 'country' | 'category' | 'country_category_hierarchy' | 'custom';

export interface PlaylistAssignment {
  organization: PlaylistOrganization;
  folderId?: string;
}

export interface PlaylistFolder {
  id: string;
  name: string;
  parentId: string | null;
}

export interface PlaylistItem {
  enabled?: boolean;
  customLogoUrl?: string;
  streamLocked?: boolean;
  fallbackStreamIds?: string[];
  itemId: string;
  channelId: string;
  order: number;
  customName?: string;
  customGroup?: string;
  organization?: PlaylistOrganization;
  folderId?: string | null;
  customLogoText?: string;
  customLogoAccent?: string;
  preferredStreamId?: string;
  preferredEpgProviderId?: string;
  // Independent per-playlist Smart EPG Mapping override
  epgOverride?: ChannelEpgMappingConfig;
}

export interface Playlist {
  id: string;
  name: string;
  description: string;
  slug: string;
  coverAccent: string;
  iconName: 'tv' | 'globe' | 'film' | 'trophy' | 'newspaper' | 'sparkles' | 'layers';
  epgMatchingMode?: EpgMatchingMode;
  organizationMode?: PlaylistOrganizationMode;
  items: PlaylistItem[];
  folders?: PlaylistFolder[];
  createdAt: string;
  updatedAt: string;
  provenance: DataProvenance;
}

export interface DeploymentVersion {
  versionId: string;
  versionNumber: number;
  createdAt: string;
  channelCount: number;
  epgCoveragePct: number;
  workingStreams: number;
  note: string;
  itemSnapshot: PlaylistItem[];
}

export type RefreshIntervalHours = 6 | 12 | 24;
export type EpgDurationDays = 1 | 3 | 7;
export type SelfHealingMode = 'stream' | 'stream_epg' | 'epg';
export type SelfHealingChannelState = 'active' | 'pending' | 'excluded' | 'recovering';

export interface SelfHealingChannelStatus {
  itemId: string;
  channelId: string;
  channelName: string;
  state: SelfHealingChannelState;
  reason: string;
  excludedAt?: string;
  restoredAt?: string;
  lastSuccessAt?: string;
  lastRetryAt?: string;
  lastFailureAt?: string;
  lastEpgSuccessAt?: string;
  lastEvaluatedAt?: string;
  streamStatus?: string;
  epgStatus?: string;
}

export interface SelfHealingEvent {
  itemId: string;
  name: string;
  event: 'excluded' | 'restored';
  reason: string;
  at: string;
}

export interface Deployment {
  id: string;
  playlistId: string;
  name: string;
  slug: string;
  autoStreamUpdates: boolean;
  autoEpgUpdates: boolean;
  autoFailover?: boolean;
  refreshIntervalHours: RefreshIntervalHours;
  epgDurationDays: EpgDurationDays;
  preserveLastKnownGood: boolean;
  selfHealingEnabled?: boolean;
  selfHealingMode?: SelfHealingMode;
  selfHealingState?: Record<string, SelfHealingChannelStatus>;
  selfHealingEvents?: SelfHealingEvent[];
  selfHealingUpdatedAt?: string;
  accessTokenEnabled: boolean;
  accessToken: string;
  status: 'active' | 'paused' | 'refreshing' | 'error';
  channelCount: number;
  workingStreams: number;
  epgCoveragePct: number;
  lastRefreshedAt: string;
  nextScheduledRefreshAt: string;
  createdAt: string;
  updatedAt: string;
  currentVersion: number;
  versions: DeploymentVersion[];
  provenance: DataProvenance;
}

export type JobType =
  | 'channel_discovery'
  | 'stream_validation'
  | 'stream_revalidation'
  | 'find_working_channels'
  | 'epg_retrieval'
  | 'epg_audit'
  | 'deployment_refresh'
  | 'playlist_validation'
  | 'smart_epg_matching';

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'paused';

export interface BackgroundJob {
  id: string;
  type: JobType;
  title: string;
  detail: string;
  status: JobStatus;
  progress: number; // 0-100
  processedItems: number;
  totalItems: number;
  startedAt: string;
  completedAt?: string;
  relatedId?: string;
  summary?: string;
  deduplicated?: boolean;
}

export interface DiscoveryPreview {
  mode: 'selected' | 'filters';
  kind: 'find_working_channels' | 'channel_discovery';
  batchSize: number;
  exhaustive: boolean;
  total: number;
  withStreams: number;
  withEpgMappings: number;
  alreadyVerified: number;
  excluded: number;
  eligible: number;
  batches: number;
  eligibleIdsCount: number;
}

export interface DiscoverySummary {
  runId: string;
  jobId?: string;
  kind?: 'find_working_channels' | 'channel_discovery';
  title?: string;
  state?: 'active' | 'paused' | 'done' | 'cancelled';
  scope?: Record<string, unknown>;
  batchSize: number;
  currentBatch: number;
  totalBatches: number;
  eligible: number;
  processed: number;
  workingStreams: number;
  verifiedEpg: number;
  bothVerified: number;
  failedStreams: number;
  missingEpg: number;
  potentialEpg?: number;
  cachedReused: number;
  unstableStreams?: number;
  failoverAvailable?: number;
  revalidatedStreams?: number;
  remaining: number;
  progress: number;
  provider: string;
  elapsedMs: number;
  estimatedRemainingMs?: number | null;
  updatedAt?: string;
}

export interface PlaylistEpgCoverage {
  itemId: string;
  playlistId: string;
  channelId: string;
  countryCode: string;
  status: 'verified' | 'potential' | 'partial' | 'missing';
  classification?: EpgClassification;
  providerId?: string | null;
  providerName?: string | null;
  xmltvId?: string | null;
  confidence?: EpgConfidence;
  confidenceScore?: number;
  confidenceEvidence?: EpgConfidenceEvidence[];
  mismatchWarnings?: EpgMismatchWarning[];
  agreement?: EpgAgreement;
  providerComparisons?: EpgProviderComparison[];
  contributors?: EpgContributor[];
  mappingId?: string | null;
  auditStatus?: EpgAuditStatus;
  auditedAt?: string | null;
  potentialMismatch?: boolean;
  userVerified?: boolean;
  lastRefresh?: string | null;
  locked: boolean;
}

export interface DiscoveryResult {
  id: string;
  name: string;
  countryCode: string;
  countryFlag: string;
  category: string;
  streamStatus: StreamStatus;
  streamVerified: boolean;
  selectedStreamVerified?: boolean;
  streamId?: string;
  selectedStreamId?: string;
  failoverAvailable?: boolean;
  reliabilityScore?: number;
  latencyMs?: number | null;
  lastCheckedAt?: string | null;
  nextValidationAt?: string | null;
  unstable?: boolean;
  revalidated?: boolean;
  epgStatus: EpgStatus;
  epgVerified: boolean;
  bothVerified: boolean;
  cached: boolean;
  provider: string;
  checkedAt: string;
}

export type LogSeverity = 'info' | 'success' | 'warning' | 'error';
export type LogCategory = 'Discovery' | 'Streams' | 'EPG' | 'Deployment' | 'System';

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  severity: LogSeverity;
  category: LogCategory;
  title: string;
  message: string;
  relatedId?: string;
  details?: Record<string, string | number | boolean>;
}

export interface EpgProviderConfig {
  id: string;
  name: string;
  type: 'builtin' | 'custom_xmltv';
  enabled: boolean;
  priority: number;
  regions: string;
  url?: string;
  status: 'ready' | 'rate_limited' | 'disabled';
  channelsSupported: number;
}

export interface AppSettings {
  theme: ThemeMode;
  apiMode: ApiConnectionMode;
  apiBasePath: string; // relative path e.g. "/api/v1"
  serverBaseUrl: string; // e.g. "http://192.168.1.50:8080"
  defaultCountryCode: string;
  defaultLanguage: string;
  defaultEpgDurationDays: EpgDurationDays;
  autoRefreshIntervalHours: RefreshIntervalHours;
  streamValidationTimeoutSec: number;
  concurrentValidationLimit: number;
  streamRevalidateWorkingHours: number;
  streamRevalidateUnstableHours: number;
  streamFailedBackoffMinutes: number;
  streamFailedBackoffMaxHours: number;
  epgAuditEnabled?: boolean;
  epgAuditIntervalHours?: number;
  includeInternationalFeeds: boolean;
  epgMatchingMode: EpgMatchingMode;
  authEnabled: boolean;
  authUsername: string;
  epgProviders: EpgProviderConfig[];
  lastAutoRefreshAt: string;
  nextScheduledRefreshAt: string;
}

export interface PlaylistValidationReport {
  playlistId: string;
  checkedAt: string;
  totalChannels: number;
  workingStreams: number;
  unavailableStreams: number;
  untestedStreams: number;
  verifiedEpgChannels: number;
  partialEpgChannels: number;
  missingEpgChannels: number;
  epgCoveragePct: number;
  duplicateChannelIds: string[];
  warnings: string[];
}
