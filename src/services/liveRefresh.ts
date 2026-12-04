// A refresh requested during a read runs once more after that read settles.
export function createRefreshQueue<T>(read: (signal: AbortSignal) => Promise<T>, accept: (value: T) => void,
                                      onError: (error: unknown) => void) {
  let running: Promise<void> | undefined;
  let controller: AbortController | undefined;
  let queued = false;

  function refresh(): Promise<void> {
    queued = true;
    if (running) return running;
    running = Promise.resolve().then(async () => {
      try {
        while (queued) {
          queued = false;
          const request = new AbortController();
          controller = request;
          try {
            const value = await read(request.signal);
            if (!request.signal.aborted) accept(value);
          } catch (error) {
            if (!request.signal.aborted) onError(error);
          }
        }
      } finally {
        controller = undefined;
        running = undefined;
      }
    });
    return running;
  }

  return {
    refresh,
    cancel() {
      queued = false;
      controller?.abort();
    },
  };
}

// Preserve references for otherwise unchanged API snapshots and keyed rows.
export function retainEqual<T>(previous: T, next: T): T {
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

export function reconcileRows<T extends { id: string }>(previous: T[], next: T[]): T[] {
  const byId = new Map(previous.map(row => [row.id, row]));
  const rows = next.map(row => retainEqual(byId.get(row.id), row) ?? row);
  return rows.length === previous.length && rows.every((row, index) => row === previous[index]) ? previous : rows;
}

// Keep the displayed order of known entities when the server returns a different order.
export function reconcileCollection<T extends { id: string }>(previous: T[], next: T[]): T[] {
  const byId = new Map(next.map(row => [row.id, row]));
  const ordered: T[] = [];
  for (const row of previous) {
    const updated = byId.get(row.id);
    if (updated) ordered.push(updated);
    byId.delete(row.id);
  }
  return reconcileRows(previous, [...ordered, ...byId.values()]);
}
