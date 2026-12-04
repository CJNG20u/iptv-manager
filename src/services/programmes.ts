import type { Channel, EpgProgramme } from '../types/iptv';

export interface CurrentNextProgramme {
  current: EpgProgramme | null;
  next: EpgProgramme | null;
  progressPct: number;
}

export function getCurrentAndNextProgramme(
  programmes: EpgProgramme[],
  nowMs = Date.now()
): CurrentNextProgramme {
  if (!programmes.length) {
    return { current: null, next: null, progressPct: 0 };
  }

  const ordered = [...programmes].sort(
    (a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
  );

  for (let i = 0; i < ordered.length; i++) {
    const p = ordered[i];
    const start = new Date(p.startTime).getTime();
    const end = new Date(p.endTime).getTime();
    if (nowMs >= start && nowMs < end) {
      const progressPct = Math.min(100, Math.max(0, Math.round(((nowMs - start) / (end - start)) * 100)));
      return {
        current: p,
        next: ordered[i + 1] ?? null,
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

/**
 * Discovery pages fetch a compact current/upcoming summary with each catalog
 * result, while playlist state carries full timelines. Prefer the full timeline
 * and fall back to the API summary so verified future-only guides are visible.
 */
export function getChannelCurrentAndNext(
  channel: Channel,
  programmes: EpgProgramme[] | undefined,
  nowMs = Date.now()
): CurrentNextProgramme {
  const timeline = programmes?.length
    ? programmes
    : [channel.currentProgramme, channel.upcomingProgramme].filter(
        (programme): programme is EpgProgramme => Boolean(programme)
      );
  return getCurrentAndNextProgramme(timeline, nowMs);
}
