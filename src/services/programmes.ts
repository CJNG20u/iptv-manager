import type { EpgProgramme } from '../types/iptv';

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
