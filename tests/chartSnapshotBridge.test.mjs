import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../frontend/node_modules/vite/dist/node/index.js';
import { fileURLToPath } from 'node:url';

const vite = await createServer({
  root: fileURLToPath(new URL('../frontend/', import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
test.after(() => vite.close());

const { registerChartSnapshotResponder, requestChartSnapshot } = await vite.ssrLoadModule(
  '/src/chartSnapshotBridge.ts',
);

function createBus() {
  const peers = new Set();
  return {
    createChannel(opts = {}) {
      const listeners = new Set();
      let closed = false;
      const peer = {
        listeners,
        deliver(data) {
          if (closed) return;
          for (const fn of [...listeners]) fn({ data });
        },
      };
      peers.add(peer);
      return {
        postMessage(data) {
          if (closed) return;
          opts.onPost?.(data);
          for (const other of [...peers]) {
            if (other !== peer) {
              queueMicrotask(() => other.deliver(data));
            }
          }
        },
        addEventListener(type, fn) {
          if (type === 'message') listeners.add(fn);
        },
        removeEventListener(type, fn) {
          if (type === 'message') listeners.delete(fn);
        },
        close() {
          closed = true;
          listeners.clear();
          peers.delete(peer);
        },
      };
    },
    size: () => peers.size,
  };
}

test('captures snapshot from a single open chart tab and closes requester channel', async () => {
  const bus = createBus();
  const sample = {
    imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    symbol: 'EURUSD',
    timeframe: '15m',
    capturedAt: 1700000000000,
  };
  const responder = registerChartSnapshotResponder(() => sample, {
    createChannel: () => bus.createChannel(),
    isVisible: () => true,
    now: () => 100,
  });
  try {
    assert.equal(bus.size(), 1);
    const result = await requestChartSnapshot({
      createChannel: () => bus.createChannel(),
      discoverWindowMs: 25,
      discoverTimeoutMs: 200,
      captureTimeoutMs: 200,
    });
    assert.deepEqual(result, sample);
    assert.equal(bus.size(), 1);
  } finally {
    responder.destroy();
  }
  assert.equal(bus.size(), 0);
});

test('selects the most recently active chart tab and only captures from the winner', async () => {
  const bus = createBus();
  let callsA = 0;
  let callsB = 0;
  let callsC = 0;
  const tabA = registerChartSnapshotResponder(
    () => {
      callsA += 1;
      return {
        imageDataUrl: 'data:image/png;base64,AAAA',
        symbol: 'EURUSD',
        timeframe: '5m',
        capturedAt: 1,
      };
    },
    {
      createChannel: () => bus.createChannel(),
      isVisible: () => true,
      now: () => 100,
    },
  );
  const tabB = registerChartSnapshotResponder(
    () => {
      callsB += 1;
      return {
        imageDataUrl: 'data:image/png;base64,BBBB',
        symbol: 'GBPUSD',
        timeframe: '1h',
        capturedAt: 2,
      };
    },
    {
      createChannel: () => bus.createChannel(),
      isVisible: () => false,
      now: () => 250,
    },
  );
  const tabC = registerChartSnapshotResponder(
    () => {
      callsC += 1;
      return {
        imageDataUrl: 'data:image/png;base64,CCCC',
        symbol: 'XAUUSD',
        timeframe: '4h',
        capturedAt: 3,
      };
    },
    {
      createChannel: () => bus.createChannel(),
      isVisible: () => true,
      now: () => 500,
    },
  );
  try {
    const result = await requestChartSnapshot({
      createChannel: () => bus.createChannel(),
      discoverWindowMs: 30,
      discoverTimeoutMs: 200,
      captureTimeoutMs: 200,
    });
    assert.equal(result?.symbol, 'XAUUSD');
    assert.equal(result?.timeframe, '4h');
    assert.equal(callsA, 0);
    assert.equal(callsB, 0);
    assert.equal(callsC, 1);
  } finally {
    tabA.destroy();
    tabB.destroy();
    tabC.destroy();
  }
});

test('prefers visible tab over hidden tab on timestamp tie and still serves sole hidden tab', async () => {
  const bus = createBus();
  const hiddenOnly = registerChartSnapshotResponder(
    () => ({
      imageDataUrl: 'data:image/png;base64,HIDDEN',
      symbol: 'USDJPY',
      timeframe: '15m',
      capturedAt: 10,
    }),
    {
      createChannel: () => bus.createChannel(),
      isVisible: () => false,
      now: () => 100,
    },
  );
  try {
    const sole = await requestChartSnapshot({
      createChannel: () => bus.createChannel(),
      discoverWindowMs: 25,
      discoverTimeoutMs: 200,
      captureTimeoutMs: 200,
    });
    assert.equal(sole?.symbol, 'USDJPY');

    const visibleTab = registerChartSnapshotResponder(
      () => ({
        imageDataUrl: 'data:image/png;base64,VISIBLE',
        symbol: 'NAS100',
        timeframe: '1m',
        capturedAt: 20,
      }),
      {
        createChannel: () => bus.createChannel(),
        isVisible: () => true,
        now: () => 0,
      },
    );
    try {
      const preferred = await requestChartSnapshot({
        createChannel: () => bus.createChannel(),
        discoverWindowMs: 25,
        discoverTimeoutMs: 200,
        captureTimeoutMs: 200,
      });
      assert.equal(preferred?.symbol, 'NAS100');
    } finally {
      visibleTab.destroy();
    }
  } finally {
    hiddenOnly.destroy();
  }
});

test('resolves to null when the chart tab reports it is still loading', async () => {
  const bus = createBus();
  const responder = registerChartSnapshotResponder(() => null, {
    createChannel: () => bus.createChannel(),
    isVisible: () => true,
    now: () => 100,
  });
  try {
    const result = await requestChartSnapshot({
      createChannel: () => bus.createChannel(),
      discoverWindowMs: 25,
      discoverTimeoutMs: 200,
      captureTimeoutMs: 200,
    });
    assert.equal(result, null);
  } finally {
    responder.destroy();
  }
});

test('rejects immediately when responder capture throws', async () => {
  const bus = createBus();
  const responder = registerChartSnapshotResponder(
    () => {
      throw new Error('canvas tainted');
    },
    {
      createChannel: () => bus.createChannel(),
      isVisible: () => true,
      now: () => 100,
    },
  );
  try {
    await assert.rejects(
      requestChartSnapshot({
        createChannel: () => bus.createChannel(),
        discoverWindowMs: 25,
        discoverTimeoutMs: 200,
        captureTimeoutMs: 200,
      }),
      /Could not capture chart snapshot/,
    );
  } finally {
    responder.destroy();
  }
});

test('rejects cleanly when no chart tab is open or BroadcastChannel is unavailable', async () => {
  const bus = createBus();
  await assert.rejects(
    requestChartSnapshot({
      createChannel: () => bus.createChannel(),
      discoverWindowMs: 20,
      discoverTimeoutMs: 60,
      captureTimeoutMs: 100,
    }),
    /No open chart tab found/,
  );
  assert.equal(bus.size(), 0);

  await assert.rejects(
    requestChartSnapshot({ createChannel: () => null }),
    /not supported/,
  );
});

test('handles responder postMessage failure by falling back to error result', async () => {
  const bus = createBus();
  const responder = registerChartSnapshotResponder(
    () => ({
      imageDataUrl: 'data:image/png;base64,LARGE',
      symbol: 'EURUSD',
      timeframe: '5m',
      capturedAt: 1,
    }),
    {
      createChannel: () =>
        bus.createChannel({
          onPost(msg) {
            if (msg.type === 'snapshot-result' && msg.ok) {
              throw new Error('payload too large');
            }
          },
        }),
      isVisible: () => true,
      now: () => 100,
    },
  );
  try {
    await assert.rejects(
      requestChartSnapshot({
        createChannel: () => bus.createChannel(),
        discoverWindowMs: 25,
        discoverTimeoutMs: 200,
        captureTimeoutMs: 200,
      }),
      /Could not capture chart snapshot/,
    );
  } finally {
    responder.destroy();
  }
});

test('ignores malformed snapshot offers with non-finite lastActiveAt', async () => {
  const bus = createBus();
  const valid = registerChartSnapshotResponder(
    () => ({
      imageDataUrl: 'data:image/png;base64,VALID',
      symbol: 'EURUSD',
      timeframe: '15m',
      capturedAt: 42,
    }),
    {
      createChannel: () => bus.createChannel(),
      isVisible: () => true,
      now: () => 50,
    },
  );
  const badChannel = bus.createChannel();
  const onBad = (ev) => {
    if (ev.data?.type === 'snapshot-discover') {
      badChannel.postMessage({
        type: 'snapshot-offer',
        requestId: ev.data.requestId,
        tabId: 'bad-tab',
        lastActiveAt: Number.NaN,
        visible: true,
      });
    }
  };
  badChannel.addEventListener('message', onBad);
  try {
    const result = await requestChartSnapshot({
      createChannel: () => bus.createChannel(),
      discoverWindowMs: 30,
      discoverTimeoutMs: 200,
      captureTimeoutMs: 200,
    });
    assert.equal(result?.symbol, 'EURUSD');
    assert.equal(result?.capturedAt, 42);
  } finally {
    badChannel.removeEventListener('message', onBad);
    badChannel.close();
    valid.destroy();
  }
});
