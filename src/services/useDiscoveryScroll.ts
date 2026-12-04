import { useLayoutEffect, useRef, useState } from 'react';
import { readPreference, savePreference } from './preferences';

export function useDiscoveryScroll(ready: boolean) {
  const [savedScroll] = useState(() => readPreference('discover:scroll', 0, true));
  const target = useRef<number | null>(savedScroll);

  useLayoutEffect(() => {
    const save = () => {
      if (target.current === null) savePreference('discover:scroll', window.scrollY, true);
    };
    const cancel = () => { target.current = null; };
    const inputEvents = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    inputEvents.forEach(event => window.addEventListener(event, cancel, { passive: true }));
    window.addEventListener('pagehide', save);
    return () => {
      save();
      window.removeEventListener('pagehide', save);
      inputEvents.forEach(event => window.removeEventListener(event, cancel));
    };
  }, []);

  useLayoutEffect(() => {
    if (!ready || target.current === null) return;
    const restore = () => {
      if (target.current === null) return;
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      if (maxScroll < target.current) return;
      window.scrollTo({ top: target.current, behavior: 'instant' });
      target.current = null;
    };
    const observer = new ResizeObserver(restore);
    observer.observe(document.body);
    restore();
    // A shorter result set may make the old position unreachable.
    const timeout = window.setTimeout(() => { target.current = null; observer.disconnect(); }, 3000);
    return () => {
      observer.disconnect();
      window.clearTimeout(timeout);
    };
  }, [ready]);
}
