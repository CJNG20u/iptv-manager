import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Calendar,
  Check,
  CheckCircle2,
  Eye,
  Globe,
  Lock,
  Plus,
  RotateCcw,
  Search,
  Shield,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { apiClient, request } from '../services/apiClient';
import {
  generateSuggestionPreviewSchedule,
  resolvePlaylistItemEpgConfig,
} from '../services/smartEpgMatcher';
import { EpgMatchSuggestion } from '../types/iptv';
import {
  ChannelLogo,
  EpgConfidenceIndicator,
  MatchStatusIndicator,
  formatClockTime,
  formatRelativeTime,
} from './ChannelVisuals';

export const SmartEpgMatcherModal: React.FC = () => {
  const {
    smartMatchTarget,
    openSmartEpgMatcher,
    channelMap,
    playlists,
    epgCoverage,
    settings,
    applySmartEpgMapping,
    updateSmartEpgConfig,
    removeSmartEpgMapping,
    resetToAutoSmartEpgMapping,
    pushToast,
    findChannelEpg, jobs,
  } = useApp();

  const channel = smartMatchTarget ? channelMap[smartMatchTarget.channelId] : null;
  const targetPlaylist = smartMatchTarget?.playlistId
    ? playlists.find((p) => p.id === smartMatchTarget.playlistId) ?? null
    : null;
  const targetItem =
    targetPlaylist && smartMatchTarget?.itemId
      ? targetPlaylist.items.find((i) => i.itemId === smartMatchTarget.itemId)
      : targetPlaylist
      ? targetPlaylist.items.find((i) => i.channelId === smartMatchTarget?.channelId)
      : undefined;

  const activeMode = targetPlaylist?.epgMatchingMode ?? settings.epgMatchingMode;
  const coverage = targetPlaylist && targetItem ? epgCoverage.find(row =>
    row.playlistId === targetPlaylist.id && row.itemId === targetItem.itemId) : undefined;
  const scoped = Boolean(targetItem);
  const confidence = scoped ? coverage?.confidence : channel?.epgConfidence;
  const mismatch = scoped ? coverage?.potentialMismatch : channel?.epgPotentialMismatch;
  const userVerified = scoped ? coverage?.userVerified : channel?.epgUserVerified;
  const mappingId = scoped ? coverage?.mappingId : channel?.epgMappingId;
  const auditStatus = scoped ? coverage?.auditStatus : channel?.epgAuditStatus;
  const comparisons = scoped ? coverage?.providerComparisons : channel?.epgProviderComparisons;
  const contributors = scoped ? coverage?.contributors : channel?.epgContributors;
  const selectedProvider = scoped ? coverage?.providerName : channel?.epgProviders[0]?.providerName;
  const selectedKey = scoped ? coverage?.xmltvId : channel?.epgProviders[0]?.providerChannelId;
  const savedConfig = targetItem?.epgOverride ?? channel?.epgOverride;
  const savedMapping = Boolean(savedConfig?.approved &&
    (savedConfig.selectedSuggestionId || savedConfig.customXmltvUrl));

  const [activeTab, setActiveTab] = useState<'suggestions' | 'compare' | 'manual'>('suggestions');
  const [suggestions, setSuggestions] = useState<EpgMatchSuggestion[]>([]);
  const [mappingBusy, setMappingBusy] = useState(false);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);

  // Schedule preview & side-by-side comparison
  const [previewSuggestionId, setPreviewSuggestionId] = useState<string | null>(null);
  const [compareIds, setCompareIds] = useState<[string | null, string | null]>([null, null]);

  // Manual search & Custom XMLTV form
  const [manualQuery, setManualQuery] = useState('');
  const [manualResults, setManualResults] = useState<EpgMatchSuggestion[]>([]);
  const [searchingManual, setSearchingManual] = useState(false);
  const [customUrl, setCustomUrl] = useState('');
  const [customXmltvId, setCustomXmltvId] = useState('');
  const [customFile, setCustomFile] = useState<File | null>(null);
  const [customLoading, setCustomLoading] = useState(false);
  const [customProviderLabel, setCustomProviderLabel] = useState('Custom XMLTV Feed');

  // Warning confirmation when user picks an incompatible regional/country/timezone match
  const [mismatchConfirm, setMismatchConfirm] = useState<EpgMatchSuggestion | null>(null);

  const lastCompletedEpg = jobs.find(job => job.type === 'epg_retrieval' && job.status === 'completed')?.id;
  useEffect(() => {
    setActiveTab('suggestions');
    setSuggestions([]);
    setPreviewSuggestionId(null);
    setCompareIds([null, null]);
    setManualQuery('');
    setManualResults([]);
    setMismatchConfirm(null);
  }, [smartMatchTarget]);

  useEffect(() => {
    if (!channel) return;
    const controller = new AbortController();
    setLoadingSuggestions(true);
    apiClient.fetchSmartEpgSuggestions(channel, activeMode, '', controller.signal).then(({ suggestions }) => {
      if (controller.signal.aborted) return;
      setSuggestions(suggestions);
      setPreviewSuggestionId(previous => previous ?? suggestions[0]?.suggestionId ?? null);
      setCompareIds(previous => previous[0] || previous[1] ? previous : [
        suggestions[0]?.suggestionId ?? null, suggestions[1]?.suggestionId ?? null,
      ]);
    }).catch(error => {
      if (!controller.signal.aborted) pushToast('Could not load EPG mappings', 'error', error.message);
    }).finally(() => {
      if (!controller.signal.aborted) setLoadingSuggestions(false);
    });
    return () => controller.abort();
  }, [smartMatchTarget, channel?.id, activeMode, lastCompletedEpg, pushToast]);

  const currentConfig = useMemo(() => {
    if (!channel) return null;
    const config = resolvePlaylistItemEpgConfig(channel, targetItem);
    if (!config.selectedSuggestionId) return config;
    const status = targetItem && targetPlaylist ? epgCoverage.find(entry =>
      entry.playlistId === targetPlaylist.id && entry.itemId === targetItem.itemId) : undefined;
    const effective = channel.epgProviders[0];
    const scheduleAvailable = status
      ? status.status === 'verified' && status.providerId === config.providerId &&
        status.xmltvId === (config.customXmltvUrl ? config.exactXmltvId : config.providerChannelId)
      : channel.epgStatus === 'verified' && effective?.providerId === config.selectedSuggestionId;
    return { ...config, scheduleAvailable };
  }, [channel, targetItem, targetPlaylist, epgCoverage]);

  const rankedSuggestions = useMemo(() => {
    const lockedSelection = currentConfig?.locked && currentConfig.selectedSuggestionId;
    if (!lockedSelection) return suggestions;
    return [...suggestions].sort((a, b) =>
      Number(b.suggestionId === lockedSelection) - Number(a.suggestionId === lockedSelection));
  }, [currentConfig?.locked, currentConfig?.selectedSuggestionId, suggestions]);

  const previewSuggestion = useMemo(
    () => suggestions.find((s) => s.suggestionId === previewSuggestionId) ?? null,
    [suggestions, previewSuggestionId]
  );

  const previewProgrammes = useMemo(() => {
    if (!channel || !previewSuggestion) return [];
    return generateSuggestionPreviewSchedule(channel, previewSuggestion).slice(0, 14);
  }, [channel, previewSuggestion]);

  const compareSourceA = useMemo(
    () => suggestions.find((s) => s.suggestionId === compareIds[0]) ?? null,
    [suggestions, compareIds]
  );
  const compareSourceB = useMemo(
    () => suggestions.find((s) => s.suggestionId === compareIds[1]) ?? null,
    [suggestions, compareIds]
  );

  const compareScheduleA = useMemo(
    () =>
      channel && compareSourceA
        ? generateSuggestionPreviewSchedule(channel, compareSourceA).slice(0, 12)
        : [],
    [channel, compareSourceA]
  );
  const compareScheduleB = useMemo(
    () =>
      channel && compareSourceB
        ? generateSuggestionPreviewSchedule(channel, compareSourceB).slice(0, 12)
        : [],
    [channel, compareSourceB]
  );

  if (!smartMatchTarget || !channel || !currentConfig) return null;
  const canPinSelectedGuide = Boolean(mappingId && mappingId === currentConfig.selectedSuggestionId
    && currentConfig.scheduleAvailable && contributors?.length === 1 && contributors[0].shiftHours === 0);

  const isMismatchStatus = (status: EpgMatchSuggestion['matchStatus']) =>
    status === 'regional_mismatch' ||
    status === 'country_mismatch' ||
    status === 'timezone_mismatch';

  const handleSelectSuggestion = async (sug: EpgMatchSuggestion, bypassWarning = false) => {
    if (mappingBusy) return;
    if (!bypassWarning && isMismatchStatus(sug.matchStatus)) {
      setMismatchConfirm(sug);
      return;
    }
    setMappingBusy(true);
    try {
      if (await applySmartEpgMapping({
        channelId: channel.id,
        playlistId: targetPlaylist?.id,
        itemId: targetItem?.itemId,
        suggestion: sug,
      })) setMismatchConfirm(null);
    } finally {
      setMappingBusy(false);
    }
  };

  const handleToggleFallback = (providerId: string) => {
    const exists = currentConfig.fallbackProviderIds.includes(providerId);
    const nextFallbacks = exists
      ? currentConfig.fallbackProviderIds.filter((id) => id !== providerId)
      : [...currentConfig.fallbackProviderIds, providerId];

    updateSmartEpgConfig({
      channelId: channel.id,
      playlistId: targetPlaylist?.id,
      itemId: targetItem?.itemId,
      patch: { fallbackProviderIds: nextFallbacks },
    });
    pushToast(
      exists ? `Removed ${providerId} from verified fallbacks` : `Added ${providerId} as verified fallback`,
      'info'
    );
  };

  const handleManualSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setSearchingManual(true);
    try {
      setManualResults(await apiClient.searchEpgMappings(channel, manualQuery));
    } catch (error) {
      pushToast('Provider search failed', 'error', String(error));
    } finally {
      setSearchingManual(false);
    }
  };

  const handleAddCustomXmltv = async (e: React.FormEvent) => {
    e.preventDefault();
    if ((!customFile && !customUrl.trim()) || !customXmltvId.trim()) return;
    setCustomLoading(true);
    try {
      if (customFile && customFile.size > 14 * 1024 * 1024) throw new Error('XMLTV file exceeds 14 MB');
      const dataUrl = customFile ? await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(customFile);
      }) : '';
      const candidate = await request<EpgMatchSuggestion>(`/epg/custom/${encodeURIComponent(channel.id)}`, 'POST', {
        url: customUrl.trim(), xmltvId: customXmltvId.trim(), name: customProviderLabel.trim(),
        file: dataUrl.split(',')[1],
      });
      setSuggestions(prev => [candidate, ...prev.filter(item => item.suggestionId !== candidate.suggestionId)]);
      setPreviewSuggestionId(candidate.suggestionId);
      setCustomUrl('');
      setCustomXmltvId('');
      setCustomFile(null);
      setActiveTab('suggestions');
    } catch (error) {
      pushToast('XMLTV validation failed', 'error', String(error));
    } finally {
      setCustomLoading(false);
    }
  };

  const toggleCompareCandidate = (sugId: string) => {
    setCompareIds(([a, b]) => {
      if (a === sugId) return [b, null];
      if (b === sugId) return [a, null];
      if (!a) return [sugId, b];
      if (!b) return [a, sugId];
      return [b, sugId];
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-[2px] p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-labelledby="smart-epg-title"
    >
      <div className="w-full max-w-6xl max-h-[92vh] rounded-xl bg-white dark:bg-[#14171A] border border-neutral-200 dark:border-[#272C33] shadow-2xl flex flex-col overflow-hidden">
        {/* Top Modal Header */}
        <div className="px-6 py-4 border-b border-neutral-200 dark:border-[#242930] flex flex-wrap items-start justify-between gap-4 shrink-0">
          <div className="flex items-start gap-3.5 min-w-0">
            <ChannelLogo
              logoText={channel.logoText}
                          url={channel.logoUrl}
              accent={channel.logoAccent}
              bg={channel.logoBg}
              size="md"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="smart-epg-title"
                  className="text-lg font-display font-bold text-neutral-900 dark:text-neutral-100"
                >
                  Smart EPG Matching — {channel.name}
                </h2>
                <span className="text-neutral-300 dark:text-neutral-700">·</span>
                <MatchStatusIndicator status={currentConfig.matchStatus} />
                <EpgConfidenceIndicator
                  confidence={confidence}
                  potentialMismatch={mismatch}
                  userVerified={userVerified}
                />
                {currentConfig.locked && (
                  <>
                    <span className="text-neutral-300 dark:text-neutral-700">·</span>
                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                      <Lock className="w-3.5 h-3.5" />
                      Locked mapping
                    </span>
                  </>
                )}
              </div>

              <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                {channel.countryFlag} {channel.countryName} · {channel.language} · Feed:{' '}
                <span className="font-medium text-neutral-700 dark:text-neutral-200">
                  {channel.feed.regionLabel}
                </span>{' '}
                · {channel.feed.timezone} (UTC{channel.feed.timezoneOffsetHours >= 0 ? '+' : ''}
                {channel.feed.timezoneOffsetHours})
                {targetPlaylist ? (
                  <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                    {' '}
                    · Scoped to playlist "{targetPlaylist.name}"
                  </span>
                ) : (
                  <span> · Global channel default</span>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button type="button" className="px-2 py-1 text-xs rounded border"
              onClick={() => void findChannelEpg(channel.id)}>Retrieve schedules</button>
            <button
              onClick={() => openSmartEpgMatcher(null)}
              className="p-2 rounded-lg text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100 hover:bg-neutral-100 dark:hover:bg-[#1F242A]"
              aria-label="Close Smart EPG Matching"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Identity Confidence vs Schedule Availability & Action Controls */}
        <div className="px-6 py-3.5 border-b border-neutral-200 dark:border-[#242930] bg-neutral-50/70 dark:bg-[#111315] flex flex-wrap items-center justify-between gap-4 shrink-0">
          {/* Active Mapping Dual-Axis Readout */}
          <div className="flex flex-wrap items-center gap-6 text-xs">
            <div>
              <span className="text-neutral-500 dark:text-neutral-400 block">Active EPG Source</span>
              <span className="font-semibold text-neutral-900 dark:text-neutral-100 font-mono">
                {selectedProvider ? `${selectedProvider} · ${selectedKey ?? ''}` : 'No selected guide'}
              </span>
            </div>
            <div>
              <span className="text-neutral-500 dark:text-neutral-400 block">
                Mapping Confidence
              </span>
              <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                <EpgConfidenceIndicator
                  confidence={confidence}
                  potentialMismatch={mismatch}
                  userVerified={userVerified}
                />
                <span className="font-normal text-neutral-500 ml-1">
                  ({currentConfig.approved ? 'Approved' : 'Needs review'})
                </span>
                {auditStatus === 'stale' && <span className="ml-1">· Audit stale</span>}
                {comparisons?.map(comparison => (
                  <span key={comparison.providerId + comparison.providerChannelId} className="block font-normal">
                    {comparison.providerId} · {comparison.outcome} · {comparison.overlap} overlapping
                  </span>
                ))}
              </span>
            </div>
            <div>
              <span className="text-neutral-500 dark:text-neutral-400 block">
                Actual Schedule Availability
              </span>
              <span
                className={`font-semibold ${
                  currentConfig.scheduleAvailable
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {currentConfig.scheduleAvailable ? 'Verified listings present' :
                  (!targetItem && channel.epgVerificationReason) || 'No usable programmes for this mapping'}
              </span>
            </div>
          </div>

          {/* Lock / Reset / Remove Controls */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              disabled={mappingBusy || (!currentConfig.locked && !savedMapping && !canPinSelectedGuide)}
              onClick={() =>
                updateSmartEpgConfig({
                  channelId: channel.id,
                  playlistId: targetPlaylist?.id,
                  itemId: targetItem?.itemId,
                  patch: !currentConfig.locked && !savedMapping && canPinSelectedGuide
                    ? { ...currentConfig, locked: true }
                    : { locked: !currentConfig.locked },
                })
              }
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                currentConfig.locked
                  ? 'border-emerald-500/50 bg-emerald-500/12 text-emerald-700 dark:text-emerald-400'
                  : 'border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830]'
              }`}
              title={savedMapping || canPinSelectedGuide
                ? 'Protect the selected mapping from automatic replacement'
                : 'Apply a provider to lock its mapping'}
            >
              {currentConfig.locked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
              <span>{currentConfig.locked ? 'Locked' : 'Lock Mapping'}</span>
            </button>
            {savedMapping && mappingId && !userVerified && currentConfig.scheduleAvailable && (
              <button className="badge-soft" disabled={mappingBusy} onClick={() => updateSmartEpgConfig({
                channelId: channel.id, playlistId: targetPlaylist?.id, itemId: targetItem?.itemId,
                patch: { confirmMappingId: mappingId },
              })}>Confirm selected guide</button>
            )}

            <button
              onClick={() =>
                resetToAutoSmartEpgMapping({
                  channelId: channel.id,
                  playlistId: targetPlaylist?.id,
                  itemId: targetItem?.itemId,
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830] whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset to Auto</span>
            </button>

            <button
              onClick={() =>
                removeSmartEpgMapping({
                  channelId: channel.id,
                  playlistId: targetPlaylist?.id,
                  itemId: targetItem?.itemId,
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B] text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Remove Mapping</span>
            </button>
          </div>
        </div>

        {/* Sub-Navigation Tabs */}
        <div className="px-6 py-2.5 border-b border-neutral-200 dark:border-[#242930] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="inline-flex p-1 rounded-lg bg-neutral-100 dark:bg-[#1B1F25]">
            <button
              onClick={() => setActiveTab('suggestions')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'suggestions'
                  ? 'bg-white dark:bg-[#262C35] text-neutral-900 dark:text-neutral-100 shadow-xs'
                  : 'text-neutral-600 dark:text-neutral-400'
              }`}
            >
              Suggested Sources ({suggestions.length})
            </button>
            <button
              onClick={() => setActiveTab('compare')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'compare'
                  ? 'bg-white dark:bg-[#262C35] text-neutral-900 dark:text-neutral-100 shadow-xs'
                  : 'text-neutral-600 dark:text-neutral-400'
              }`}
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span>Compare Side-by-Side</span>
            </button>
            <button
              onClick={() => setActiveTab('manual')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === 'manual'
                  ? 'bg-white dark:bg-[#262C35] text-neutral-900 dark:text-neutral-100 shadow-xs'
                  : 'text-neutral-600 dark:text-neutral-400'
              }`}
            >
              Manual Search & Custom XMLTV
            </button>
          </div>

          <span className="text-xs text-neutral-500 dark:text-neutral-400">
            Policy mode:{' '}
            <span className="font-semibold text-neutral-800 dark:text-neutral-200 capitalize">
              {activeMode.replace('_', ' ')}
            </span>
            {currentConfig.fallbackProviderIds.length > 0 && (
              <>
                <span className="mx-1.5">·</span>
                <span>Fallbacks: {currentConfig.fallbackProviderIds.join(', ')}</span>
              </>
            )}
          </span>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {/* TAB 1: SUGGESTED EPG SOURCES + SCHEDULE PREVIEW */}
          {activeTab === 'suggestions' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Ranked Suggestions List */}
              <div className="lg:col-span-8 space-y-3">
                {loadingSuggestions && !suggestions.length ? (
                  <div className="py-12 text-center text-xs text-neutral-500">
                    Evaluating feed identity, country, regional compatibility, and schedule availability…
                  </div>
                ) : (
                  rankedSuggestions.map((sug, index) => {
                    const isSelected =
                      !currentConfig.removed &&
                      currentConfig.selectedSuggestionId === sug.suggestionId;
                    const isPreviewed = previewSuggestionId === sug.suggestionId;
                    const isFallback = currentConfig.fallbackProviderIds.includes(sug.suggestionId);
                    const inCompare =
                      compareIds[0] === sug.suggestionId || compareIds[1] === sug.suggestionId;

                    return (
                      <div
                        key={sug.suggestionId}
                        className={`rounded-xl border p-4 transition-colors ${
                          isSelected
                            ? 'border-emerald-500 bg-emerald-500/6 dark:bg-emerald-500/8'
                            : isPreviewed
                            ? 'border-neutral-400 dark:border-[#3D4652] bg-neutral-50/70 dark:bg-[#191D22]'
                            : 'border-neutral-200 dark:border-[#242930] bg-white dark:bg-[#171A1D]'
                        }`}
                      >
                        {/* Card Top: Provider + Status + Actions */}
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-mono text-neutral-400">
                                #{index + 1}
                              </span>
                              <span className="text-sm font-display font-bold text-neutral-900 dark:text-neutral-100">
                                {sug.providerName}
                              </span>
                              <span className="text-neutral-300 dark:text-neutral-700">·</span>
                              <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                                {sug.providerChannelName}
                              </span>
                              <span className="text-neutral-300 dark:text-neutral-700">·</span>
                              <MatchStatusIndicator status={sug.matchStatus} />
                            </div>

                            <p className="mt-1.5 text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                              {sug.matchReason}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => setPreviewSuggestionId(sug.suggestionId)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                                isPreviewed
                                  ? 'border-neutral-900 dark:border-neutral-200 bg-neutral-900 dark:bg-neutral-100 text-white dark:text-neutral-900'
                                  : 'border-neutral-200 dark:border-[#2D333B] text-neutral-700 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-[#232830]'
                              }`}
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Preview</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => toggleCompareCandidate(sug.suggestionId)}
                              className={`px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                                inCompare
                                  ? 'border-sky-500/60 bg-sky-500/12 text-sky-700 dark:text-sky-400'
                                  : 'border-neutral-200 dark:border-[#2D333B] text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-[#232830]'
                              }`}
                            >
                              {inCompare ? 'In Compare' : 'Compare'}
                            </button>

                            {!isSelected && (
                              <button
                                type="button"
                                onClick={() => handleToggleFallback(sug.suggestionId)}
                                className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border transition-colors ${
                                  isFallback
                                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                                    : 'border-neutral-200 dark:border-[#2D333B] text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-[#232830]'
                                }`}
                              >
                                <Shield className="w-3.5 h-3.5" />
                                <span>{isFallback ? 'Fallback ✓' : 'Set Fallback'}</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => void handleSelectSuggestion(sug)}
                              disabled={mappingBusy}
                              className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                                isSelected
                                  ? 'bg-emerald-600 text-white'
                                  : 'bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600 hover:text-white'
                              }`}
                            >
                              {isSelected && <Check className="w-3.5 h-3.5" />}
                              <span>
                                {isSelected
                                  ? currentConfig.approved
                                    ? 'Selected'
                                    : 'Approve Match'
                                  : 'Select Source'}
                              </span>
                            </button>
                          </div>
                        </div>

                        {/* All 14 Required Suggestion Attributes Grid */}
                        <div className="mt-3.5 pt-3.5 border-t border-neutral-200/80 dark:border-[#242930] grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-x-4 gap-y-2.5 text-xs">
                          <div>
                            <span className="text-neutral-400 dark:text-neutral-500 block">
                              Exact XMLTV ID
                            </span>
                            <span className="font-mono text-neutral-900 dark:text-neutral-100 break-all">
                              {sug.exactXmltvId}
                            </span>
                          </div>
                          <div>
                            <span className="text-neutral-400 dark:text-neutral-500 block">
                              Provider Channel ID
                            </span>
                            <span className="font-mono text-neutral-800 dark:text-neutral-200 break-all">
                              {sug.providerChannelId}
                            </span>
                          </div>
                          <div>
                            <span className="text-neutral-400 dark:text-neutral-500 block">
                              Country & Language
                            </span>
                            <span className="text-neutral-800 dark:text-neutral-200">
                              {sug.countryFlag} {sug.countryName} · {sug.language}
                            </span>
                          </div>
                          <div>
                            <span className="text-neutral-400 dark:text-neutral-500 block">
                              Regional Feed & TZ
                            </span>
                            <span className="text-neutral-800 dark:text-neutral-200">
                              {sug.regionalFeed} (UTC{sug.timezoneOffsetHours >= 0 ? '+' : ''}
                              {sug.timezoneOffsetHours})
                            </span>
                          </div>
                          <div>
                            <span className="text-neutral-400 dark:text-neutral-500 block">
                              Match evidence
                            </span>
                            <span className="font-semibold capitalize text-neutral-900 dark:text-neutral-100">
                              {sug.matchStatus.replaceAll('_', ' ')}
                            </span>
                          </div>
                          <div>
                            <span className="text-neutral-400 dark:text-neutral-500 block">
                              Schedule Availability
                            </span>
                            <span
                              className={`font-medium ${
                                sug.scheduleAvailable
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {sug.scheduleAvailable
                                ? `${sug.availableScheduleDates.join(', ')} (${sug.scheduleCoverageHours}h)`
                                : 'No dates available'}
                            </span>
                          </div>
                          <div>
                            <span className="text-neutral-400 dark:text-neutral-500 block">
                              Current / Upcoming
                            </span>
                            <span className="text-neutral-800 dark:text-neutral-200 block truncate">
                              {sug.currentProgramme
                                ? `${formatClockTime(sug.currentProgramme.startTime)} ${sug.currentProgramme.title}`
                                : 'No current programme'}
                            </span>
                            {sug.upcomingProgramme && (
                              <span className="text-[11px] text-neutral-500 block truncate">
                                Next: {formatClockTime(sug.upcomingProgramme.startTime)}{' '}
                                {sug.upcomingProgramme.title}
                              </span>
                            )}
                          </div>
                          <div>
                            <span className="text-neutral-400 dark:text-neutral-500 block">
                              Last Retrieved
                            </span>
                            <span className="font-mono tabular-nums text-neutral-700 dark:text-neutral-300">
                              {sug.lastSuccessfulRetrieval
                                ? formatRelativeTime(sug.lastSuccessfulRetrieval)
                                : 'Never'}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* Right Column: Live Schedule Preview of Selected Suggestion */}
              <div className="lg:col-span-4 rounded-xl border border-neutral-200 dark:border-[#242930] bg-neutral-50/70 dark:bg-[#171A1D] p-4 sticky top-0">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-neutral-200 dark:border-[#242930]">
                  <div>
                    <h3 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
                      Schedule Preview
                    </h3>
                    <p className="text-xs text-neutral-500 truncate">
                      {previewSuggestion
                        ? `${previewSuggestion.providerName} · ${previewSuggestion.timezone}`
                        : 'Select a suggestion to preview'}
                    </p>
                  </div>
                  {previewSuggestion && (
                    <span className="text-xs font-mono text-neutral-500">
                      {previewSuggestion.scheduleCoverageHours}h
                    </span>
                  )}
                </div>

                {!previewSuggestion ? (
                  <p className="py-8 text-center text-xs text-neutral-500">
                    Click Preview on any EPG source to inspect its programme timeline.
                  </p>
                ) : previewProgrammes.length === 0 ? (
                  <div className="py-8 text-center">
                    <Calendar className="w-6 h-6 text-rose-500 mx-auto" />
                    <p className="mt-2 text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                      Missing Verified Schedule
                    </p>
                    <p className="mt-1 text-xs text-neutral-500">
                      This source returned zero programme entries. Unverified schedules are never fabricated.
                    </p>
                  </div>
                ) : (
                  <div className="mt-3 space-y-2 max-h-[420px] overflow-y-auto pr-1">
                    {previewProgrammes.map((p) => (
                      <div
                        key={p.id}
                        className="p-2.5 rounded-lg bg-white dark:bg-[#111315] border border-neutral-200 dark:border-[#242930] text-xs"
                      >
                        <div className="flex items-center justify-between font-mono tabular-nums text-[11px] text-emerald-600 dark:text-emerald-400">
                          <span>
                            {formatClockTime(p.startTime)} – {formatClockTime(p.endTime)}
                          </span>
                          <span className="text-neutral-400">{p.durationMin}m</span>
                        </div>
                        <p className="mt-0.5 font-semibold text-neutral-900 dark:text-neutral-100">
                          {p.title}
                        </p>
                        <p className="mt-0.5 text-[11px] text-neutral-500 line-clamp-2">
                          {p.description}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: SIDE-BY-SIDE COMPARISON */}
          {activeTab === 'compare' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                    Source A
                  </label>
                  <select
                    value={compareIds[0] ?? ''}
                    onChange={(e) => setCompareIds([e.target.value, compareIds[1]])}
                    className="w-full px-3 py-2 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                  >
                    {suggestions.map((s) => (
                      <option key={s.suggestionId} value={s.suggestionId}>
                        {s.providerName} — {s.providerChannelName} ({s.regionalFeed})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-neutral-600 dark:text-neutral-400 mb-1.5">
                    Source B
                  </label>
                  <select
                    value={compareIds[1] ?? ''}
                    onChange={(e) => setCompareIds([compareIds[0], e.target.value])}
                    className="w-full px-3 py-2 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                  >
                    {suggestions.map((s) => (
                      <option key={s.suggestionId} value={s.suggestionId}>
                        {s.providerName} — {s.providerChannelName} ({s.regionalFeed})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {[
                  { src: compareSourceA, progs: compareScheduleA, label: 'Source A' },
                  { src: compareSourceB, progs: compareScheduleB, label: 'Source B' },
                ].map(({ src, progs, label }) => (
                  <div
                    key={label}
                    className="rounded-xl border border-neutral-200 dark:border-[#242930] bg-neutral-50/50 dark:bg-[#171A1D] overflow-hidden"
                  >
                    {src ? (
                      <>
                        <div className="p-4 border-b border-neutral-200 dark:border-[#242930] flex items-start justify-between gap-3">
                          <div>
                            <p className="text-sm font-display font-bold text-neutral-900 dark:text-neutral-100">
                              {src.providerName}
                            </p>
                            <p className="text-xs text-neutral-500 mt-0.5">
                              {src.countryFlag} {src.regionalFeed} · {src.timezone} (UTC
                              {src.timezoneOffsetHours >= 0 ? '+' : ''}
                              {src.timezoneOffsetHours})
                            </p>
                            <div className="mt-1.5 flex items-center gap-2">
                              <MatchStatusIndicator status={src.matchStatus} />
                              <span className="text-xs text-neutral-500">
                                · Evidence shown in suggestions
                              </span>
                            </div>
                          </div>
                          <button
                            onClick={() => handleSelectSuggestion(src)}
                            className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white shrink-0"
                          >
                            Use {label}
                          </button>
                        </div>

                        <div className="p-4 space-y-2 max-h-[380px] overflow-y-auto">
                          {progs.length === 0 ? (
                            <p className="py-8 text-center text-xs text-neutral-500">
                              No verified schedule blocks available from this source.
                            </p>
                          ) : (
                            progs.map((p) => (
                              <div
                                key={p.id}
                                className="p-2.5 rounded-lg bg-white dark:bg-[#111315] border border-neutral-200 dark:border-[#242930] text-xs"
                              >
                                <div className="flex items-center justify-between font-mono tabular-nums text-[11px] text-emerald-600 dark:text-emerald-400">
                                  <span>
                                    {formatClockTime(p.startTime)} – {formatClockTime(p.endTime)}
                                  </span>
                                  <span className="text-neutral-400">{p.durationMin}m</span>
                                </div>
                                <p className="mt-0.5 font-semibold text-neutral-900 dark:text-neutral-100">
                                  {p.title}
                                </p>
                              </div>
                            ))
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="p-8 text-center text-xs text-neutral-500">
                        Select a source above to compare.
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* TAB 3: MANUAL SEARCH & CUSTOM XMLTV URL */}
          {activeTab === 'manual' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Manual Search */}
              <div className="lg:col-span-7 space-y-4">
                <div>
                  <h3 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
                    Search Alternative EPG Mappings
                  </h3>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    Search across regional directories, provider IDs, or alternate country feeds
                  </p>
                </div>

                <form onSubmit={handleManualSearch} className="flex gap-2">
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={manualQuery}
                      onChange={(e) => setManualQuery(e.target.value)}
                      placeholder="Search provider, XMLTV ID, country, or regional feed…"
                      className="w-full pl-9 pr-3 py-2 text-xs rounded-lg bg-neutral-50 dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={searchingManual}
                    className="px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap"
                  >
                    {searchingManual ? 'Searching…' : 'Search Directory'}
                  </button>
                </form>

                <div className="space-y-2.5">
                  {(manualResults.length > 0 ? manualResults : suggestions).map((res) => (
                    <div
                      key={res.suggestionId}
                      className="p-3.5 rounded-xl border border-neutral-200 dark:border-[#242930] bg-white dark:bg-[#171A1D] flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                            {res.providerName} · {res.providerChannelName}
                          </span>
                          <MatchStatusIndicator status={res.matchStatus} />
                        </div>
                        <p className="text-[11px] text-neutral-500 mt-1">
                          {res.exactXmltvId} · {res.countryFlag} {res.regionalFeed} ·{' '}
                          {res.scheduleAvailable ? `${res.scheduleCoverageHours}h guide` : 'No schedule'}
                        </p>
                      </div>
                      <button
                        onClick={() => handleSelectSuggestion(res)}
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600/15 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-600 hover:text-white shrink-0"
                      >
                        Select
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Custom XMLTV URL & Channel ID */}
              <form
                onSubmit={handleAddCustomXmltv}
                className="lg:col-span-5 rounded-xl border border-neutral-200 dark:border-[#242930] bg-neutral-50/70 dark:bg-[#171A1D] p-5 space-y-4 h-fit"
              >
                <div>
                  <h3 className="text-sm font-display font-semibold text-neutral-900 dark:text-neutral-100">
                    Add Custom XMLTV Source
                  </h3>
                  <p className="text-xs text-neutral-500 mt-0.5">
                    Enter a guide URL or upload an XMLTV file. The server checks for programmes under the exact channel ID.
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1">Provider Label</label>
                  <input
                    type="text"
                    required
                    value={customProviderLabel}
                    onChange={(e) => setCustomProviderLabel(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg bg-white dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium mb-1">XMLTV Source URL</label>
                  <input
                    type="url"
                    required={!customFile}
                    value={customUrl}
                    onChange={(e) => setCustomUrl(e.target.value)}
                    placeholder="http://192.168.1.50:8080/epg/local.xml"
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-white dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                  />
                </div>

                <label className="block text-xs font-medium">Or upload XMLTV
                  <input type="file" accept=".xml,.gz" className="mt-1 block w-full"
                    onChange={event => setCustomFile(event.target.files?.[0] ?? null)} />
                </label>

                <div>
                  <label className="block text-xs font-medium mb-1">Exact XMLTV Channel ID</label>
                  <input
                    type="text"
                    required
                    value={customXmltvId}
                    onChange={(e) => setCustomXmltvId(e.target.value)}
                    placeholder={channel.id}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-white dark:bg-[#111315] border border-neutral-200 dark:border-[#2A3038]"
                  />
                </div>

                <button
                  type="submit"
                  className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{customLoading ? 'Validating XMLTV…' : 'Validate XMLTV Candidate'}</span>
                </button>
              </form>
            </div>
          )}
        </div>

        {/* Incompatible Feed Manual Confirmation Overlay */}
        {mismatchConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <div className="w-full max-w-md premium-card border border-amber-500/40 p-6 shadow-2xl space-y-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
                <div>
                  <h4 className="text-sm font-display font-bold text-neutral-900 dark:text-neutral-100">
                    Incompatible Feed Warning
                  </h4>
                  <p className="mt-1 text-xs text-neutral-600 dark:text-neutral-400 leading-relaxed">
                    <strong>{mismatchConfirm.providerName}</strong> ({mismatchConfirm.providerChannelName}) is flagged as{' '}
                    <strong>{mismatchConfirm.matchStatus.replace('_', ' ')}</strong>: {mismatchConfirm.matchReason}
                  </p>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setMismatchConfirm(null)}
                  className="px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-[#2D333B]"
                >
                  Cancel
                </button>
                <button
                  onClick={() => handleSelectSuggestion(mismatchConfirm, true)}
                  className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-amber-600 hover:bg-amber-700 text-white"
                >
                  Use Anyway
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
