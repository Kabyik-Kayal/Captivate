// Shared Captivate client: WebSocket connect + auto-reconnect + message parsing.
// Reused by the operator console, projector and phone views.
//
// Server messages: {t:"show",show} {t:"state",...} {t:"clients",n} {t:"error",message}
//   {t:"follow",on,status,heard,confidence,reason?,audio,level,error?}  (operator sockets only,
//   and only when the server runs with --follow; the recognised text never reaches audience screens)
// Client (operator) commands: {t:"next"} {t:"prev"} {t:"goto",cue|cueId} {t:"blackout"}
//                             {t:"note",text|null} {t:"rehearsal",on} {t:"follow",on}
// Client (operator) binary messages: 16 kHz mono signed 16-bit little-endian PCM (use sendBinary),
//   which the server feeds to the speech follower.

/**
 * Build the WebSocket URL for this page. A `?token=` on the page URL is forwarded.
 * @param {Location} [loc]
 */
export function wsUrl(loc = globalThis.location) {
  const proto = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = new URLSearchParams(loc.search).get('token');
  return `${proto}//${loc.host}/ws` + (token ? `?token=${encodeURIComponent(token)}` : '');
}

/**
 * Connect and keep reconnecting with exponential backoff (500 ms -> 5 s, jittered).
 * On every (re)connect the server re-sends show + state, so callers need no resync logic.
 * Out-of-order state messages (seq not greater than the last seen) are dropped.
 *
 * @param {{
 *   url?: string,
 *   onShow?: (show: any) => void,
 *   onState?: (state: any) => void,
 *   onClients?: (n: number) => void,
 *   onFollow?: (info: any) => void,
 *   onError?: (message: string) => void,
 *   onStatus?: (connected: boolean) => void,
 * }} handlers
 * @returns {{ send: (msg: object) => boolean, sendBinary: (buf: ArrayBuffer | ArrayBufferView) => boolean, close: () => void }}
 */
export function connect(handlers = {}) {
  const url = handlers.url ?? wsUrl();
  let ws = null;
  let attempt = 0;
  let timer = null;
  let closed = false;
  let lastSeq = -1;

  const open = () => {
    if (closed) return;
    ws = new WebSocket(url);
    ws.addEventListener('open', () => {
      attempt = 0;
      lastSeq = -1; // a restarted server may restart seq
      handlers.onStatus?.(true);
    });
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      switch (msg.t) {
        case 'show':
          handlers.onShow?.(msg.show);
          break;
        case 'state':
          if (typeof msg.seq === 'number') {
            if (msg.seq < lastSeq) break;
            lastSeq = msg.seq;
          }
          handlers.onState?.(msg);
          break;
        case 'clients':
          handlers.onClients?.(msg.n);
          break;
        case 'follow':
          handlers.onFollow?.(msg);
          break;
        case 'error':
          handlers.onError?.(String(msg.message));
          break;
      }
    });
    const lost = () => {
      if (ws === null) return;
      ws = null;
      handlers.onStatus?.(false);
      if (closed) return;
      const delay = Math.min(5000, 500 * 2 ** attempt) * (0.75 + Math.random() * 0.5);
      attempt++;
      timer = setTimeout(open, delay);
    };
    ws.addEventListener('close', lost);
    ws.addEventListener('error', () => ws && ws.close());
  };
  open();

  return {
    send(msg) {
      if (!ws || ws.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(msg));
      return true;
    },
    sendBinary(buf) {
      // Audio is dropped, not queued, while the socket is busy: stale audio is worse than a gap.
      if (!ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 1 << 20) return false;
      ws.send(buf);
      return true;
    },
    close() {
      closed = true;
      clearTimeout(timer);
      ws?.close();
    },
  };
}
