import { useEffect, useRef, useState } from "react";
import type { RunEvent } from "./api.ts";

export interface Entry {
  seq: number;
  event: RunEvent;
}

/** Acompanha os eventos gravados no servidor. Recarregar a página lê tudo de novo, sem perder nada. */
export function useRunEvents(runId: string, onEnd?: () => void) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [offline, setOffline] = useState(false);
  const end = useRef(onEnd);
  end.current = onEnd;

  useEffect(() => {
    let source: EventSource;
    let retry: ReturnType<typeof setTimeout>;
    let flush: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    let pending: Entry[] = [];
    const apply = () => {
      flush = undefined;
      const batch = pending;
      pending = [];
      // Uma análise retomada recomeça do início; o que veio antes não vale mais.
      const restart = batch.findLastIndex(({ event }) => event.stage === "copy");
      setEntries((all) => (restart >= 0 ? batch.slice(restart) : [...all, ...batch]));
    };
    const connect = () => {
      source = new EventSource(`/api/runs/${runId}/events`);
      source.onopen = () => setOffline(false);
      source.onmessage = (m: MessageEvent<string>) => {
        const seq = Number(m.lastEventId);
        if (seq <= last) return;
        last = seq;
        pending.push({ seq, event: JSON.parse(m.data) as RunEvent });
        flush ??= setTimeout(apply, 100);
      };
      source.addEventListener("end", () => {
        source.close();
        end.current?.();
      });
      source.onerror = () => {
        setOffline(true);
        if (source.readyState === EventSource.CLOSED) retry = setTimeout(connect, 3000);
      };
    };
    connect();
    return () => {
      source.close();
      clearTimeout(retry);
      clearTimeout(flush);
    };
  }, [runId]);

  return { entries, offline };
}
