import { useEffect, useRef, useState } from 'react';
import type { BoardEvent, SseConnectedPayload } from '@shared/types';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting';

interface UseBoardStreamOptions {
  onEvent: (event: BoardEvent) => void;
  onConnected?: (payload: SseConnectedPayload | null) => void;
  enabled?: boolean;
}

export function useBoardStream({
  onEvent,
  onConnected,
  enabled = true,
}: UseBoardStreamOptions): ConnectionState {
  const [state, setState] = useState<ConnectionState>('connecting');
  const onEventRef = useRef(onEvent);
  const onConnectedRef = useRef(onConnected);

  onEventRef.current = onEvent;
  onConnectedRef.current = onConnected;

  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') {
      return undefined;
    }

    let closed = false;
    let source: EventSource | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelayMs = 1000;
    let hasConnectedOnce = false;

    const cleanupSource = () => {
      if (source) {
        source.close();
        source = null;
      }
    };

    const scheduleReconnect = () => {
      if (closed) return;
      cleanupSource();
      setState('reconnecting');
      const delay = retryDelayMs;
      retryDelayMs = Math.min(retryDelayMs * 1.6, 10_000);
      reconnectTimer = setTimeout(connect, delay);
    };

    const connect = () => {
      if (closed) return;
      setState(hasConnectedOnce ? 'reconnecting' : 'connecting');

      const es = new EventSource('/api/v1/events/stream');
      source = es;

      es.addEventListener('open', () => {
        if (closed) return;
        hasConnectedOnce = true;
        retryDelayMs = 1000;
        setState('live');
      });

      es.addEventListener('connected', (evt) => {
        if (closed) return;
        hasConnectedOnce = true;
        retryDelayMs = 1000;
        setState('live');
        let payload: SseConnectedPayload | null = null;
        try {
          payload = JSON.parse((evt as MessageEvent<string>).data) as SseConnectedPayload;
        } catch {
          payload = null;
        }
        onConnectedRef.current?.(payload);
      });

      es.addEventListener('board_event', (evt) => {
        if (closed) return;
        try {
          const parsed = JSON.parse((evt as MessageEvent<string>).data) as BoardEvent;
          onEventRef.current(parsed);
        } catch {
          // Ignore malformed event payloads safely.
        }
      });

      es.onerror = () => {
        if (closed) return;
        scheduleReconnect();
      };
    };

    connect();

    return () => {
      closed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
      }
      cleanupSource();
    };
  }, [enabled]);

  return state;
}
