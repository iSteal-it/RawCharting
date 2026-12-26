import { profileKey } from './profileStorage';
import type { ChartSnapshotCapture } from './noteRichEditor';

export const CHART_SNAPSHOT_CHANNEL = profileKey('rawcharting.chart.snapshot.v1');

const DISCOVER_WINDOW_MS = 120;
const DISCOVER_TIMEOUT_MS = 1200;
const CAPTURE_TIMEOUT_MS = 5000;

interface DiscoverMessage {
  type: 'snapshot-discover';
  requestId: string;
}

interface OfferMessage {
  type: 'snapshot-offer';
  requestId: string;
  tabId: string;
  lastActiveAt: number;
  visible: boolean;
}

interface CaptureMessage {
  type: 'snapshot-capture';
  requestId: string;
  targetTabId: string;
}

type ResultMessage =
  | {
      type: 'snapshot-result';
      requestId: string;
      ok: true;
      capture: ChartSnapshotCapture;
    }
  | {
      type: 'snapshot-result';
      requestId: string;
      ok: false;
      reason: 'loading' | 'error';
    };

type BridgeMessage = DiscoverMessage | OfferMessage | CaptureMessage | ResultMessage;

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `snap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export interface SnapshotChannelLike {
  postMessage: (message: unknown) => void;
  addEventListener: (type: 'message', listener: (ev: MessageEvent) => void) => void;
  removeEventListener: (type: 'message', listener: (ev: MessageEvent) => void) => void;
  close: () => void;
}

export interface SnapshotBridgeOptions {
  createChannel?: () => SnapshotChannelLike | null;
  discoverWindowMs?: number;
  discoverTimeoutMs?: number;
  captureTimeoutMs?: number;
  now?: () => number;
  isVisible?: () => boolean;
}

function defaultCreateChannel(): SnapshotChannelLike | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(CHART_SNAPSHOT_CHANNEL);
  } catch {
    return null;
  }
}

function pickBestOffer(offers: OfferMessage[]): OfferMessage | null {
  if (offers.length === 0) return null;
  const sorted = [...offers].sort((a, b) => {
    if (b.lastActiveAt !== a.lastActiveAt) return b.lastActiveAt - a.lastActiveAt;
    if (b.visible !== a.visible) return b.visible ? 1 : -1;
    return a.tabId.localeCompare(b.tabId);
  });
  return sorted[0];
}

export function registerChartSnapshotResponder(
  capture: () => ChartSnapshotCapture | null,
  opts: SnapshotBridgeOptions = {},
): { destroy: () => void } {
  const channel = (opts.createChannel ?? defaultCreateChannel)();
  if (!channel) return { destroy() {} };

  const now = opts.now ?? (() => Date.now());
  const isVisible =
    opts.isVisible ?? (() => typeof document === 'undefined' || document.visibilityState === 'visible');
  const tabId = makeId();
  let lastActiveAt = isVisible() ? now() : 0;

  const markActive = () => {
    lastActiveAt = now();
  };
  const onVisibilityChange = () => {
    if (isVisible()) markActive();
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('focus', markActive);
    window.addEventListener('pointerdown', markActive, { passive: true });
    window.addEventListener('keydown', markActive, { passive: true });
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  const onMessage = (ev: MessageEvent) => {
    const msg = ev.data as BridgeMessage | null;
    if (!msg || typeof msg !== 'object' || typeof msg.requestId !== 'string') return;

    if (msg.type === 'snapshot-discover') {
      const offer: OfferMessage = {
        type: 'snapshot-offer',
        requestId: msg.requestId,
        tabId,
        lastActiveAt,
        visible: isVisible(),
      };
      try {
        channel.postMessage(offer);
      } catch {
        // ignore postMessage failures
      }
      return;
    }

    if (msg.type === 'snapshot-capture' && msg.targetTabId === tabId) {
      let result: ResultMessage;
      try {
        const captured = capture();
        if (captured && captured.imageDataUrl) {
          result = {
            type: 'snapshot-result',
            requestId: msg.requestId,
            ok: true,
            capture: captured,
          };
        } else {
          result = {
            type: 'snapshot-result',
            requestId: msg.requestId,
            ok: false,
            reason: 'loading',
          };
        }
      } catch {
        result = {
          type: 'snapshot-result',
          requestId: msg.requestId,
          ok: false,
          reason: 'error',
        };
      }
      try {
        channel.postMessage(result);
      } catch {
        try {
          channel.postMessage({
            type: 'snapshot-result',
            requestId: msg.requestId,
            ok: false,
            reason: 'error',
          } satisfies ResultMessage);
        } catch {
          // ignore secondary failure
        }
      }
    }
  };

  channel.addEventListener('message', onMessage);

  return {
    destroy() {
      channel.removeEventListener('message', onMessage);
      channel.close();
      if (typeof window !== 'undefined') {
        window.removeEventListener('focus', markActive);
        window.removeEventListener('pointerdown', markActive);
        window.removeEventListener('keydown', markActive);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    },
  };
}

export async function requestChartSnapshot(
  opts: SnapshotBridgeOptions = {},
): Promise<ChartSnapshotCapture | null> {
  const channel = (opts.createChannel ?? defaultCreateChannel)();
  if (!channel) {
    throw new Error('Cross-tab chart snapshot is not supported in this browser');
  }

  const discoverWindowMs = opts.discoverWindowMs ?? DISCOVER_WINDOW_MS;
  const discoverTimeoutMs = opts.discoverTimeoutMs ?? DISCOVER_TIMEOUT_MS;
  const captureTimeoutMs = opts.captureTimeoutMs ?? CAPTURE_TIMEOUT_MS;
  const requestId = makeId();

  return new Promise<ChartSnapshotCapture | null>((resolve, reject) => {
    let phase: 'discover' | 'capture' | 'done' = 'discover';
    const offers: OfferMessage[] = [];
    let discoverWindowTimer: ReturnType<typeof setTimeout> | null = null;
    let discoverTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
    let captureTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      phase = 'done';
      if (discoverWindowTimer !== null) clearTimeout(discoverWindowTimer);
      if (discoverTimeoutTimer !== null) clearTimeout(discoverTimeoutTimer);
      if (captureTimer !== null) clearTimeout(captureTimer);
      channel.removeEventListener('message', onMessage);
      channel.close();
    };

    const fail = (err: Error) => {
      if (phase === 'done') return;
      cleanup();
      reject(err);
    };

    const finish = (capture: ChartSnapshotCapture | null) => {
      if (phase === 'done') return;
      cleanup();
      resolve(capture);
    };

    const startCapture = () => {
      if (phase !== 'discover') return;
      const winner = pickBestOffer(offers);
      if (!winner) {
        fail(new Error('No open chart tab found — open the chart workspace tab to take a snapshot'));
        return;
      }
      phase = 'capture';
      if (discoverWindowTimer !== null) clearTimeout(discoverWindowTimer);
      if (discoverTimeoutTimer !== null) clearTimeout(discoverTimeoutTimer);

      captureTimer = setTimeout(() => {
        fail(new Error('Chart tab did not respond in time — bring it to the foreground and retry'));
      }, captureTimeoutMs);

      try {
        channel.postMessage({
          type: 'snapshot-capture',
          requestId,
          targetTabId: winner.tabId,
        } satisfies CaptureMessage);
      } catch {
        fail(new Error('Could not reach the open chart tab for a snapshot'));
      }
    };

    const onMessage = (ev: MessageEvent) => {
      const msg = ev.data as BridgeMessage | null;
      if (!msg || typeof msg !== 'object' || msg.requestId !== requestId) return;

      if (
        phase === 'discover' &&
        msg.type === 'snapshot-offer' &&
        typeof msg.tabId === 'string' &&
        typeof msg.lastActiveAt === 'number' &&
        Number.isFinite(msg.lastActiveAt)
      ) {
        offers.push({
          type: 'snapshot-offer',
          requestId: msg.requestId,
          tabId: msg.tabId,
          lastActiveAt: msg.lastActiveAt,
          visible: Boolean(msg.visible),
        });
        if (discoverWindowTimer === null) {
          discoverWindowTimer = setTimeout(startCapture, discoverWindowMs);
        }
        return;
      }

      if (phase === 'capture' && msg.type === 'snapshot-result') {
        if (msg.ok && msg.capture && typeof msg.capture.imageDataUrl === 'string' && msg.capture.imageDataUrl) {
          finish(msg.capture);
        } else if (!msg.ok && msg.reason === 'loading') {
          finish(null);
        } else {
          fail(new Error('Could not capture chart snapshot from the chart tab'));
        }
      }
    };

    channel.addEventListener('message', onMessage);

    discoverTimeoutTimer = setTimeout(() => {
      if (offers.length > 0) {
        startCapture();
      } else {
        fail(new Error('No open chart tab found — open the chart workspace tab to take a snapshot'));
      }
    }, discoverTimeoutMs);

    try {
      channel.postMessage({
        type: 'snapshot-discover',
        requestId,
      } satisfies DiscoverMessage);
    } catch {
      fail(new Error('Could not request a snapshot from the chart tab'));
    }
  });
}
