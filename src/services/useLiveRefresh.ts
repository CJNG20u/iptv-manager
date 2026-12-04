import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';
import { createRefreshQueue } from './liveRefresh';

export function useLiveRefresh<T>(
  key: string | null,
  revision: string,
  delay: number,
  read: (key: string, signal: AbortSignal) => Promise<T>,
  accept: (value: T) => void,
  onError: (error: unknown) => void,
) {
  const readLatest = useEffectEvent(read);
  const acceptLatest = useEffectEvent(accept);
  const errorLatest = useEffectEvent(onError);
  const getDelay = useEffectEvent(() => delay);
  const failed = useRef(false);
  const keyRef = useRef(key);
  const queueRef = useRef<ReturnType<typeof createRefreshQueue<T>> | null>(null);

  useLayoutEffect(() => {
    keyRef.current = key;
    queueRef.current ??= createRefreshQueue(
      signal => readLatest(keyRef.current!, signal),
      value => { failed.current = false; acceptLatest(value); },
      error => { failed.current = true; errorLatest(error); },
    );
    return () => {
      keyRef.current = null;
      queueRef.current?.cancel();
    };
  }, [key]);

  useEffect(() => {
    if (key === null) return;
    let active = true;
    let timer: number;
    const tick = async () => {
      await queueRef.current!.refresh();
      const interval = getDelay() || (failed.current ? 10000 : 0);
      if (active && interval > 0) timer = window.setTimeout(tick, interval);
    };
    void tick();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key, revision, delay]);

  return useCallback(() => keyRef.current === null ? undefined : queueRef.current?.refresh(), []);
}
