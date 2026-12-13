import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  HelpCircle,
  MinusCircle,
  XCircle,
} from 'lucide-react';
import {
  Channel, EpgClassification, EpgConfidence, EpgMatchStatus, EpgStatus, StreamStatus,
} from '../types/iptv';
import { MATCH_STATUS_META } from '../services/smartEpgMatcher';

/**
 * Deterministic studio-grade broadcast emblem for channels.
 * Avoids broken external URLs and looks crisp in both light and dark themes.
 */
export const ChannelLogo: React.FC<{
  logoText: string;
  url?: string;
  accent: string;
  bg?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}> = ({ logoText, url, accent, bg, size = 'md', className = '' }) => {
  const dimensions = {
    xs: 'w-7 h-7 text-[10px] rounded-md',
    sm: 'w-9 h-9 text-[11px] rounded-lg',
    md: 'w-11 h-11 text-xs rounded-lg',
    lg: 'w-14 h-14 text-sm rounded-xl',
    xl: 'w-20 h-20 text-lg rounded-xl',
  }[size];

  return (
    <div
      className={`relative shrink-0 inline-flex items-center justify-center font-display font-bold tracking-tight select-none border border-black/10 dark:border-white/10 overflow-hidden ${dimensions} ${className}`}
      style={{
        backgroundColor: bg || '#1A1F24',
        color: '#F8FAFC',
      }}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 40 40"
        className="absolute inset-0 w-full h-full opacity-25 pointer-events-none"
        preserveAspectRatio="none"
      >
        <path d="M0 32 L40 20 L40 40 L0 40 Z" fill={accent} />
        <rect x="0" y="0" width="40" height="3" fill={accent} />
      </svg>
      <span className="relative z-10 px-1 truncate">{logoText}</span>
      {url && /^https?:\/\//i.test(url) && <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer"
        className="absolute inset-0 z-20 h-full w-full object-contain bg-white"
        onError={event => { event.currentTarget.style.display = 'none'; }} />}
    </div>
  );
};

/**
 * Unboxed semantic status indicators (icon + text, never hue-only, zero-pill discipline).
 */
export const StreamStatusIndicator: React.FC<{
  status: StreamStatus;
  compact?: boolean;
}> = ({ status, compact = false }) => {
  if (status === 'verified') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>{compact ? 'Verified' : 'Stream verified'}</span>
      </span>
    );
  }
  if (status === 'unavailable') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400 whitespace-nowrap">
        <XCircle className="w-3.5 h-3.5 shrink-0" />
        <span>{compact ? 'Unavailable' : 'Stream unavailable'}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-500 dark:text-neutral-400 whitespace-nowrap">
      <MinusCircle className="w-3.5 h-3.5 shrink-0" />
      <span>{{ not_tested: 'Not tested', reachable: 'Reachable', timeout: 'Timeout',
        unsupported: 'Unsupported', authentication_required: 'Authentication required' }[status]}</span>
    </span>
  );
};

export const ReliabilityIndicator: React.FC<{
  score?: number | null;
  unstable?: boolean;
  label?: string;
  className?: string;
}> = ({ score, unstable = false, label = 'reliability', className = '' }) => {
  if (score === undefined || score === null) return null;
  const bounded = Math.max(0, Math.min(100, Math.round(score)));
  const tone = bounded >= 80 && !unstable
    ? 'bg-emerald-500 text-emerald-700 dark:text-emerald-400'
    : bounded >= 55
      ? 'bg-amber-500 text-amber-700 dark:text-amber-400'
      : 'bg-rose-500 text-rose-700 dark:text-rose-400';
  return (
    <span
      className={`inline-flex items-center gap-1 text-[11px] font-medium tabular-nums whitespace-nowrap ${tone.split(' ').slice(1).join(' ')} ${className}`}
      title={`Stream ${label}: ${bounded}%${unstable ? ' (unstable cadence)' : ''}`}
    >
      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${tone.split(' ')[0]}`} />
      {bounded}%
    </span>
  );
};

export const EpgStatusIndicator: React.FC<{
  status: EpgStatus;
  classification?: EpgClassification;
  compact?: boolean;
}> = ({ status, classification, compact = false }) => {
  if (classification === 'expired' && status !== 'verified') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>EPG expired</span>
      </span>
    );
  }
  if (status === 'verified') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>{compact ? 'Verified' : 'EPG verified'}</span>
      </span>
    );
  }
  if (status === 'partial' || status === 'potential') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>{status === 'potential' ? 'Potential EPG' : 'Partial EPG'}</span>
      </span>
    );
  }
  if (status === 'missing') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 dark:text-rose-400 whitespace-nowrap">
        <XCircle className="w-3.5 h-3.5 shrink-0" />
        <span>EPG missing</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-500 dark:text-neutral-400 whitespace-nowrap">
      <HelpCircle className="w-3.5 h-3.5 shrink-0" />
      <span>Not tested</span>
    </span>
  );
};

const EPG_CONFIDENCE_META: Record<EpgConfidence, { label: string; className: string }> = {
  high: { label: 'High confidence', className: 'text-emerald-700 dark:text-emerald-400' },
  medium: { label: 'Medium confidence', className: 'text-sky-700 dark:text-sky-400' },
  low: { label: 'Low confidence', className: 'text-amber-700 dark:text-amber-400' },
  unverified: { label: 'EPG unverified', className: 'text-neutral-500 dark:text-neutral-400' },
};

export const EpgConfidenceIndicator: React.FC<{
  confidence?: EpgConfidence;
  potentialMismatch?: boolean;
  userVerified?: boolean;
  compact?: boolean;
}> = ({ confidence, potentialMismatch = false, userVerified = false, compact = false }) => {
  if (!confidence) return null;
  const meta = EPG_CONFIDENCE_META[confidence];
  const Icon = potentialMismatch ? AlertTriangle
    : confidence === 'high' ? CheckCircle2 : confidence === 'unverified' ? HelpCircle : AlertTriangle;
  return (
    <span
      className={`inline-flex items-center gap-1 font-medium whitespace-nowrap ${
        compact ? 'text-[11px]' : 'text-xs'
      } ${potentialMismatch ? 'text-rose-700 dark:text-rose-400' : meta.className}`}
      title={potentialMismatch ? 'EPG mapping has review warnings' : 'Estimated mapping confidence from cached evidence'}
    >
      <Icon className={compact ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0'} />
      <span>{meta.label}</span>
      {potentialMismatch && <span>· Potential mismatch</span>}
      {userVerified && <span>· User verified</span>}
    </span>
  );
};

export const MatchStatusIndicator: React.FC<{
  status: EpgMatchStatus;
  compact?: boolean;
}> = ({ status, compact = false }) => {
  const meta = MATCH_STATUS_META[status] ?? MATCH_STATUS_META.unverified_source;
  const colorClass =
    meta.tone === 'emerald'
      ? 'text-emerald-700 dark:text-emerald-400'
      : meta.tone === 'sky'
      ? 'text-sky-700 dark:text-sky-400'
      : meta.tone === 'amber'
      ? 'text-amber-700 dark:text-amber-400'
      : meta.tone === 'rose'
      ? 'text-rose-700 dark:text-rose-400'
      : 'text-neutral-500 dark:text-neutral-400';

  const Icon =
    meta.tone === 'emerald'
      ? CheckCircle2
      : meta.tone === 'amber'
      ? AlertTriangle
      : meta.tone === 'rose'
      ? XCircle
      : HelpCircle;

  return (
    <span
      className={`inline-flex items-center gap-1 font-medium whitespace-nowrap ${
        compact ? 'text-[11px]' : 'text-xs gap-1.5'
      } ${colorClass}`}
      title={meta.description}
    >
      <Icon className={compact ? 'w-3 h-3 shrink-0' : 'w-3.5 h-3.5 shrink-0'} />
      <span>{meta.label}</span>
    </span>
  );
};

export function formatRelativeTime(iso?: string): string {
  if (!iso) return 'Never';
  const diffMs = Date.now() - new Date(iso).getTime();
  const absMin = Math.round(Math.abs(diffMs) / 60000);
  if (absMin < 1) return diffMs >= 0 ? 'Just now' : 'In <1 min';
  if (absMin < 60) return diffMs >= 0 ? `${absMin}m ago` : `In ${absMin}m`;
  const hrs = Math.round(absMin / 60);
  if (hrs < 24) return diffMs >= 0 ? `${hrs}h ago` : `In ${hrs}h`;
  const days = Math.round(hrs / 24);
  return diffMs >= 0 ? `${days}d ago` : `In ${days}d`;
}

export function formatClockTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function formatChannelProviderLabel(channel: Channel): string {
  if (!channel.selectedEpgProviderId) return 'None';
  const match = channel.epgProviders.find((p) => p.providerId === channel.selectedEpgProviderId);
  return match ? match.providerName : 'None';
}
