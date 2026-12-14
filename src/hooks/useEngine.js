// NeutronTrader - engine host state and push events for the renderer.

import { useEffect, useState } from 'react';
import { engine, engineAvailable } from '../services/engineService';

// Host state (up / starting / restarting / down) plus plugin status, kept fresh from push events.
export function useEngineStatus() {
  const [host, setHost] = useState(null);
  const [pluginStatus, setPluginStatus] = useState(null);

  useEffect(() => {
    if (!engineAvailable()) return undefined;
    let alive = true;
    const refresh = async () => {
      try {
        const h = await engine.hostStatus();
        if (alive) setHost(h);
        if (h.state === 'up') {
          const s = await engine.status();
          if (alive) setPluginStatus(s.plugin);
        }
      } catch {
        /* the next event or tick retries */
      }
    };
    refresh();
    const off = engine.onEvent(({ event, data }) => {
      if (event === 'engine:state') setHost(data);
      if (event === 'plugin:status') setPluginStatus(data);
      if (event === 'engine:ready') setTimeout(refresh, 1500);
    });
    const timer = setInterval(refresh, 15000);
    return () => {
      alive = false;
      off();
      clearInterval(timer);
    };
  }, []);

  return { host, pluginStatus };
}

// Subscribe to engine push events whose name starts with one of the prefixes.
export function useEngineEvents(prefixes, handler) {
  useEffect(() => {
    if (!engineAvailable()) return undefined;
    return engine.onEvent(({ event, data }) => {
      if (prefixes.some((p) => event.startsWith(p))) handler(event, data);
    });
  }, [prefixes.join('|')]);
}
