import {
  ActivityLogEntry,
  AppSettings,
  Channel,
  ChannelCategory,
  CountryInfo,
  Deployment,
  EpgProgramme,
  EpgProviderConfig,
  EpgProviderMatch,
  EpgStatus,
  Playlist,
  StreamResolution,
  StreamStatus,
} from '../types/iptv';

export const COUNTRIES: CountryInfo[] = [
  { code: 'GB', name: 'United Kingdom', flag: '🇬🇧', region: 'Europe', defaultTimezone: 'Europe/London' },
  { code: 'DE', name: 'Germany', flag: '🇩🇪', region: 'Europe', defaultTimezone: 'Europe/Berlin' },
  { code: 'FR', name: 'France', flag: '🇫🇷', region: 'Europe', defaultTimezone: 'Europe/Paris' },
  { code: 'ES', name: 'Spain', flag: '🇪🇸', region: 'Europe', defaultTimezone: 'Europe/Madrid' },
  { code: 'IT', name: 'Italy', flag: '🇮🇹', region: 'Europe', defaultTimezone: 'Europe/Rome' },
  { code: 'NL', name: 'Netherlands', flag: '🇳🇱', region: 'Europe', defaultTimezone: 'Europe/Amsterdam' },
  { code: 'SE', name: 'Sweden', flag: '🇸🇪', region: 'Europe', defaultTimezone: 'Europe/Stockholm' },
  { code: 'NO', name: 'Norway', flag: '🇳🇴', region: 'Europe', defaultTimezone: 'Europe/Oslo' },
  { code: 'PL', name: 'Poland', flag: '🇵🇱', region: 'Europe', defaultTimezone: 'Europe/Warsaw' },
  { code: 'PT', name: 'Portugal', flag: '🇵🇹', region: 'Europe', defaultTimezone: 'Europe/Lisbon' },
  { code: 'CH', name: 'Switzerland', flag: '🇨🇭', region: 'Europe', defaultTimezone: 'Europe/Zurich' },
  { code: 'IE', name: 'Ireland', flag: '🇮🇪', region: 'Europe', defaultTimezone: 'Europe/Dublin' },
  { code: 'US', name: 'United States', flag: '🇺🇸', region: 'Americas', defaultTimezone: 'America/New_York' },
  { code: 'CA', name: 'Canada', flag: '🇨🇦', region: 'Americas', defaultTimezone: 'America/Toronto' },
  { code: 'MX', name: 'Mexico', flag: '🇲🇽', region: 'Americas', defaultTimezone: 'America/Mexico_City' },
  { code: 'BR', name: 'Brazil', flag: '🇧🇷', region: 'Americas', defaultTimezone: 'America/Sao_Paulo' },
  { code: 'AR', name: 'Argentina', flag: '🇦🇷', region: 'Americas', defaultTimezone: 'America/Buenos_Aires' },
  { code: 'JP', name: 'Japan', flag: '🇯🇵', region: 'Asia-Pacific', defaultTimezone: 'Asia/Tokyo' },
  { code: 'KR', name: 'South Korea', flag: '🇰🇷', region: 'Asia-Pacific', defaultTimezone: 'Asia/Seoul' },
  { code: 'AU', name: 'Australia', flag: '🇦🇺', region: 'Asia-Pacific', defaultTimezone: 'Australia/Sydney' },
  { code: 'NZ', name: 'New Zealand', flag: '🇳🇿', region: 'Asia-Pacific', defaultTimezone: 'Pacific/Auckland' },
  { code: 'IN', name: 'India', flag: '🇮🇳', region: 'Asia-Pacific', defaultTimezone: 'Asia/Kolkata' },
  { code: 'SG', name: 'Singapore', flag: '🇸🇬', region: 'Asia-Pacific', defaultTimezone: 'Asia/Singapore' },
  { code: 'ZA', name: 'South Africa', flag: '🇿🇦', region: 'Middle East & Africa', defaultTimezone: 'Africa/Johannesburg' },
];

export const COUNTRY_MAP: Record<string, CountryInfo> = Object.fromEntries(
  COUNTRIES.map((c) => [c.code, c])
);

export const DEFAULT_EPG_PROVIDERS: EpgProviderConfig[] = [
  {
    id: 'iptv-org',
    name: 'IPTV-org',
    type: 'builtin',
    enabled: true,
    priority: 1,
    regions: 'Global (140+ countries)',
    status: 'demo_adapter',
    channelsSupported: 14200,
  },
  {
    id: 'tvpassport',
    name: 'TVPassport',
    type: 'builtin',
    enabled: true,
    priority: 2,
    regions: 'United States, Canada',
    status: 'demo_adapter',
    channelsSupported: 3150,
  },
  {
    id: 'ontvtonight',
    name: 'On TV Tonight',
    type: 'builtin',
    enabled: true,
    priority: 3,
    regions: 'UK, Ireland, Australia, US, CA',
    status: 'demo_adapter',
    channelsSupported: 2840,
  },
  {
    id: 'tvinsider',
    name: 'TV Insider',
    type: 'builtin',
    enabled: true,
    priority: 4,
    regions: 'United States, Regional Feeds',
    status: 'demo_adapter',
    channelsSupported: 1960,
  },
  {
    id: 'mitv',
    name: 'Mi.tv',
    type: 'builtin',
    enabled: true,
    priority: 5,
    regions: 'Latin America, Brazil, Mexico, Argentina',
    status: 'demo_adapter',
    channelsSupported: 2480,
  },
  {
    id: 'gatotv',
    name: 'GatoTV',
    type: 'builtin',
    enabled: true,
    priority: 6,
    regions: 'Spain, Latin America',
    status: 'demo_adapter',
    channelsSupported: 1620,
  },
  {
    id: 'roku',
    name: 'Roku',
    type: 'builtin',
    enabled: true,
    priority: 7,
    regions: 'FAST Channels (Global)',
    status: 'demo_adapter',
    channelsSupported: 1180,
  },
  {
    id: 'epgshare',
    name: 'EPGShare',
    type: 'builtin',
    enabled: true,
    priority: 8,
    regions: 'Europe, Asia-Pacific, Global XMLTV',
    status: 'demo_adapter',
    channelsSupported: 9640,
  },
  {
    id: 'custom-local-xmltv',
    name: 'Custom XMLTV Source',
    type: 'custom_xmltv',
    enabled: false,
    priority: 9,
    regions: 'User-defined feeds',
    url: 'http://192.168.1.50:8080/custom/local-guide.xml',
    status: 'disabled',
    channelsSupported: 0,
  },
];

interface ChannelSeed {
  id: string;
  name: string;
  network: string;
  logoText: string;
  logoAccent: string;
  logoBg: string;
  countryCode: string;
  category: ChannelCategory;
  language: string;
  scope: 'national' | 'local';
  regionLabel: string;
  timezoneOffsetHours: number;
  resolution: StreamResolution;
  streamStatus: StreamStatus;
  epgStatus: EpgStatus;
  epgProviders: Array<{
    providerId: string;
    providerName: string;
    coverageHours: number;
    confidence: number;
    status: 'verified' | 'partial' | 'incomplete';
    issueNote?: string;
  }>;
  epgIssue?: 'none' | 'missing' | 'incomplete_gaps' | 'timezone_mismatch';
}

const CHANNEL_SEEDS: ChannelSeed[] = [
  // United Kingdom
  {
    id: 'BBCNews.uk',
    name: 'BBC News',
    network: 'BBC',
    logoText: 'BBC',
    logoAccent: '#DC2626',
    logoBg: '#271718',
    countryCode: 'GB',
    category: 'News',
    language: 'English',
    scope: 'national',
    regionLabel: 'UK National',
    timezoneOffsetHours: 0,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'ontvtonight', providerName: 'On TV Tonight', coverageHours: 72, confidence: 99, status: 'verified' },
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 97, status: 'verified' },
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 48, confidence: 94, status: 'verified' },
    ],
  },
  {
    id: 'Film4Classic.uk',
    name: 'Classic Cinema UK',
    network: 'Channel 4 Archive',
    logoText: 'CC4',
    logoAccent: '#F59E0B',
    logoBg: '#262015',
    countryCode: 'GB',
    category: 'Classic',
    language: 'English',
    scope: 'national',
    regionLabel: 'London / UK',
    timezoneOffsetHours: 0,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'ontvtonight', providerName: 'On TV Tonight', coverageHours: 72, confidence: 96, status: 'verified' },
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 92, status: 'verified' },
    ],
  },
  {
    id: 'LondonLive.uk',
    name: 'London Live Local',
    network: 'ESTV',
    logoText: 'LDN',
    logoAccent: '#38BDF8',
    logoBg: '#16222B',
    countryCode: 'GB',
    category: 'General',
    language: 'English',
    scope: 'local',
    regionLabel: 'Greater London',
    timezoneOffsetHours: 0,
    resolution: '720p',
    streamStatus: 'verified',
    epgStatus: 'partial',
    epgIssue: 'incomplete_gaps',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 24, confidence: 84, status: 'partial', issueNote: 'Missing overnight schedule blocks (01:00–05:30)' },
    ],
  },

  // Germany
  {
    id: 'DasErste.de',
    name: 'ARD Das Erste',
    network: 'ARD',
    logoText: 'ARD',
    logoAccent: '#3B82F6',
    logoBg: '#162033',
    countryCode: 'DE',
    category: 'General',
    language: 'German',
    scope: 'national',
    regionLabel: 'Germany National',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 99, status: 'verified' },
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 98, status: 'verified' },
    ],
  },
  {
    id: 'ZDFInfo.de',
    name: 'ZDFinfo',
    network: 'ZDF',
    logoText: 'ZDF',
    logoAccent: '#F97316',
    logoBg: '#2A1D15',
    countryCode: 'DE',
    category: 'Documentary',
    language: 'German',
    scope: 'national',
    regionLabel: 'Germany National',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 98, status: 'verified' },
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 95, status: 'verified' },
    ],
  },
  {
    id: 'KiKA.de',
    name: 'KiKA Kinderkanal',
    network: 'ARD/ZDF',
    logoText: 'KIKA',
    logoAccent: '#10B981',
    logoBg: '#142620',
    countryCode: 'DE',
    category: 'Kids',
    language: 'German',
    scope: 'national',
    regionLabel: 'Germany / Austria / CH',
    timezoneOffsetHours: 1,
    resolution: '720p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 97, status: 'verified' },
    ],
  },
  {
    id: 'MuenchenTV.de',
    name: 'München TV',
    network: 'Bavaria Local',
    logoText: 'MUC',
    logoAccent: '#60A5FA',
    logoBg: '#18212D',
    countryCode: 'DE',
    category: 'News',
    language: 'German',
    scope: 'local',
    regionLabel: 'Bavaria / Munich',
    timezoneOffsetHours: 1,
    resolution: '720p',
    streamStatus: 'verified',
    epgStatus: 'missing',
    epgIssue: 'missing',
    epgProviders: [],
  },

  // France
  {
    id: 'ArteFR.fr',
    name: 'ARTE Français',
    network: 'ARTE GEIE',
    logoText: 'ARTE',
    logoAccent: '#FB923C',
    logoBg: '#2B1D14',
    countryCode: 'FR',
    category: 'Documentary',
    language: 'French',
    scope: 'national',
    regionLabel: 'France National',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 99, status: 'verified' },
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 96, status: 'verified' },
    ],
  },
  {
    id: 'France24.fr',
    name: 'France 24',
    network: 'France Médias Monde',
    logoText: 'F24',
    logoAccent: '#0EA5E9',
    logoBg: '#14222B',
    countryCode: 'FR',
    category: 'News',
    language: 'French',
    scope: 'national',
    regionLabel: 'France / International',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 97, status: 'verified' },
    ],
  },
  {
    id: 'CuisinePlus.fr',
    name: 'Atelier Cuisine TV',
    network: 'Gastronomie Libre',
    logoText: 'ACTV',
    logoAccent: '#F43F5E',
    logoBg: '#29171B',
    countryCode: 'FR',
    category: 'Cooking',
    language: 'French',
    scope: 'national',
    regionLabel: 'France National',
    timezoneOffsetHours: 1,
    resolution: '720p',
    streamStatus: 'verified',
    epgStatus: 'partial',
    epgIssue: 'incomplete_gaps',
    epgProviders: [
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 36, confidence: 82, status: 'partial', issueNote: 'Day 3 programme titles pending upstream refresh' },
    ],
  },

  // Spain
  {
    id: 'La1TVE.es',
    name: 'RTVE La 1',
    network: 'RTVE',
    logoText: 'LA1',
    logoAccent: '#2563EB',
    logoBg: '#151E30',
    countryCode: 'ES',
    category: 'General',
    language: 'Spanish',
    scope: 'national',
    regionLabel: 'Spain Peninsula',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'gatotv', providerName: 'GatoTV', coverageHours: 72, confidence: 98, status: 'verified' },
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 96, status: 'verified' },
    ],
  },
  {
    id: 'Teledeporte.es',
    name: 'Teledeporte',
    network: 'RTVE',
    logoText: 'TDP',
    logoAccent: '#EAB308',
    logoBg: '#262214',
    countryCode: 'ES',
    category: 'Sports',
    language: 'Spanish',
    scope: 'national',
    regionLabel: 'Spain National',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'gatotv', providerName: 'GatoTV', coverageHours: 72, confidence: 95, status: 'verified' },
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 48, confidence: 91, status: 'verified' },
    ],
  },

  // Italy
  {
    id: 'RaiMovie.it',
    name: 'Rai Movie',
    network: 'RAI',
    logoText: 'RAI',
    logoAccent: '#A855F7',
    logoBg: '#22182B',
    countryCode: 'IT',
    category: 'Movies',
    language: 'Italian',
    scope: 'national',
    regionLabel: 'Italy National',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 97, status: 'verified' },
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 95, status: 'verified' },
    ],
  },
  {
    id: 'RaiScuola.it',
    name: 'Rai Scuola',
    network: 'RAI',
    logoText: 'SCU',
    logoAccent: '#14B8A6',
    logoBg: '#142624',
    countryCode: 'IT',
    category: 'Education',
    language: 'Italian',
    scope: 'national',
    regionLabel: 'Italy National',
    timezoneOffsetHours: 1,
    resolution: '720p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 94, status: 'verified' },
    ],
  },

  // Japan
  {
    id: 'NHKWorld.jp',
    name: 'NHK World-Japan',
    network: 'NHK',
    logoText: 'NHK',
    logoAccent: '#10B981',
    logoBg: '#142620',
    countryCode: 'JP',
    category: 'News',
    language: 'English',
    scope: 'national',
    regionLabel: 'Tokyo / Global Feed',
    timezoneOffsetHours: 9,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 99, status: 'verified' },
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 96, status: 'verified' },
    ],
  },
  {
    id: 'TokyoMX.jp',
    name: 'Tokyo MX 1',
    network: 'Tokyo Metropolitan TV',
    logoText: 'MX1',
    logoAccent: '#EC4899',
    logoBg: '#291722',
    countryCode: 'JP',
    category: 'Series',
    language: 'Japanese',
    scope: 'local',
    regionLabel: 'Tokyo Metro (Kanto)',
    timezoneOffsetHours: 9,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'partial',
    epgIssue: 'timezone_mismatch',
    epgProviders: [
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 48, confidence: 86, status: 'partial', issueNote: 'Detected +09:00 JST alignment offset on late-night anime block' },
    ],
  },
  {
    id: 'WashokuTV.jp',
    name: 'Washoku Kitchen HD',
    network: 'Nippon Culinary',
    logoText: 'WSH',
    logoAccent: '#F59E0B',
    logoBg: '#272115',
    countryCode: 'JP',
    category: 'Cooking',
    language: 'Japanese',
    scope: 'national',
    regionLabel: 'Japan National',
    timezoneOffsetHours: 9,
    resolution: '4K',
    streamStatus: 'verified',
    epgStatus: 'missing',
    epgIssue: 'missing',
    epgProviders: [],
  },

  // South Korea
  {
    id: 'ArirangTV.kr',
    name: 'Arirang World',
    network: 'Korea International Broadcasting',
    logoText: 'ARI',
    logoAccent: '#38BDF8',
    logoBg: '#15222C',
    countryCode: 'KR',
    category: 'Entertainment',
    language: 'English',
    scope: 'national',
    regionLabel: 'Seoul / International',
    timezoneOffsetHours: 9,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 98, status: 'verified' },
    ],
  },
  {
    id: 'KPopLive.kr',
    name: 'Seoul Music Live',
    network: 'K-Wave Public',
    logoText: 'SML',
    logoAccent: '#E879F9',
    logoBg: '#27192B',
    countryCode: 'KR',
    category: 'Music',
    language: 'Korean',
    scope: 'national',
    regionLabel: 'South Korea',
    timezoneOffsetHours: 9,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'missing',
    epgIssue: 'missing',
    epgProviders: [],
  },

  // Australia & New Zealand
  {
    id: 'ABCNews.au',
    name: 'ABC News Australia',
    network: 'ABC',
    logoText: 'ABC',
    logoAccent: '#10B981',
    logoBg: '#142620',
    countryCode: 'AU',
    category: 'News',
    language: 'English',
    scope: 'national',
    regionLabel: 'Sydney / AEST',
    timezoneOffsetHours: 10,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'ontvtonight', providerName: 'On TV Tonight', coverageHours: 72, confidence: 98, status: 'verified' },
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 96, status: 'verified' },
    ],
  },
  {
    id: 'SBSFood.au',
    name: 'SBS Food',
    network: 'SBS',
    logoText: 'SBS',
    logoAccent: '#F97316',
    logoBg: '#2B1D14',
    countryCode: 'AU',
    category: 'Cooking',
    language: 'English',
    scope: 'national',
    regionLabel: 'Australia National',
    timezoneOffsetHours: 10,
    resolution: '720p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'ontvtonight', providerName: 'On TV Tonight', coverageHours: 72, confidence: 95, status: 'verified' },
    ],
  },
  {
    id: 'TVNZDuke.nz',
    name: 'TVNZ Duke',
    network: 'TVNZ',
    logoText: 'DUKE',
    logoAccent: '#EF4444',
    logoBg: '#291717',
    countryCode: 'NZ',
    category: 'Comedy',
    language: 'English',
    scope: 'national',
    regionLabel: 'Auckland / NZST',
    timezoneOffsetHours: 12,
    resolution: '1080p',
    streamStatus: 'unavailable',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 93, status: 'verified' },
    ],
  },

  // Canada
  {
    id: 'CBCNews.ca',
    name: 'CBC News Explore',
    network: 'CBC/Radio-Canada',
    logoText: 'CBC',
    logoAccent: '#EF4444',
    logoBg: '#2A1717',
    countryCode: 'CA',
    category: 'News',
    language: 'English',
    scope: 'national',
    regionLabel: 'Toronto / Eastern',
    timezoneOffsetHours: -5,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'tvpassport', providerName: 'TVPassport', coverageHours: 72, confidence: 99, status: 'verified' },
      { providerId: 'ontvtonight', providerName: 'On TV Tonight', coverageHours: 72, confidence: 95, status: 'verified' },
    ],
  },
  {
    id: 'KnowledgeNet.ca',
    name: 'Knowledge Network',
    network: 'BC Public Educational',
    logoText: 'KNW',
    logoAccent: '#14B8A6',
    logoBg: '#142624',
    countryCode: 'CA',
    category: 'Education',
    language: 'English',
    scope: 'local',
    regionLabel: 'British Columbia',
    timezoneOffsetHours: -8,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'tvpassport', providerName: 'TVPassport', coverageHours: 72, confidence: 97, status: 'verified' },
    ],
  },
  {
    id: 'CBCComedy.ca',
    name: 'CBC Comedy FAST',
    network: 'CBC Digital',
    logoText: 'COM',
    logoAccent: '#FBBF24',
    logoBg: '#272215',
    countryCode: 'CA',
    category: 'Comedy',
    language: 'English',
    scope: 'national',
    regionLabel: 'Canada National',
    timezoneOffsetHours: -5,
    resolution: '720p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'roku', providerName: 'Roku', coverageHours: 72, confidence: 94, status: 'verified' },
      { providerId: 'tvpassport', providerName: 'TVPassport', coverageHours: 48, confidence: 91, status: 'verified' },
    ],
  },

  // United States
  {
    id: 'PBSKids.us',
    name: 'PBS Kids',
    network: 'PBS',
    logoText: 'PBSK',
    logoAccent: '#22C55E',
    logoBg: '#16271C',
    countryCode: 'US',
    category: 'Kids',
    language: 'English',
    scope: 'national',
    regionLabel: 'US East',
    timezoneOffsetHours: -5,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'tvpassport', providerName: 'TVPassport', coverageHours: 72, confidence: 99, status: 'verified' },
      { providerId: 'tvinsider', providerName: 'TV Insider', coverageHours: 72, confidence: 97, status: 'verified' },
    ],
  },
  {
    id: 'FilmRiseMovies.us',
    name: 'FilmRise Free Movies',
    network: 'FilmRise FAST',
    logoText: 'FRM',
    logoAccent: '#F59E0B',
    logoBg: '#272015',
    countryCode: 'US',
    category: 'Movies',
    language: 'English',
    scope: 'national',
    regionLabel: 'US National',
    timezoneOffsetHours: -5,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'roku', providerName: 'Roku', coverageHours: 72, confidence: 97, status: 'verified' },
      { providerId: 'tvinsider', providerName: 'TV Insider', coverageHours: 72, confidence: 93, status: 'verified' },
    ],
  },
  {
    id: 'Tastemade.us',
    name: 'Tastemade Home & Travel',
    network: 'Tastemade',
    logoText: 'TST',
    logoAccent: '#FB7185',
    logoBg: '#29181D',
    countryCode: 'US',
    category: 'Lifestyle',
    language: 'English',
    scope: 'national',
    regionLabel: 'US West',
    timezoneOffsetHours: -8,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'roku', providerName: 'Roku', coverageHours: 72, confidence: 96, status: 'verified' },
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 48, confidence: 90, status: 'verified' },
    ],
  },
  {
    id: 'ClassicArts.us',
    name: 'Retro TV Classics',
    network: 'Public Domain Broadcast',
    logoText: 'RTV',
    logoAccent: '#94A3B8',
    logoBg: '#1F2329',
    countryCode: 'US',
    category: 'Classic',
    language: 'English',
    scope: 'national',
    regionLabel: 'US East',
    timezoneOffsetHours: -5,
    resolution: '480p',
    streamStatus: 'not_tested',
    epgStatus: 'not_tested',
    epgProviders: [],
  },

  // Mexico
  {
    id: 'CanalOnce.mx',
    name: 'Canal Once',
    network: 'Instituto Politécnico Nacional',
    logoText: '11',
    logoAccent: '#EC4899',
    logoBg: '#291722',
    countryCode: 'MX',
    category: 'Family',
    language: 'Spanish',
    scope: 'national',
    regionLabel: 'Mexico City / Central',
    timezoneOffsetHours: -6,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'mitv', providerName: 'Mi.tv', coverageHours: 72, confidence: 98, status: 'verified' },
      { providerId: 'gatotv', providerName: 'GatoTV', coverageHours: 72, confidence: 95, status: 'verified' },
    ],
  },
  {
    id: 'Canal22.mx',
    name: 'Canal 22 Cultura',
    network: 'Secretaría de Cultura',
    logoText: '22',
    logoAccent: '#8B5CF6',
    logoBg: '#20192B',
    countryCode: 'MX',
    category: 'Documentary',
    language: 'Spanish',
    scope: 'national',
    regionLabel: 'Mexico National',
    timezoneOffsetHours: -6,
    resolution: '720p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'mitv', providerName: 'Mi.tv', coverageHours: 72, confidence: 95, status: 'verified' },
    ],
  },

  // Brazil
  {
    id: 'TVCultura.br',
    name: 'TV Cultura',
    network: 'Fundação Padre Anchieta',
    logoText: 'CUL',
    logoAccent: '#10B981',
    logoBg: '#142620',
    countryCode: 'BR',
    category: 'Family',
    language: 'Portuguese',
    scope: 'national',
    regionLabel: 'São Paulo / BRT',
    timezoneOffsetHours: -3,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'mitv', providerName: 'Mi.tv', coverageHours: 72, confidence: 97, status: 'verified' },
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 94, status: 'verified' },
    ],
  },
  {
    id: 'EsporteBR.br',
    name: 'Rede Esporte Livre',
    network: 'Brasil Esportes',
    logoText: 'REL',
    logoAccent: '#22C55E',
    logoBg: '#15271C',
    countryCode: 'BR',
    category: 'Sports',
    language: 'Portuguese',
    scope: 'national',
    regionLabel: 'Rio / National',
    timezoneOffsetHours: -3,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'partial',
    epgIssue: 'incomplete_gaps',
    epgProviders: [
      { providerId: 'mitv', providerName: 'Mi.tv', coverageHours: 24, confidence: 85, status: 'partial', issueNote: 'Weekend fixture slots unconfirmed' },
    ],
  },

  // Argentina
  {
    id: 'TVPublica.ar',
    name: 'TV Pública Argentina',
    network: 'RTA',
    logoText: 'TVP',
    logoAccent: '#38BDF8',
    logoBg: '#15222C',
    countryCode: 'AR',
    category: 'General',
    language: 'Spanish',
    scope: 'national',
    regionLabel: 'Buenos Aires',
    timezoneOffsetHours: -3,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'mitv', providerName: 'Mi.tv', coverageHours: 72, confidence: 96, status: 'verified' },
      { providerId: 'gatotv', providerName: 'GatoTV', coverageHours: 48, confidence: 92, status: 'verified' },
    ],
  },
  {
    id: 'Encuentro.ar',
    name: 'Canal Encuentro',
    network: 'Educ.ar',
    logoText: 'ENC',
    logoAccent: '#F59E0B',
    logoBg: '#272015',
    countryCode: 'AR',
    category: 'Education',
    language: 'Spanish',
    scope: 'national',
    regionLabel: 'Argentina National',
    timezoneOffsetHours: -3,
    resolution: '720p',
    streamStatus: 'unavailable',
    epgStatus: 'missing',
    epgIssue: 'missing',
    epgProviders: [],
  },

  // Netherlands, Sweden, Norway
  {
    id: 'NPO1.nl',
    name: 'NPO 1 Public',
    network: 'NPO',
    logoText: 'NPO1',
    logoAccent: '#F97316',
    logoBg: '#2B1D14',
    countryCode: 'NL',
    category: 'Entertainment',
    language: 'Dutch',
    scope: 'national',
    regionLabel: 'Netherlands National',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 98, status: 'verified' },
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 95, status: 'verified' },
    ],
  },
  {
    id: 'SVT1.se',
    name: 'SVT 1',
    network: 'Sveriges Television',
    logoText: 'SVT1',
    logoAccent: '#3B82F6',
    logoBg: '#162033',
    countryCode: 'SE',
    category: 'Series',
    language: 'Swedish',
    scope: 'national',
    regionLabel: 'Sweden National',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 98, status: 'verified' },
    ],
  },
  {
    id: 'NRK1.no',
    name: 'NRK 1',
    network: 'NRK',
    logoText: 'NRK',
    logoAccent: '#0EA5E9',
    logoBg: '#14222B',
    countryCode: 'NO',
    category: 'Documentary',
    language: 'Norwegian',
    scope: 'national',
    regionLabel: 'Norway National',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 97, status: 'verified' },
    ],
  },

  // Poland, Portugal, Switzerland, Ireland
  {
    id: 'TVPKultura.pl',
    name: 'TVP Kultura',
    network: 'Telewizja Polska',
    logoText: 'TVP',
    logoAccent: '#EF4444',
    logoBg: '#291717',
    countryCode: 'PL',
    category: 'Movies',
    language: 'Polish',
    scope: 'national',
    regionLabel: 'Poland National',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 96, status: 'verified' },
    ],
  },
  {
    id: 'RTPInternacional.pt',
    name: 'RTP Internacional',
    network: 'RTP',
    logoText: 'RTP',
    logoAccent: '#10B981',
    logoBg: '#142620',
    countryCode: 'PT',
    category: 'General',
    language: 'Portuguese',
    scope: 'national',
    regionLabel: 'Lisbon / Global',
    timezoneOffsetHours: 0,
    resolution: '720p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 95, status: 'verified' },
    ],
  },
  {
    id: 'SRFInfo.ch',
    name: 'SRF info',
    network: 'SRG SSR',
    logoText: 'SRF',
    logoAccent: '#DC2626',
    logoBg: '#291717',
    countryCode: 'CH',
    category: 'Sports',
    language: 'German',
    scope: 'national',
    regionLabel: 'Zurich / D-CH',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 97, status: 'verified' },
    ],
  },
  {
    id: 'TG4.ie',
    name: 'TG4 Ireland',
    network: 'Teilifís na Gaeilge',
    logoText: 'TG4',
    logoAccent: '#14B8A6',
    logoBg: '#142624',
    countryCode: 'IE',
    category: 'Lifestyle',
    language: 'Irish',
    scope: 'national',
    regionLabel: 'Ireland National',
    timezoneOffsetHours: 0,
    resolution: '720p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'ontvtonight', providerName: 'On TV Tonight', coverageHours: 72, confidence: 96, status: 'verified' },
    ],
  },

  // India, Singapore, South Africa
  {
    id: 'DDNational.in',
    name: 'DD National',
    network: 'Doordarshan',
    logoText: 'DDN',
    logoAccent: '#F97316',
    logoBg: '#2B1D14',
    countryCode: 'IN',
    category: 'Family',
    language: 'Hindi',
    scope: 'national',
    regionLabel: 'New Delhi / IST',
    timezoneOffsetHours: 5.5,
    resolution: '720p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 94, status: 'verified' },
    ],
  },
  {
    id: 'B4UMusic.in',
    name: 'B4U Music India',
    network: 'B4U Network',
    logoText: 'B4U',
    logoAccent: '#EC4899',
    logoBg: '#291722',
    countryCode: 'IN',
    category: 'Music',
    language: 'Hindi',
    scope: 'national',
    regionLabel: 'Mumbai / National',
    timezoneOffsetHours: 5.5,
    resolution: '576i',
    streamStatus: 'verified',
    epgStatus: 'missing',
    epgIssue: 'missing',
    epgProviders: [],
  },
  {
    id: 'CNA.sg',
    name: 'CNA (Channel NewsAsia)',
    network: 'Mediacorp',
    logoText: 'CNA',
    logoAccent: '#EF4444',
    logoBg: '#2A1717',
    countryCode: 'SG',
    category: 'News',
    language: 'English',
    scope: 'national',
    regionLabel: 'Singapore / Asia-Pacific',
    timezoneOffsetHours: 8,
    resolution: '1080p',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 99, status: 'verified' },
      { providerId: 'epgshare', providerName: 'EPGShare', coverageHours: 72, confidence: 96, status: 'verified' },
    ],
  },
  {
    id: 'SABCPlus.za',
    name: 'SABC 2 Public',
    network: 'SABC',
    logoText: 'SABC',
    logoAccent: '#10B981',
    logoBg: '#142620',
    countryCode: 'ZA',
    category: 'Entertainment',
    language: 'English',
    scope: 'national',
    regionLabel: 'Johannesburg / SAST',
    timezoneOffsetHours: 2,
    resolution: '720p',
    streamStatus: 'not_tested',
    epgStatus: 'partial',
    epgIssue: 'incomplete_gaps',
    epgProviders: [
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 24, confidence: 81, status: 'partial', issueNote: 'Upstream listing covers 24h window only' },
    ],
  },
  {
    id: 'RedBullTV.de',
    name: 'Red Bull TV Sports',
    network: 'Red Bull Media',
    logoText: 'RBTV',
    logoAccent: '#F43F5E',
    logoBg: '#29171B',
    countryCode: 'DE',
    category: 'Sports',
    language: 'English',
    scope: 'national',
    regionLabel: 'Europe / Global FAST',
    timezoneOffsetHours: 1,
    resolution: '4K',
    streamStatus: 'verified',
    epgStatus: 'verified',
    epgProviders: [
      { providerId: 'roku', providerName: 'Roku', coverageHours: 72, confidence: 98, status: 'verified' },
      { providerId: 'iptv-org', providerName: 'IPTV-org', coverageHours: 72, confidence: 95, status: 'verified' },
    ],
  },
  {
    id: 'ClassicalHarmony.ch',
    name: 'Swiss Classical Concert',
    network: 'Helvetia Arts',
    logoText: 'SCC',
    logoAccent: '#A78BFA',
    logoBg: '#201B2D',
    countryCode: 'CH',
    category: 'Music',
    language: 'German',
    scope: 'local',
    regionLabel: 'Geneva / Zurich',
    timezoneOffsetHours: 1,
    resolution: '1080p',
    streamStatus: 'unavailable',
    epgStatus: 'not_tested',
    epgProviders: [],
  },
];

export function buildDemoChannels(): Channel[] {
  const now = new Date();
  const recentCheck = new Date(now.getTime() - 28 * 60 * 1000).toISOString();

  return CHANNEL_SEEDS.map((seed, idx) => {
    const country = COUNTRY_MAP[seed.countryCode];
    const slug = seed.id.toLowerCase().replace(/[^a-z0-9]/g, '-');
    const primaryStreamId = `stream-${slug}-primary`;
    const backupStreamId = `stream-${slug}-backup`;

    const primaryBitrate =
      seed.resolution === '4K'
        ? 14500
        : seed.resolution === '1080p'
        ? 5400
        : seed.resolution === '720p'
        ? 2800
        : seed.resolution === '576i'
        ? 1800
        : 1200;

    const streams = [
      {
        id: primaryStreamId,
        label: `Primary Public HLS (${seed.resolution})`,
        url: `https://demo-stream.local/iptv-org/${seed.countryCode.toLowerCase()}/${slug}/master.m3u8`,
        format: 'HLS' as const,
        resolution: seed.resolution,
        bitrateKbps: primaryBitrate,
        codec: seed.resolution === '4K' ? 'HEVC / AAC' : 'H.264 / AAC',
        status: seed.streamStatus,
        latencyMs: seed.streamStatus === 'verified' ? 140 + ((idx * 37) % 210) : undefined,
        lastCheckedAt: seed.streamStatus !== 'not_tested' ? recentCheck : undefined,
        errorMessage:
          seed.streamStatus === 'unavailable'
            ? 'HTTP 503 Origin stream temporarily unreachable during last probe'
            : undefined,
      },
      {
        id: backupStreamId,
        label: `Regional Mirror Feed (${seed.resolution === '4K' ? '1080p' : '720p'})`,
        url: `https://demo-mirror.local/public/${seed.countryCode.toLowerCase()}/${slug}/index.m3u8`,
        format: 'HLS' as const,
        resolution: (seed.resolution === '4K' ? '1080p' : '720p') as StreamResolution,
        bitrateKbps: seed.resolution === '4K' ? 5200 : 2400,
        codec: 'H.264 / AAC',
        status: (seed.streamStatus === 'unavailable' ? 'not_tested' : 'verified') as StreamStatus,
        latencyMs: seed.streamStatus === 'unavailable' ? undefined : 210 + ((idx * 29) % 180),
        lastCheckedAt: seed.streamStatus !== 'unavailable' ? recentCheck : undefined,
      },
    ];

    const epgProviders: EpgProviderMatch[] = seed.epgProviders.map((p) => ({
      providerId: p.providerId,
      providerName: p.providerName,
      xmltvId: seed.id,
      timezone: country.defaultTimezone,
      timezoneOffsetHours: seed.timezoneOffsetHours,
      coverageHours: p.coverageHours,
      matchConfidence: p.confidence,
      status: p.status,
      lastFetchedAt: recentCheck,
      issueNote: p.issueNote,
    }));

    const selectedProvider = epgProviders[0] ?? null;

    return {
      id: seed.id,
      name: seed.name,
      network: seed.network,
      logoText: seed.logoText,
      logoAccent: seed.logoAccent,
      logoBg: seed.logoBg,
      countryCode: seed.countryCode,
      countryName: country.name,
      countryFlag: country.flag,
      category: seed.category,
      language: seed.language,
      scope: seed.scope,
      feed: {
        feedId: `${seed.id}@${seed.scope === 'national' ? 'National' : 'Regional'}`,
        feedName: `${seed.name} ${seed.resolution !== 'Unknown' ? seed.resolution : ''}`.trim(),
        regionLabel: seed.regionLabel,
        timezone: country.defaultTimezone,
        timezoneOffsetHours: seed.timezoneOffsetHours,
        isPrimary: true,
      },
      resolution: seed.resolution,
      streamStatus: seed.streamStatus,
      epgStatus: seed.epgStatus,
      selectedStreamId: primaryStreamId,
      streams,
      selectedEpgProviderId: selectedProvider ? selectedProvider.providerId : null,
      epgProviders,
      xmltvChannelId: seed.id,
      scheduleDurationHours: selectedProvider ? selectedProvider.coverageHours : 0,
      lastValidatedAt: seed.streamStatus !== 'not_tested' ? recentCheck : undefined,
      epgIssue: seed.epgIssue ?? 'none',
      provenance: 'demo',
    };
  });
}

// Realistic category-specific programme pools for deterministic 3-day schedule generation
// Strictly used ONLY for channels whose epgStatus is 'verified' or 'partial'
const PROGRAMME_POOLS: Record<ChannelCategory, Array<{ title: string; desc: string; duration: number; episode?: string }>> = {
  News: [
    { title: 'World Briefing Live', desc: 'International headlines, live bureau dispatches, and economic market wrap-up.', duration: 60 },
    { title: 'Global Business Report', desc: 'Analysis of European, Asian, and Americas markets with chief correspondents.', duration: 30 },
    { title: 'Press Review & Analysis', desc: 'Journalists examine the day’s leading investigative features and policy debates.', duration: 30 },
    { title: 'Evening News Bulletin', desc: 'Comprehensive hourly coverage of breaking domestic and international events.', duration: 60 },
    { title: 'Science & Climate Desk', desc: 'Field reports on renewable infrastructure, atmospheric research, and oceanography.', duration: 30 },
    { title: 'Nightly Roundtable', desc: 'In-depth panel discussion with diplomats, researchers, and field reporters.', duration: 60 },
  ],
  Documentary: [
    { title: 'Architectural Marvels of Europe', desc: 'Exploring timber bridges, alpine rail tunnels, and civic engineering landmarks.', duration: 60, episode: 'S2 E4' },
    { title: 'Deep Ocean Expeditions', desc: 'Submersible footage from hydrothermal vents along the mid-ocean ridge.', duration: 60, episode: 'S1 E7' },
    { title: 'Railways Across Continents', desc: 'Historic mountain passes and modern high-speed corridors connecting rural towns.', duration: 45, episode: 'S4 E2' },
    { title: 'Wilderness: Boreal Forest', desc: 'Seasonal wildlife patterns across northern pine forests and glacial rivers.', duration: 60, episode: 'S1 E3' },
    { title: 'Craft & Heritage Makers', desc: 'Profiles of bookbinders, clockmakers, and ceramicists preserving regional trades.', duration: 45, episode: 'S3 E8' },
  ],
  Movies: [
    { title: 'The Harbour at Dawn (2019)', desc: 'A retired cartographer returns to a coastal shipyard to restore a classic schooner.', duration: 120 },
    { title: 'Midnight Express to Vienna (2021)', desc: 'Two strangers cross paths on an overnight sleeper train through the Alps.', duration: 105 },
    { title: 'Cinema Spotlight: Director’s Cut', desc: 'Behind-the-scenes interviews and curated independent short films.', duration: 45 },
    { title: 'Northern Lights Drama (2018)', desc: 'An ensemble drama set in a remote maritime weather station during winter.', duration: 120 },
    { title: 'Silver Screen Showcase (2020)', desc: 'Award-winning festival feature exploring family memory and urban change.', duration: 90 },
  ],
  Classic: [
    { title: 'Golden Era Matinee: The Glass Key', desc: 'Restored monochrome mystery feature with archival introduction.', duration: 90 },
    { title: 'Archive Broadcast Anthology', desc: 'Classic television drama episodes preserved from original 35mm masters.', duration: 60, episode: 'Vol. 14' },
    { title: 'Vintage Cinema Detective', desc: 'Mid-century courtroom thriller starring classic repertory players.', duration: 90 },
    { title: 'Retro Variety Hour', desc: 'Archival musical performances and live studio comedy sketches.', duration: 60 },
  ],
  Kids: [
    { title: 'Pebble Creek Adventures', desc: 'Animated stories about curiosity, teamwork, and exploring backyard habitats.', duration: 30, episode: 'S3 E11' },
    { title: 'Junior Science Lab', desc: 'Hands-on kitchen experiments explaining magnets, rainbows, and simple machines.', duration: 30, episode: 'S2 E6' },
    { title: 'Paper Boat Tales', desc: 'Stop-motion fables from folklore traditions around the world.', duration: 30, episode: 'S1 E9' },
    { title: 'Read-Along Workshop', desc: 'Interactive phonics, storytelling, and illustration tips for early readers.', duration: 30, episode: 'S4 E1' },
    { title: 'Wild Animal Explorers', desc: 'Young naturalists visit sanctuaries and learn how rangers protect habitats.', duration: 30, episode: 'S2 E12' },
  ],
  Family: [
    { title: 'Weekend Nature Walks', desc: 'Family-friendly trails, botanical gardens, and national park stories.', duration: 60, episode: 'S5 E3' },
    { title: 'Quiz Night Together', desc: 'General knowledge, geography, and music trivia competition for all ages.', duration: 60, episode: 'S8 E14' },
    { title: 'Animal Rescue Chronicles', desc: 'Heartwarming veterinary care and rehabilitation stories.', duration: 45, episode: 'S3 E5' },
    { title: 'Community Bake & Craft', desc: 'Neighborhood bakers and makers share seasonal recipes and projects.', duration: 60, episode: 'S2 E9' },
  ],
  Cooking: [
    { title: 'Market to Table', desc: 'Seasonal ingredients sourced from regional growers turned into weeknight dinners.', duration: 30, episode: 'S4 E6' },
    { title: 'Artisan Bread & Pastry', desc: 'Fermentation fundamentals, sourdough shaping, and flaky laminated dough.', duration: 45, episode: 'S2 E3' },
    { title: 'Coastal Seafood Kitchen', desc: 'Traditional broths, grilled catch, and regional spice blends.', duration: 30, episode: 'S1 E8' },
    { title: 'Street Food Journeys', desc: 'Night markets, family-run noodle stalls, and regional culinary history.', duration: 45, episode: 'S6 E2' },
  ],
  Sports: [
    { title: 'European Cycling Tour Highlights', desc: 'Mountain stage analysis, sprint finishes, and rider interviews.', duration: 90 },
    { title: 'Live Athletics Meet', desc: 'Track and field coverage including middle-distance finals and relay heats.', duration: 120 },
    { title: 'Matchday Tactical Review', desc: 'Match breakdown, statistical charts, and coach press conferences.', duration: 60 },
    { title: 'Alpine Endurance Cup', desc: 'Cross-country racing coverage from high-altitude circuits.', duration: 90 },
  ],
  Series: [
    { title: 'Nordic Harbour', desc: 'A coastal police detective investigates a maritime insurance puzzle.', duration: 60, episode: 'S2 E5' },
    { title: 'The Clockmaker’s Quarter', desc: 'Historical drama following three generations in a bustling trade district.', duration: 60, episode: 'S1 E8' },
    { title: 'City Hospital Shift', desc: 'Medical drama focusing on emergency physicians and paramedic teams.', duration: 45, episode: 'S4 E10' },
    { title: 'Station Seven', desc: 'Sci-fi ensemble drama set aboard a deep-space relay observatory.', duration: 60, episode: 'S1 E4' },
  ],
  Entertainment: [
    { title: 'Evening Culture Magazine', desc: 'Theater premieres, book reviews, and live studio musical guests.', duration: 60 },
    { title: 'Acoustic Sessions Live', desc: 'Intimate concert recordings with touring bands and solo vocalists.', duration: 60 },
    { title: 'Behind the Stage', desc: 'Interviews with lighting designers, choreographers, and playwrights.', duration: 45 },
    { title: 'Late Night Talk Show', desc: 'Monologues, topical sketches, and conversations with film and music guests.', duration: 60 },
  ],
  Lifestyle: [
    { title: 'Small Space Design', desc: 'Practical apartment renovations using natural timber and modular storage.', duration: 45, episode: 'S3 E2' },
    { title: 'Urban Gardening Guide', desc: 'Balcony herbs, composting systems, and pollinator-friendly planters.', duration: 30, episode: 'S2 E7' },
    { title: 'Slow Travel Diaries', desc: 'Ferry crossings, regional inns, and scenic walking itineraries.', duration: 60, episode: 'S5 E1' },
    { title: 'Restoration Workshop', desc: 'Refurbishing vintage furniture, bicycles, and ceramic lamps.', duration: 45, episode: 'S1 E11' },
  ],
  Education: [
    { title: 'Modern Physics Lecture Series', desc: 'Accessible explanations of optics, thermodynamics, and orbital mechanics.', duration: 60, episode: 'Lec. 12' },
    { title: 'World History: Trade Routes', desc: 'How maritime navigation reshaped languages, science, and architecture.', duration: 45, episode: 'Ep. 6' },
    { title: 'Language Immersion Studio', desc: 'Conversational grammar, pronunciation drills, and cultural idioms.', duration: 30, episode: 'Unit 9' },
    { title: 'Applied Mathematics Today', desc: 'Graph theory, cryptography, and statistics in everyday civic systems.', duration: 45, episode: 'Ep. 14' },
  ],
  Comedy: [
    { title: 'Stand-Up Club Showcase', desc: 'Live club sets from emerging and veteran touring comedians.', duration: 60, episode: 'S4 E7' },
    { title: 'Improvisation Hour', desc: 'Unscripted ensemble comedy games recorded before a studio audience.', duration: 30, episode: 'S2 E15' },
    { title: 'Office Annex Sitcom', desc: 'Workplace comedy about a municipal archives department.', duration: 30, episode: 'S3 E4' },
    { title: 'Panel Show: Quick Wit', desc: 'Four panelists debate absurd news trivia and rapid-fire prompts.', duration: 45, episode: 'S6 E9' },
  ],
  Music: [
    { title: 'Symphony Hall Broadcast', desc: 'Full orchestral performance recorded live in concert.', duration: 90 },
    { title: 'Indie Sessions Unplugged', desc: 'Studio live takes and gear walkthroughs with independent artists.', duration: 60 },
    { title: 'World Rhythms Showcase', desc: 'Curated music videos and festival sets spanning jazz, folk, and electronic.', duration: 60 },
  ],
  General: [
    { title: 'Morning Magazine Live', desc: 'News headlines, weather outlook, consumer advice, and guest interviews.', duration: 90 },
    { title: 'Midday Regional Journal', desc: 'Local civic reporting, transport updates, and community spotlights.', duration: 60 },
    { title: 'Afternoon Feature Magazine', desc: 'Arts, cooking segments, and live cultural reports.', duration: 60 },
    { title: 'Prime Time Showcase', desc: 'Flagship evening drama and documentary programming.', duration: 90 },
    { title: 'Late Evening Bulletin', desc: 'Summary of national headlines and tomorrow’s forecast.', duration: 30 },
  ],
};

function hashString(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/**
 * Generates deterministic 3-day EPG programme listings ONLY for channels
 * with verified or partial EPG status. Channels with missing or not_tested EPG
 * strictly return an empty array (never fabricating verified schedules).
 */
export function generateChannelSchedule(channel: Channel, referenceDate = new Date()): EpgProgramme[] {
  if (channel.epgStatus === 'missing' || channel.epgStatus === 'not_tested' || channel.scheduleDurationHours === 0) {
    return [];
  }

  const selectedProvider =
    channel.epgProviders.find((p) => p.providerId === channel.selectedEpgProviderId) ??
    channel.epgProviders[0];

  if (!selectedProvider) return [];

  const pool = PROGRAMME_POOLS[channel.category] ?? PROGRAMME_POOLS.General;
  const seed = hashString(channel.id);

  // Start at 00:00 of today (local browser time)
  const dayStart = new Date(referenceDate);
  dayStart.setHours(0, 0, 0, 0);

  const totalHours = Math.min(72, Math.max(12, channel.scheduleDurationHours));
  const endLimitMs = dayStart.getTime() + totalHours * 60 * 60 * 1000;

  const programmes: EpgProgramme[] = [];
  let cursorMs = dayStart.getTime();
  let slotIndex = 0;

  while (cursorMs < endLimitMs) {
    const item = pool[(seed + slotIndex) % pool.length];
    const hourOfDay = new Date(cursorMs).getHours();

    // If partial EPG with incomplete gaps, genuinely leave overnight gap empty (01:00-05:00)
    if (channel.epgStatus === 'partial' && channel.epgIssue === 'incomplete_gaps' && hourOfDay >= 1 && hourOfDay < 5) {
      cursorMs += 60 * 60 * 1000;
      slotIndex++;
      continue;
    }

    const durMs = item.duration * 60 * 1000;
    const endMs = Math.min(cursorMs + durMs, endLimitMs);
    const actualDurationMin = Math.round((endMs - cursorMs) / 60000);

    if (actualDurationMin >= 15) {
      programmes.push({
        id: `${channel.id}-p-${slotIndex}`,
        channelId: channel.id,
        title: item.title,
        description: item.desc,
        category: channel.category,
        startTime: new Date(cursorMs).toISOString(),
        endTime: new Date(endMs).toISOString(),
        durationMin: actualDurationMin,
        episodeNum: item.episode,
        isLive: channel.category === 'News' || channel.category === 'Sports',
        providerName: selectedProvider.providerName,
      });
    }

    cursorMs = endMs;
    slotIndex++;
  }

  return programmes;
}

export function getCurrentAndNextProgramme(
  programmes: EpgProgramme[],
  nowMs = Date.now()
): { current: EpgProgramme | null; next: EpgProgramme | null; progressPct: number } {
  if (!programmes.length) {
    return { current: null, next: null, progressPct: 0 };
  }

  for (let i = 0; i < programmes.length; i++) {
    const p = programmes[i];
    const start = new Date(p.startTime).getTime();
    const end = new Date(p.endTime).getTime();
    if (nowMs >= start && nowMs < end) {
      const progressPct = Math.min(100, Math.max(0, Math.round(((nowMs - start) / (end - start)) * 100)));
      return {
        current: p,
        next: programmes[i + 1] ?? null,
        progressPct,
      };
    }
    if (start > nowMs) {
      return {
        current: null,
        next: p,
        progressPct: 0,
      };
    }
  }

  return { current: null, next: null, progressPct: 0 };
}

export function buildInitialPlaylists(): Playlist[] {
  const now = new Date();
  const yesterday = new Date(now.getTime() - 22 * 60 * 60 * 1000).toISOString();
  const twoDaysAgo = new Date(now.getTime() - 48 * 60 * 60 * 1000).toISOString();

  return [
    {
      id: 'pl-world-news-docs',
      name: 'Global News & Documentaries',
      description: 'Curated international public broadcasters with verified 72-hour XMLTV schedules.',
      slug: 'global-news-docs',
      coverAccent: '#10B981',
      iconName: 'globe',
      createdAt: twoDaysAgo,
      updatedAt: yesterday,
      provenance: 'demo',
      items: [
        { itemId: 'itm-1', channelId: 'BBCNews.uk', order: 0, customGroup: 'World News' },
        { itemId: 'itm-2', channelId: 'NHKWorld.jp', order: 1, customGroup: 'World News' },
        { itemId: 'itm-3', channelId: 'France24.fr', order: 2, customGroup: 'World News' },
        { itemId: 'itm-4', channelId: 'CNA.sg', order: 3, customGroup: 'World News' },
        { itemId: 'itm-5', channelId: 'ABCNews.au', order: 4, customGroup: 'World News' },
        { itemId: 'itm-6', channelId: 'CBCNews.ca', order: 5, customGroup: 'World News' },
        { itemId: 'itm-7', channelId: 'ArteFR.fr', order: 6, customGroup: 'Documentaries' },
        { itemId: 'itm-8', channelId: 'ZDFInfo.de', order: 7, customGroup: 'Documentaries' },
        { itemId: 'itm-9', channelId: 'NRK1.no', order: 8, customGroup: 'Documentaries' },
      ],
    },
    {
      id: 'pl-europe-public',
      name: 'European Public Broadcasters',
      description: 'National free-to-air channels from Germany, UK, France, Spain, Italy, and Scandinavia.',
      slug: 'europe-public-fta',
      coverAccent: '#3B82F6',
      iconName: 'tv',
      createdAt: twoDaysAgo,
      updatedAt: yesterday,
      provenance: 'demo',
      items: [
        { itemId: 'itm-10', channelId: 'DasErste.de', order: 0 },
        { itemId: 'itm-11', channelId: 'La1TVE.es', order: 1 },
        { itemId: 'itm-12', channelId: 'RaiMovie.it', order: 2 },
        { itemId: 'itm-13', channelId: 'NPO1.nl', order: 3 },
        { itemId: 'itm-14', channelId: 'SVT1.se', order: 4 },
        { itemId: 'itm-15', channelId: 'TVPKultura.pl', order: 5 },
        { itemId: 'itm-16', channelId: 'RTPInternacional.pt', order: 6 },
        { itemId: 'itm-17', channelId: 'LondonLive.uk', order: 7 },
      ],
    },
    {
      id: 'pl-family-cinema',
      name: 'Living Room Cinema & Family',
      description: 'Movies, classics, cooking, and kids channels ready for household TV players.',
      slug: 'living-room-family',
      coverAccent: '#F59E0B',
      iconName: 'film',
      createdAt: yesterday,
      updatedAt: now.toISOString(),
      provenance: 'demo',
      items: [
        { itemId: 'itm-18', channelId: 'FilmRiseMovies.us', order: 0, customGroup: 'Cinema' },
        { itemId: 'itm-19', channelId: 'Film4Classic.uk', order: 1, customGroup: 'Cinema' },
        { itemId: 'itm-20', channelId: 'SBSFood.au', order: 2, customGroup: 'Cooking & Lifestyle' },
        { itemId: 'itm-21', channelId: 'Tastemade.us', order: 3, customGroup: 'Cooking & Lifestyle' },
        { itemId: 'itm-22', channelId: 'PBSKids.us', order: 4, customGroup: 'Kids & Family' },
        { itemId: 'itm-23', channelId: 'CanalOnce.mx', order: 5, customGroup: 'Kids & Family' },
        { itemId: 'itm-24', channelId: 'TVCultura.br', order: 6, customGroup: 'Kids & Family' },
      ],
    },
  ];
}

export function buildInitialDeployments(playlists: Playlist[]): Deployment[] {
  const now = new Date();
  const lastRefresh = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString();
  const nextRefresh = new Date(now.getTime() + 10 * 60 * 60 * 1000).toISOString();
  const created = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000).toISOString();
  const v1Time = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();

  const pl1 = playlists[0];
  const pl2 = playlists[1];

  return [
    {
      id: 'dep-global-news',
      playlistId: pl1.id,
      name: 'Global News & Docs Feed',
      slug: pl1.slug,
      autoStreamUpdates: true,
      autoEpgUpdates: true,
      refreshIntervalHours: 12,
      epgDurationDays: 3,
      preserveLastKnownGood: true,
      accessTokenEnabled: false,
      accessToken: 'epg_demo_94a7c12f8b',
      status: 'active',
      channelCount: pl1.items.length,
      workingStreams: pl1.items.length,
      epgCoveragePct: 100,
      lastRefreshedAt: lastRefresh,
      nextScheduledRefreshAt: nextRefresh,
      createdAt: created,
      updatedAt: lastRefresh,
      currentVersion: 2,
      provenance: 'demo',
      versions: [
        {
          versionId: 'v-dep1-2',
          versionNumber: 2,
          createdAt: lastRefresh,
          channelCount: pl1.items.length,
          epgCoveragePct: 100,
          workingStreams: pl1.items.length,
          note: 'Scheduled 12h refresh — all 9 streams and 72h XMLTV schedules verified',
          itemSnapshot: pl1.items,
        },
        {
          versionId: 'v-dep1-1',
          versionNumber: 1,
          createdAt: v1Time,
          channelCount: 7,
          epgCoveragePct: 100,
          workingStreams: 7,
          note: 'Initial deployment published',
          itemSnapshot: pl1.items.slice(0, 7),
        },
      ],
    },
    {
      id: 'dep-europe-public',
      playlistId: pl2.id,
      name: 'Europe FTA Living Room',
      slug: pl2.slug,
      autoStreamUpdates: true,
      autoEpgUpdates: true,
      refreshIntervalHours: 24,
      epgDurationDays: 3,
      preserveLastKnownGood: true,
      accessTokenEnabled: true,
      accessToken: 'epg_eu_38f2a90d4c',
      status: 'active',
      channelCount: pl2.items.length,
      workingStreams: pl2.items.length,
      epgCoveragePct: 88,
      lastRefreshedAt: lastRefresh,
      nextScheduledRefreshAt: new Date(now.getTime() + 22 * 60 * 60 * 1000).toISOString(),
      createdAt: created,
      updatedAt: lastRefresh,
      currentVersion: 1,
      provenance: 'demo',
      versions: [
        {
          versionId: 'v-dep2-1',
          versionNumber: 1,
          createdAt: lastRefresh,
          channelCount: pl2.items.length,
          epgCoveragePct: 88,
          workingStreams: pl2.items.length,
          note: 'Initial deployment with token protection enabled',
          itemSnapshot: pl2.items,
        },
      ],
    },
  ];
}

export function buildInitialSettings(): AppSettings {
  const now = new Date();
  return {
    theme: 'dark',
    apiMode: 'demo',
    apiBasePath: '/api/v1',
    serverBaseUrl: 'http://192.168.1.50:8080',
    defaultCountryCode: 'ALL',
    defaultLanguage: 'All',
    defaultEpgDurationDays: 3,
    autoRefreshIntervalHours: 12,
    streamValidationTimeoutSec: 8,
    concurrentValidationLimit: 6,
    epgMatchingMode: 'automatic',
    authEnabled: false,
    authUsername: 'admin',
    epgProviders: DEFAULT_EPG_PROVIDERS,
    lastAutoRefreshAt: new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString(),
    nextScheduledRefreshAt: new Date(now.getTime() + 10 * 60 * 60 * 1000).toISOString(),
  };
}

export function buildInitialLogs(): ActivityLogEntry[] {
  const now = Date.now();
  return [
    {
      id: 'log-1',
      timestamp: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
      severity: 'success',
      category: 'Deployment',
      title: 'Scheduled deployment refresh completed',
      message: 'Refreshed "Global News & Docs Feed" (9 channels, 100% EPG coverage, permanent URLs preserved).',
      relatedId: 'dep-global-news',
      details: {
        deploymentSlug: 'global-news-docs',
        verifiedStreams: 9,
        epgHorizonHours: 72,
        outputSizeKb: 418,
      },
    },
    {
      id: 'log-2',
      timestamp: new Date(now - 2 * 60 * 60 * 1000 - 45000).toISOString(),
      severity: 'warning',
      category: 'EPG',
      title: 'Partial schedule detected on London Live Local',
      message: 'IPTV-org adapter returned 24h listing with an overnight gap (01:00–05:30). Flagged for alternative provider lookup.',
      relatedId: 'LondonLive.uk',
      details: {
        channelId: 'LondonLive.uk',
        provider: 'IPTV-org',
        coverageHours: 24,
        missingWindow: '01:00-05:30 UTC',
      },
    },
    {
      id: 'log-3',
      timestamp: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
      severity: 'error',
      category: 'Streams',
      title: 'Stream probe failed for TVNZ Duke',
      message: 'Primary HLS endpoint returned HTTP 503 during scheduled health check. Last-known-good state preserved.',
      relatedId: 'TVNZDuke.nz',
      details: {
        channelId: 'TVNZDuke.nz',
        httpStatus: 503,
        timeoutSec: 8,
        action: 'Preserved fallback metadata',
      },
    },
    {
      id: 'log-4',
      timestamp: new Date(now - 5 * 60 * 60 * 1000).toISOString(),
      severity: 'info',
      category: 'Discovery',
      title: 'Demonstration catalog indexed (44 public channels across 24 countries)',
      message: 'Loaded local demonstration fixtures through the replaceable API client layer.',
      details: {
        mode: 'Demonstration Mode (Local)',
        countries: 24,
        categories: 15,
        apiBasePath: '/api/v1',
      },
    },
  ];
}
