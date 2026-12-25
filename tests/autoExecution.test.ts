import assert from 'node:assert/strict';
import WebSocket, { WebSocketServer } from 'ws';
import type { InternalBrokerSession } from '../server/brokerAuth.ts';
import {
  computeQuadcodeExpirationSec,
  executeBrokerOrder,
  parseExpiryMinutes,
  parseExpirySeconds,
} from '../server/brokerExecutor.ts';
import {
  DEFAULT_SCANNED_ASSETS,
  GUANY_BLITZ_10S_PROFILE,
  GUANY_BLITZ_INDICATORS,
  buildSupportResistanceZones,
  computeBlitzMoney,
  computeBollingerBands,
  computeDonchianChannel,
  computeRsi,
  computeWilliamsFractals,
  computeZigZag,
  evaluateGuanyBlitz10s,
  evaluateInternalStrategy,
  evaluateStrategyForSelection,
  getCompatibleInternalStrategies,
  getSrExecutionAuditForTest,
  getStrategyExecutionDiagnosticsForTest,
  getStrategyPublicState,
  isGuanyBlitzAuthorized,
  pauseStrategy,
  runStrategyScanCycleForTest,
  startStrategy,
  stopStrategy,
  type Candle,
  type SupportedTimeframe,
} from '../server/strategyEngine.ts';
import {
  computeRemainingSeconds,
  formatCountdown,
  syncExecutedTradesToHistory,
} from '../shared/tradeHistory.ts';

function createMockSession(token = 'test-token-sr-demo'): InternalBrokerSession {
  return {
    token,
    broker: 'iq',
    platformUrl: 'https://iqbroker.com/traderoom',
    accountSelected: 'Conta Demo (12345678)',
    accountType: 'DEMO',
    currency: 'BRL',
    balances: { DEMO: 10000, REAL: 0, TOURNAMENT: 0 },
    balanceIds: { DEMO: '12345678' },
    ws: null,
    heartbeatTimer: null,
    brokerTimeMs: Date.now(),
    brokerTimeOffsetMs: 0,
    sessionActive: true,
    platformOpen: true,
    connectedAt: new Date().toISOString(),
    lastVerifiedAt: new Date().toISOString(),
  };
}

/**
 * Builds a clean oscillating series between supportLevel (1.0900) and resistanceLevel (1.1000)
 * with multiple clear swing highs and swing lows so ZigZag (12,5,3), Fractals (5),
 * and Donchian (20) reliably identify 2+ vertex Support and Resistance zones.
 */
function buildRangeCandles(
  support = 1.0900,
  resistance = 1.1000,
  startFrom = 1710000000,
  stepSec = 60
): Candle[] {
  const candles: Candle[] = [];
  const anchors = [
    1.0950, 1.0975, 1.1000, 1.0970, 1.0935, 1.0900, 1.0930, 1.0965,
    1.1000, 1.0972, 1.0938, 1.0900, 1.0928, 1.0962, 1.1000, 1.0968,
    1.0932, 1.0900, 1.0935, 1.0968, 1.0999, 1.0965, 1.0930, 1.0901,
    1.0932, 1.0960, 1.0999, 1.0970, 1.0935, 1.0901, 1.0930, 1.0958,
    1.0980, 1.0960, 1.0940, 1.0950,
  ];
  const scale = (resistance - support) / 0.01;
  const mapPrice = (p: number) => support + (p - 1.0900) * scale;

  for (let i = 0; i < anchors.length; i++) {
    const close = mapPrice(anchors[i]);
    const open = i === 0 ? mapPrice(1.0945) : candles[i - 1].close;
    const prev = i > 0 ? anchors[i - 1] : 1.0945;
    const next = i + 1 < anchors.length ? anchors[i + 1] : anchors[i];
    const isPeak = anchors[i] >= prev && anchors[i] >= next;
    const isTrough = anchors[i] <= prev && anchors[i] <= next;
    const high = Math.max(open, close) + (isPeak ? 0.0008 : 0.0002) * scale;
    const low = Math.min(open, close) - (isTrough ? 0.0008 : 0.0002) * scale;
    candles.push({
      from: startFrom + i * stepSec,
      to: startFrom + (i + 1) * stepSec,
      open,
      high,
      low,
      close,
      volume: 150,
    });
  }
  return candles;
}

function testScannedAssetsList(): void {
  assert.ok(DEFAULT_SCANNED_ASSETS.length >= 10, 'Must have at least 10 assets configured');
  assert.ok(DEFAULT_SCANNED_ASSETS.some((a) => !a.isOtc), 'Must include Mercado Aberto');
  assert.ok(DEFAULT_SCANNED_ASSETS.some((a) => a.isOtc), 'Must include OTC');
}

function testMultiAssetContinuousScanningEngine(): void {
  const session = createMockSession('session-multi-scan-sr');

  const started = startStrategy(session, {
    asset: 'EUR/USD',
    timeframe: 'M1',
    expiry: '1 min',
    entryAmount: 50,
  });

  assert.equal(started.status, 'ANALISANDO');
  assert.ok(started.currentlyAnalyzingAsset);
  assert.ok(started.availableAssets.includes(started.currentlyAnalyzingAsset));
  assert.equal(started.candlePeriodSec, 60);
  assert.equal(started.candleEndMs - started.candleStartMs, 60_000);
  // Ensure no strategy/indicator names leak into public state
  const publicKeys = Object.keys(started).join(' ').toLowerCase();
  assert.equal(/zigzag|donchian|fractal|ema|strategy/.test(publicKeys), false);

  const paused = pauseStrategy(session);
  assert.equal(paused.status, 'PAUSADA');

  const resumed = pauseStrategy(session);
  assert.equal(resumed.status, 'ANALISANDO');

  stopStrategy(session.token);
  const stopped = getStrategyPublicState(session);
  assert.equal(stopped.status, 'INATIVA');

  const startedM5 = startStrategy(session, {
    asset: 'EUR/USD',
    timeframe: 'M5',
    expiry: '5 min',
    entryAmount: 50,
  });
  assert.equal(startedM5.candlePeriodSec, 300);
  assert.equal(startedM5.candleEndMs - startedM5.candleStartMs, 300_000);
  assert.equal(startedM5.candleStartMs % 300_000, 0);
  stopStrategy(session.token);
}

function testIndicatorsAndZones(): void {
  const rangeCandles = buildRangeCandles(1.0900, 1.1000);

  // 1. ZigZag (12, 5, 3)
  const pivots = computeZigZag(rangeCandles, 12, 5, 3);
  assert.ok(pivots.length >= 2, `Expected >= 2 ZigZag pivots, got ${pivots.length}`);
  for (let i = 1; i < pivots.length; i++) {
    assert.notEqual(pivots[i].kind, pivots[i - 1].kind, 'ZigZag pivots must alternate HIGH/LOW');
  }

  // 2. Donchian Channel (20)
  const dc = computeDonchianChannel(rangeCandles, 20);
  assert.ok(dc !== null);
  assert.ok(dc.upper > dc.lower);
  assert.ok(Math.abs(dc.middle - (dc.upper + dc.lower) / 2) < 1e-9);
  assert.ok(Math.abs(dc.width - (dc.upper - dc.lower)) < 1e-9);

  // 3. Williams Fractals (5)
  const fractals = computeWilliamsFractals(rangeCandles, 5);
  assert.ok(fractals.some((f) => f.kind === 'HIGH'), 'Must find bearish (high) fractals');
  assert.ok(fractals.some((f) => f.kind === 'LOW'), 'Must find bullish (low) fractals');

  // 4. Support & Resistance zones require >= 2 distinct nearby vertices
  const sr = buildSupportResistanceZones(rangeCandles);
  assert.ok(sr.zones.length >= 2, `Expected >= 2 SR zones, got ${sr.zones.length}`);
  for (const z of sr.zones) {
    assert.ok(z.touches >= 2, 'Every SR zone must have >= 2 distinct vertices');
  }
  assert.ok(
    sr.zones.some((z) => z.kind === 'SUPPORT' || z.kind === 'BOTH'),
    'Must identify a support zone'
  );
  assert.ok(
    sr.zones.some((z) => z.kind === 'RESISTANCE' || z.kind === 'BOTH'),
    'Must identify a resistance zone'
  );
}

function testTightSidewaysFilter(): void {
  const tight: Candle[] = [];
  for (let i = 0; i < 40; i++) {
    const p = 1.1000 + (i % 2 === 0 ? 0.0001 : -0.0001);
    tight.push({
      from: 1710000000 + i * 60,
      to: 1710000000 + (i + 1) * 60,
      open: p,
      high: p + 0.00005,
      low: p - 0.00005,
      close: p + 0.00002,
      volume: 100,
    });
  }
  const res = evaluateInternalStrategy(tight, false);
  assert.equal(res.valid, false, 'Tight sideways market must be rejected');
  assert.match(res.reason, /Lateralização muito apertada/);
}

function testReversalRejectionsAndOtcConfirmation(): void {
  const base = buildRangeCandles(1.0900, 1.1000);
  const { zones } = buildSupportResistanceZones(base, base.length);
  const supportZone = zones.find((z) => z.kind === 'SUPPORT' || z.kind === 'BOTH');
  const resistZone = zones.find((z) => z.kind === 'RESISTANCE' || z.kind === 'BOTH');
  assert.ok(supportZone && resistZone);

  const last = base[base.length - 1];

  // A. Moderate rejection at support: accepted on Open Market, rejected on OTC (needs stronger wick)
  const modSupportCandle: Candle = {
    from: last.to,
    to: last.to + 60,
    open: supportZone.center + 0.0010,
    close: supportZone.center + 0.0002, // body = 0.0008
    high: supportZone.center + 0.0013,
    low: supportZone.center - 0.0009, // lower wick = 0.0011, range = 0.0022 (50% wick, 1.375x body)
    volume: 200,
  };
  const openModCall = evaluateInternalStrategy([...base, modSupportCandle], false);
  assert.equal(openModCall.valid, true, `Expected Open Market CALL reversal, got: ${openModCall.reason}`);
  assert.equal(openModCall.direction, 'CALL');
  assert.equal(openModCall.entryMode, 'REVERSAL');

  const otcModCall = evaluateInternalStrategy([...base, modSupportCandle], true);
  assert.equal(otcModCall.valid, false, 'Moderate wick must be rejected in OTC');

  // B. Strong rejection at support: accepted on BOTH Open Market and OTC
  const strongSupportCandle: Candle = {
    from: last.to,
    to: last.to + 60,
    open: supportZone.center + 0.0008,
    close: supportZone.center + 0.0014,
    high: supportZone.center + 0.0016,
    low: supportZone.center - 0.0018, // lower wick = 0.0026, range = 0.0034 (76.5% wick)
    volume: 250,
  };
  const otcStrongCall = evaluateInternalStrategy([...base, strongSupportCandle], true);
  assert.equal(otcStrongCall.valid, true, `Expected OTC strong CALL reversal, got: ${otcStrongCall.reason}`);
  assert.equal(otcStrongCall.direction, 'CALL');
  assert.equal(otcStrongCall.entryMode, 'REVERSAL');

  // C. Strong rejection at resistance -> PUT reversal
  const strongResistCandle: Candle = {
    from: last.to,
    to: last.to + 60,
    open: resistZone.center - 0.0008,
    close: resistZone.center - 0.0014,
    high: resistZone.center + 0.0018, // upper wick = 0.0026, range = 0.0034 (76.5% wick)
    low: resistZone.center - 0.0016,
    volume: 250,
  };
  const openStrongPut = evaluateInternalStrategy([...base, strongResistCandle], false);
  const otcStrongPut = evaluateInternalStrategy([...base, strongResistCandle], true);
  assert.equal(openStrongPut.valid, true, `Expected Open Market PUT reversal, got: ${openStrongPut.reason}`);
  assert.equal(openStrongPut.direction, 'PUT');
  assert.equal(openStrongPut.entryMode, 'REVERSAL');
  assert.equal(otcStrongPut.valid, true, `Expected OTC PUT reversal, got: ${otcStrongPut.reason}`);
  assert.equal(otcStrongPut.direction, 'PUT');
  assert.equal(otcStrongPut.entryMode, 'REVERSAL');
}

function testBreakoutAndPullbackConfirmation(): void {
  const base = buildRangeCandles(1.0900, 1.1000);
  const { zones } = buildSupportResistanceZones(base, base.length);
  const resistZone = zones.find((z) => z.kind === 'RESISTANCE' || z.kind === 'BOTH');
  const supportZone = zones.find((z) => z.kind === 'SUPPORT' || z.kind === 'BOTH');
  assert.ok(resistZone && supportZone);

  const last = base[base.length - 1];

  // 1. Strong bullish breakout candle -> MUST WAIT FOR PULLBACK (valid=false, WAITING_PULLBACK)
  const bullBreakout: Candle = {
    from: last.to,
    to: last.to + 60,
    open: resistZone.center - 0.0015,
    close: resistZone.upper + 0.0038,
    high: resistZone.upper + 0.0040,
    low: resistZone.center - 0.0017,
    volume: 420,
  };
  const waitSig = evaluateInternalStrategy([...base, bullBreakout], false);
  assert.equal(waitSig.valid, false, 'Must wait for pullback on fresh breakout candle');
  assert.equal(waitSig.entryMode, 'WAITING_PULLBACK');

  // 2. Next candle pulls back to broken resistance (now support) and rejects upward -> CALL (PULLBACK)
  const bullPullback: Candle = {
    from: bullBreakout.to,
    to: bullBreakout.to + 60,
    open: resistZone.upper + 0.0012,
    close: resistZone.upper + 0.0022,
    high: resistZone.upper + 0.0025,
    low: resistZone.center - 0.0001, // retests broken zone
    volume: 280,
  };
  const pbCallSig = evaluateInternalStrategy([...base, bullBreakout, bullPullback], false);
  assert.equal(pbCallSig.valid, true, `Expected CALL pullback confirmation, got: ${pbCallSig.reason}`);
  assert.equal(pbCallSig.direction, 'CALL');
  assert.equal(pbCallSig.entryMode, 'PULLBACK');

  // 3. Strong bearish breakout below support -> WAIT, then pullback retest -> PUT (PULLBACK)
  const bearBreakout: Candle = {
    from: last.to,
    to: last.to + 60,
    open: supportZone.center + 0.0015,
    close: supportZone.lower - 0.0038,
    high: supportZone.center + 0.0017,
    low: supportZone.lower - 0.0040,
    volume: 420,
  };
  const waitBear = evaluateInternalStrategy([...base, bearBreakout], false);
  assert.equal(waitBear.valid, false);
  assert.equal(waitBear.entryMode, 'WAITING_PULLBACK');

  const bearPullback: Candle = {
    from: bearBreakout.to,
    to: bearBreakout.to + 60,
    open: supportZone.lower - 0.0012,
    close: supportZone.lower - 0.0022,
    high: supportZone.center + 0.0001,
    low: supportZone.lower - 0.0025,
    volume: 280,
  };
  const pbPutSig = evaluateInternalStrategy([...base, bearBreakout, bearPullback], false);
  assert.equal(pbPutSig.valid, true, `Expected PUT pullback confirmation, got: ${pbPutSig.reason}`);
  assert.equal(pbPutSig.direction, 'PUT');
  assert.equal(pbPutSig.entryMode, 'PULLBACK');
}

async function testBrokerOrderDispatchWithMockDemoWs(): Promise<void> {
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  const address = wss.address();
  assert.ok(address && typeof address === 'object');
  const wsUrl = `ws://127.0.0.1:${address.port}`;

  let receivedProfitPercent: number | null = null;
  let receivedDirection: string | null = null;

  wss.on('connection', (socket) => {
    socket.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as {
        request_id?: string;
        msg?: { name?: string; body?: Record<string, unknown> };
      };
      if (parsed.msg?.name === 'get-initialization-data') {
        socket.send(
          JSON.stringify({
            name: 'initialization-data',
            request_id: parsed.request_id,
            msg: {
              turbo: {
                actives: {
                  '1': { id: 1, enabled: true, option: { deadtime: 30, profit: { commission: 15 } } },
                },
              },
            },
          })
        );
      } else if (parsed.msg?.name === 'binary-options.open-option') {
        const body = parsed.msg.body ?? {};
        receivedProfitPercent = Number(body.profit_percent);
        receivedDirection = String(body.direction);
        socket.send(
          JSON.stringify({
            name: 'option',
            request_id: parsed.request_id,
            status: 2000,
            msg: {
              id: 987654,
              value: 1.0914,
              created: Math.floor(Date.now() / 1000),
              expired: Math.floor(Date.now() / 1000) + 60,
            },
          })
        );
      }
    });
  });

  const clientWs = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    clientWs.once('open', () => resolve());
    clientWs.once('error', reject);
  });

  try {
    const session = createMockSession('session-mock-ws-demo-sr');
    session.ws = clientWs;
    session.balanceIds = { DEMO: 123456 };

    const result = await executeBrokerOrder(
      session,
      {
        asset: 'EUR/USD',
        resolvedSymbol: 'EURUSD',
        activeId: 1,
        direction: 'CALL',
        entryAmount: 50,
        expiry: '1 min',
        latestPrice: 1.0914,
      },
      Date.now()
    );

    assert.equal(result.accepted, true, result.accepted ? '' : result.error);
    if (result.accepted) {
      assert.equal(result.orderId, '987654');
      assert.equal(receivedProfitPercent, 85);
      assert.equal(receivedDirection, 'call');
      result.cancelTracking();
    }
  } finally {
    clientWs.close();
    wss.close();
  }
}

function testTradeHistoryAndCountdown(): void {
  const nowMs = 1710000000000;
  const expiresAtSec = 1710000060;

  assert.equal(computeRemainingSeconds(expiresAtSec, nowMs), 60);
  assert.equal(formatCountdown(65), '01:05');
  assert.equal(formatCountdown(5), '00:05');
  assert.equal(formatCountdown(0), '00:00');

  const history = syncExecutedTradesToHistory([
    {
      id: 'trade-sr-1',
      orderId: 'ord-777',
      time: '14:30:00',
      timeframe: 'M1',
      asset: 'EUR/USD (OTC)',
      resolvedSymbol: 'EURUSD-OTC',
      direction: 'PUT',
      amount: 50,
      expiry: '1 min',
      status: 'OPEN',
      pnl: 0,
      expiresAtSec,
      expiresAtTime: '14:31:00',
    },
  ]);

  assert.equal(history.length, 1);
  assert.equal(history[0].status, 'OPEN');
  assert.equal(history[0].asset, 'EURUSD-OTC');
  assert.equal(history[0].entry, 50);
}

function testExpiryCalculations(): void {
  const mins1 = parseExpiryMinutes('1 min');
  assert.equal(mins1, 1);
  assert.equal(parseExpiryMinutes('5 min'), 5);
  assert.equal(parseExpiryMinutes('15 min'), 15);

  const baseMs = 1710000000000;
  const expSec = computeQuadcodeExpirationSec(baseMs, mins1);
  assert.ok(expSec > Math.floor(baseMs / 1000));
  assert.ok(expSec <= Math.floor(baseMs / 1000) + 120);
}

function testGuanyBlitzTimeframeAndExpiryGate(): void {
  // Immutable fixed requirements check
  assert.equal(GUANY_BLITZ_10S_PROFILE.requiredMarketType, 'BLITZ');
  assert.equal(GUANY_BLITZ_10S_PROFILE.optionTypeId, 12);
  assert.equal(GUANY_BLITZ_10S_PROFILE.fixedTimeframe, 'S5');
  assert.equal(GUANY_BLITZ_10S_PROFILE.fixedTimeframeSec, 5);
  assert.equal(GUANY_BLITZ_10S_PROFILE.fixedExpirySec, 10);

  // Expiry parsing in exact seconds (never confuse 10 seg with 10 min!)
  assert.equal(parseExpirySeconds('10 seg'), 10);
  assert.equal(parseExpirySeconds('10s'), 10);
  assert.equal(parseExpirySeconds('10 segundos'), 10);
  assert.equal(parseExpirySeconds('10 seconds'), 10);
  assert.equal(parseExpirySeconds('15 seg'), 15);
  assert.equal(parseExpirySeconds('1 min'), 60);
  assert.equal(parseExpirySeconds('2 min'), 120);
  assert.equal(parseExpirySeconds('5 min'), 300);

  // 1. Authorized ONLY for exact S5 + 10 seconds
  for (const exp of ['10 seg', '10s', '10 segundos', '10 seconds']) {
    assert.equal(isGuanyBlitzAuthorized('S5', exp), true, `Expected S5 + ${exp} to be authorized`);
    assert.deepEqual(getCompatibleInternalStrategies('S5', exp), ['GUANY_BLITZ_10S']);
    const selected = evaluateStrategyForSelection([], false, 'S5', exp);
    assert.equal(selected.selectedStrategy, 'GUANY_BLITZ_10S');
  }

  // 2. Strictly NOT authorized for every other combination
  const forbiddenCombos: Array<{
    tf: SupportedTimeframe;
    exp: string;
    expectedSelected: 'SUPPORT_RESISTANCE' | null;
  }> = [
    { tf: 'M1', exp: '1 min', expectedSelected: 'SUPPORT_RESISTANCE' },
    { tf: 'M1', exp: '2 min', expectedSelected: 'SUPPORT_RESISTANCE' },
    { tf: 'M1', exp: '5 min', expectedSelected: 'SUPPORT_RESISTANCE' },
    { tf: 'M5', exp: '5 min', expectedSelected: 'SUPPORT_RESISTANCE' },
    { tf: 'M5', exp: '1 min', expectedSelected: 'SUPPORT_RESISTANCE' },
    { tf: 'M15', exp: '5 min', expectedSelected: 'SUPPORT_RESISTANCE' },
    { tf: 'M1', exp: '10 seg', expectedSelected: null },
    { tf: 'M5', exp: '10 seg', expectedSelected: null },
    { tf: 'M15', exp: '10 seg', expectedSelected: null },
    { tf: 'S5', exp: '1 min', expectedSelected: null },
    { tf: 'S5', exp: '2 min', expectedSelected: null },
    { tf: 'S5', exp: '5 min', expectedSelected: null },
    { tf: 'S5', exp: '15 seg', expectedSelected: null },
    { tf: 'S5', exp: '5 seg', expectedSelected: null },
  ];

  const sampleCandles = buildRangeCandles(1.0900, 1.1000);
  for (const combo of forbiddenCombos) {
    assert.equal(
      isGuanyBlitzAuthorized(combo.tf, combo.exp),
      false,
      `GUANY BLITZ MUST NOT be authorized for ${combo.tf} + ${combo.exp}`
    );
    const directGuard = evaluateGuanyBlitz10s(sampleCandles, false, combo.tf, combo.exp);
    assert.equal(directGuard.valid, false, `Direct call must refuse ${combo.tf} + ${combo.exp}`);
    assert.match(directGuard.reason, /S5 \+ 10 segundos/);

    const dispatched = evaluateStrategyForSelection(sampleCandles, false, combo.tf, combo.exp);
    assert.equal(
      dispatched.compatibleStrategies.includes('GUANY_BLITZ_10S'),
      false,
      `Dispatcher must exclude GUANY BLITZ for ${combo.tf} + ${combo.exp}`
    );
    assert.equal(
      dispatched.selectedStrategy,
      combo.expectedSelected,
      `Unexpected selected strategy for ${combo.tf} + ${combo.exp}`
    );
  }

  // 3. Verify runtime candle period syncs to 5 seconds when S5 + 10 seg is started
  const session = createMockSession('session-s5-check');
  const s5State = startStrategy(session, {
    asset: 'EUR/USD',
    timeframe: 'S5',
    expiry: '10 seg',
    entryAmount: 20,
  });
  assert.equal(s5State.timeframe, 'S5');
  assert.equal(s5State.expiry, '10 seg');
  assert.equal(s5State.candlePeriodSec, 5);
  assert.equal(s5State.candleEndMs - s5State.candleStartMs, 5000);
  assert.equal(s5State.candleStartMs % 5000, 0);
  stopStrategy(session.token);
}

function buildLateralS5Candles(startFrom = 1710000000): Candle[] {
  // Alternating sideways S5 candles around 1.08500 with realistic S5 volatility
  const closes = [
    1.08500, 1.08512, 1.08498, 1.08510, 1.08496, 1.08508, 1.08499, 1.08511,
    1.08497, 1.08506, 1.08500, 1.08508,
  ];
  const candles: Candle[] = [];
  for (let i = 0; i < closes.length; i++) {
    const open = i === 0 ? 1.08495 : closes[i - 1];
    const close = closes[i];
    candles.push({
      from: startFrom + i * 5,
      to: startFrom + (i + 1) * 5,
      open,
      high: Math.max(open, close) + 0.00004,
      low: Math.min(open, close) - 0.00004,
      close,
      volume: 40,
    });
  }
  return candles;
}

async function testGuanyBlitzOperationalRulesAndExecution(): Promise<{
  signalsIdentified: number;
  ordersSent: number;
  ordersAccepted: number;
  operationsCompleted: number;
  results: Array<{ direction: string; orderId: string; expirySec: number; result: string; pnl: number }>;
}> {
  let signalsIdentified = 0;
  let ordersSent = 0;
  let ordersAccepted = 0;
  let operationsCompleted = 0;
  const results: Array<{ direction: string; orderId: string; expirySec: number; result: string; pnl: number }> = [];

  // 1. Frozen indicator parameter verification
  assert.equal(GUANY_BLITZ_INDICATORS.blitzMoney.period, 5);
  assert.equal(GUANY_BLITZ_INDICATORS.blitzMoney.upperOuter, 10);
  assert.equal(GUANY_BLITZ_INDICATORS.blitzMoney.lowerOuter, -10);
  assert.equal(GUANY_BLITZ_INDICATORS.blitzMoney.upperInner1, 9);
  assert.equal(GUANY_BLITZ_INDICATORS.blitzMoney.lowerInner1, -9);
  assert.equal(GUANY_BLITZ_INDICATORS.blitzMoney.upperInner2, 9);
  assert.equal(GUANY_BLITZ_INDICATORS.blitzMoney.lowerInner2, -9);
  assert.equal(GUANY_BLITZ_INDICATORS.bollinger.period, 6);
  assert.equal(GUANY_BLITZ_INDICATORS.bollinger.stdDev, 2);
  assert.equal(GUANY_BLITZ_INDICATORS.rsi.period, 2);
  assert.equal(GUANY_BLITZ_INDICATORS.rsi.required, false);

  const lateral = buildLateralS5Candles();
  const last = lateral[lateral.length - 1];

  // Verify pure indicator readings
  const baseBlitz = computeBlitzMoney(lateral);
  const baseBb = computeBollingerBands(lateral, 6, 2);
  const baseRsi = computeRsi(lateral, 2);
  assert.ok(baseBlitz && baseBlitz.period === 5 && baseBlitz.value >= -10 && baseBlitz.value <= 10);
  assert.ok(baseBb && baseBb.period === 6 && baseBb.stdDev === 2 && baseBb.upper > baseBb.middle && baseBb.middle > baseBb.lower);
  assert.ok(baseRsi && baseRsi.period === 2 && baseRsi.value >= 0 && baseRsi.value <= 100);

  // 2. Sideways market rejections
  // 2a. Excessively small candles (dead volatility)
  const tinyCandles: Candle[] = Array.from({ length: 12 }, (_, idx) => {
    const base = 1.08500 + (idx % 2 === 0 ? 0.000002 : -0.000002);
    return {
      from: 1710000000 + idx * 5,
      to: 1710000005 + idx * 5,
      open: base,
      high: base + 0.000004,
      low: base - 0.000004,
      close: base + (idx % 2 === 0 ? 0.000002 : -0.000002),
      volume: 5,
    };
  });
  const tinyEval = evaluateGuanyBlitz10s(tinyCandles, false, 'S5', '10 seg');
  assert.equal(tinyEval.valid, false);
  assert.equal(tinyEval.state, 'MARKET_BLOCKED');

  // 2b. Strong continuous directional trend (no alternation)
  const trendCandles: Candle[] = Array.from({ length: 12 }, (_, idx) => {
    const open = 1.08500 + idx * 0.00020;
    const close = open + 0.00018;
    return {
      from: 1710000000 + idx * 5,
      to: 1710000005 + idx * 5,
      open,
      high: close + 0.00002,
      low: open - 0.00001,
      close,
      volume: 80,
    };
  });
  const trendEval = evaluateGuanyBlitz10s(trendCandles, false, 'S5', '10 seg');
  assert.equal(trendEval.valid, false);
  assert.equal(trendEval.state, 'MARKET_BLOCKED');

  // 3. Partial touch #1: ONLY Bollinger lower touched (Blitz NOT in <= -9 zone) -> WAITING_BLITZ
  const bbOnlyCallCandle: Candle = {
    from: last.to,
    to: last.to + 5,
    open: 1.08506,
    high: 1.08509,
    low: 1.08480, // touches lower BB clearly
    close: 1.08487, // slightly bounced off low so Blitz > -9 while still in lower BB zone
    volume: 65,
  };
  const bbOnlyEval = evaluateGuanyBlitz10s([...lateral, bbOnlyCallCandle], false, 'S5', '10 seg');
  assert.equal(bbOnlyEval.touchedBollingerLower, true, 'Lower BB must be touched');
  assert.equal(bbOnlyEval.blitzLowerZone, false, `Expected Blitz > -9, got ${bbOnlyEval.indicators.blitzMoney?.value}`);
  assert.equal(bbOnlyEval.valid, false);
  assert.equal(bbOnlyEval.state, 'WAITING_BLITZ');
  assert.ok(bbOnlyEval.pendingMovement?.touchedBollinger);

  // 4. Two-step same-movement completion (intra-candle tick completes Blitz <= -9 while still in lower BB zone) -> CONFIRMED CALL
  const bbThenBlitzCallCandle: Candle = {
    from: bbOnlyCallCandle.from, // same S5 candle
    to: bbOnlyCallCandle.to,
    open: bbOnlyCallCandle.open,
    high: bbOnlyCallCandle.high,
    low: 1.08475,
    close: 1.08476,
    volume: 80,
  };
  const twoStepCall = evaluateGuanyBlitz10s(
    [...lateral, bbThenBlitzCallCandle],
    false,
    'S5',
    '10 seg',
    bbOnlyEval.pendingMovement
  );
  assert.equal(twoStepCall.valid, true, `Expected two-step CALL confirmation, got ${twoStepCall.state}: ${twoStepCall.reason}`);
  assert.equal(twoStepCall.direction, 'CALL');
  assert.equal(twoStepCall.state, 'CONFIRMED');
  assert.ok(twoStepCall.indicators.blitzMoney!.inLowerZone);

  // 5. Pullback cancellation: pending BB touch, then price retreats BEFORE completing Blitz -> CANCELLED_PULLBACK
  const retreatCandle: Candle = {
    from: bbOnlyCallCandle.from,
    to: bbOnlyCallCandle.to,
    open: bbOnlyCallCandle.open,
    high: 1.08510,
    low: 1.08480,
    close: 1.08505, // retreated back to middle band before Blitz confirmed
    volume: 70,
  };
  const cancelledEval = evaluateGuanyBlitz10s(
    [...lateral, retreatCandle],
    false,
    'S5',
    '10 seg',
    bbOnlyEval.pendingMovement
  );
  assert.equal(cancelledEval.valid, false);
  assert.equal(cancelledEval.state, 'CANCELLED_PULLBACK');
  assert.equal(cancelledEval.pendingMovement, null);

  // 6. Partial touch #2: ONLY Blitz lower touched (BB lower NOT touched yet) -> WAITING_BOLLINGER
  const blitzOnlyBase: Candle[] = [
    ...lateral.slice(0, 7),
    { from: lateral[6].to, to: lateral[6].to + 5, open: 1.08505, high: 1.08530, low: 1.08475, close: 1.08478, volume: 60 },
    { from: lateral[6].to + 5, to: lateral[6].to + 10, open: 1.08478, high: 1.08510, low: 1.08498, close: 1.08508, volume: 40 },
    { from: lateral[6].to + 10, to: lateral[6].to + 15, open: 1.08508, high: 1.08511, low: 1.08500, close: 1.08502, volume: 40 },
    { from: lateral[6].to + 15, to: lateral[6].to + 20, open: 1.08502, high: 1.08510, low: 1.08499, close: 1.08507, volume: 40 },
    { from: lateral[6].to + 20, to: lateral[6].to + 25, open: 1.08507, high: 1.08509, low: 1.08498, close: 1.08500, volume: 40 },
  ];
  const bLast = blitzOnlyBase[blitzOnlyBase.length - 1];
  const blitzOnlyCandle: Candle = {
    from: bLast.to,
    to: bLast.to + 5,
    open: 1.08500,
    high: 1.08502,
    low: 1.08494, // drops below 5-bar low (1.08498) -> Blitz = -10, while staying clearly above wide 6-bar BB lower
    close: 1.08494,
    volume: 55,
  };
  const blitzOnlyEval = evaluateGuanyBlitz10s([...blitzOnlyBase, blitzOnlyCandle], false, 'S5', '10 seg');
  assert.equal(blitzOnlyEval.blitzLowerZone, true, `Expected Blitz <= -9, got ${blitzOnlyEval.indicators.blitzMoney?.value}`);
  assert.equal(blitzOnlyEval.touchedBollingerLower, false, `Expected BB lower NOT touched (low=${blitzOnlyCandle.low}, bbLower=${blitzOnlyEval.indicators.bollinger?.lower})`);
  assert.equal(blitzOnlyEval.valid, false);
  assert.equal(blitzOnlyEval.state, 'WAITING_BOLLINGER');

  // 7. Stale signal ignored: pending signal from >= 2 candles earlier cannot confirm a new single touch
  const stalePending = {
    direction: 'CALL' as const,
    touchedBollinger: true,
    touchedBlitz: false,
    startedAtCandleFrom: blitzOnlyCandle.from - 15, // 3 candles old
    lastUpdatedCandleFrom: blitzOnlyCandle.from - 15,
    anchorPrice: 1.08480,
    bandLevel: 1.08482,
  };
  const staleEval = evaluateGuanyBlitz10s(
    [...blitzOnlyBase, blitzOnlyCandle],
    false,
    'S5',
    '10 seg',
    stalePending
  );
  assert.equal(staleEval.valid, false);
  assert.equal(staleEval.state, 'STALE_SIGNAL_IGNORED');

  // 8. Late entry blocked: price touched lower BB but closed far away (abandoned zone)
  const lateCandle: Candle = {
    from: last.to,
    to: last.to + 5,
    open: 1.08502,
    high: 1.08515,
    low: 1.08480, // touched lower BB
    close: 1.08512, // shot far away from lower BB
    volume: 90,
  };
  const lateEval = evaluateGuanyBlitz10s([...lateral, lateCandle], false, 'S5', '10 seg');
  assert.equal(lateEval.valid, false);
  assert.equal(lateEval.state, 'CANCELLED_LATE_ENTRY');

  // 9. Simultaneous CALL & PUT confluence signals (and verify zero UI leaks in `reason`)
  const fullCallCandle: Candle = {
    from: last.to,
    to: last.to + 5,
    open: 1.08506,
    high: 1.08507,
    low: 1.08475,
    close: 1.08476, // touches lower BB + Blitz in [-10, -9] + still in lower zone
    volume: 75,
  };
  const callSignal = evaluateGuanyBlitz10s([...lateral, fullCallCandle], false, 'S5', '10 seg');
  assert.equal(callSignal.valid, true, `Expected valid CALL confluence, got ${callSignal.state}: ${callSignal.reason}`);
  assert.equal(callSignal.direction, 'CALL');
  assert.equal(callSignal.state, 'CONFIRMED');
  assert.equal(/blitz|bollinger|rsi|zigzag|donchian|fractal/i.test(callSignal.reason), false);
  signalsIdentified++;

  const fullPutCandle: Candle = {
    from: last.to,
    to: last.to + 5,
    open: 1.08504,
    high: 1.08532,
    low: 1.08503,
    close: 1.08531, // touches upper BB + Blitz in [+9, +10] + still in upper zone
    volume: 75,
  };
  const putSignal = evaluateGuanyBlitz10s([...lateral, fullPutCandle], true, 'S5', '10 seg');
  assert.equal(putSignal.valid, true, `Expected valid PUT confluence, got ${putSignal.state}: ${putSignal.reason}`);
  assert.equal(putSignal.direction, 'PUT');
  assert.equal(putSignal.state, 'CONFIRMED');
  assert.equal(/blitz|bollinger|rsi|zigzag|donchian|fractal/i.test(putSignal.reason), false);
  signalsIdentified++;

  // 10. Execute BOTH confirmed CALL & PUT signals with 10-second expiry on mock Quadcode DEMO WebSocket
  //     and verify order sent -> accepted -> settled (WIN for CALL, LOSS for PUT)
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  const addr = wss.address();
  assert.ok(addr && typeof addr === 'object');
  const wsUrl = `ws://127.0.0.1:${addr.port}`;

  let nextOrderId = 500001;
  wss.on('connection', (socket) => {
    socket.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as {
        request_id?: string;
        msg?: { name?: string; body?: Record<string, unknown> };
      };
      if (parsed.msg?.name === 'get-initialization-data') {
        socket.send(
          JSON.stringify({
            name: 'initialization-data',
            request_id: parsed.request_id,
            msg: {
              blitz: {
                actives: {
                  '1': { id: 1, enabled: true, option: { deadtime: 0, profit: { commission: 15 } } },
                  '76': { id: 76, enabled: true, option: { deadtime: 0, profit: { commission: 15 } } },
                },
              },
              turbo: {
                actives: {
                  '4': { id: 4, enabled: true, option: { deadtime: 0, profit: { commission: 15 } } }, // Turbo-only (NOT BLITZ)
                },
              },
            },
          })
        );
      } else if (parsed.msg?.name === 'binary-options.open-option') {
        const body = parsed.msg.body ?? {};
        const orderId = nextOrderId++;
        const createdSec = Math.floor(Date.now() / 1000);
        const expiredSec = Number(body.expired);
        const stake = Number(body.price);
        const dir = String(body.direction);

        assert.equal(body.option_type_id, 12, 'GUANY BLITZ MUST send option_type_id=12 (BLITZ)');
        assert.equal(body.expiration_size, 10, 'GUANY BLITZ MUST send expiration_size=10');
        assert.equal(body.profit_percent, 85);
        assert.equal(stake, 25);
        assert.ok(expiredSec - createdSec >= 9 && expiredSec - createdSec <= 11, `Expected 10s expiry, got ${expiredSec - createdSec}s`);

        socket.send(
          JSON.stringify({
            name: 'option',
            request_id: parsed.request_id,
            status: 2000,
            msg: {
              id: orderId,
              value: dir === 'call' ? fullCallCandle.close : fullPutCandle.close,
              created: createdSec,
              expired: expiredSec,
            },
          })
        );

        // Emit broker settlement shortly after acceptance (CALL -> WIN, PUT -> LOSS)
        setTimeout(() => {
          socket.send(
            JSON.stringify({
              name: 'socket-option-closed',
              msg: {
                id: orderId,
                win: dir === 'call' ? 'win' : 'loose',
                price: stake,
                win_amount: dir === 'call' ? stake * 1.85 : 0,
              },
            })
          );
        }, 120);
      }
    });
  });

  const clientWs = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    clientWs.once('open', () => resolve());
    clientWs.once('error', reject);
  });

  try {
    const session = createMockSession('session-blitz-10s-demo');
    session.ws = clientWs;
    session.balanceIds = { DEMO: 123456 };

    // Verify strict refusal when asset exists ONLY in Turbo (never convert to Turbo/Binary/Digital)
    const nonBlitzRefused = await executeBrokerOrder(
      session,
      {
        asset: 'USD/JPY',
        resolvedSymbol: 'USDJPY',
        activeId: 4,
        requiredMarketType: 'BLITZ',
        optionTypeId: 12,
        direction: 'CALL',
        entryAmount: 25,
        expiry: '10 seg',
        latestPrice: 154.35,
      },
      Date.now()
    );
    assert.equal(nonBlitzRefused.accepted, false, 'Turbo-only asset MUST be refused in BLITZ mode');
    if (!nonBlitzRefused.accepted) {
      assert.match(nonBlitzRefused.error, /BLITZ/i);
    }

    // Verify strict refusal when caller tries to pass optionTypeId=3 with requiredMarketType='BLITZ'
    const mismatchRefused = await executeBrokerOrder(
      session,
      {
        asset: 'EUR/USD',
        resolvedSymbol: 'EURUSD',
        activeId: 1,
        requiredMarketType: 'BLITZ',
        optionTypeId: 3,
        direction: 'CALL',
        entryAmount: 25,
        expiry: '10 seg',
        latestPrice: fullCallCandle.close,
      },
      Date.now()
    );
    assert.equal(mismatchRefused.accepted, false, 'optionTypeId=3 MUST be blocked in BLITZ mode');

    // Verify strict refusal on brokers without BLITZ (Deriv)
    const derivSession = createMockSession('session-deriv-no-blitz');
    derivSession.broker = 'Deriv';
    const derivRefused = await executeBrokerOrder(
      derivSession,
      {
        asset: 'EUR/USD',
        resolvedSymbol: 'frxEURUSD',
        activeId: 'frxEURUSD',
        requiredMarketType: 'BLITZ',
        optionTypeId: 12,
        direction: 'CALL',
        entryAmount: 25,
        expiry: '10 seg',
        latestPrice: 1.085,
      },
      Date.now()
    );
    assert.equal(derivRefused.accepted, false, 'Deriv MUST refuse requiredMarketType=BLITZ');

    const ordersToRun = [
      { asset: 'EUR/USD', symbol: 'EURUSD', activeId: 1, direction: callSignal.direction as 'CALL', price: fullCallCandle.close },
      { asset: 'EUR/USD (OTC)', symbol: 'EURUSD-OTC', activeId: 76, direction: putSignal.direction as 'PUT', price: fullPutCandle.close },
    ];

    for (const o of ordersToRun) {
      ordersSent++;
      const placement = await executeBrokerOrder(
        session,
        {
          asset: o.asset,
          resolvedSymbol: o.symbol,
          activeId: o.activeId,
          requiredMarketType: 'BLITZ',
          optionTypeId: 12,
          direction: o.direction,
          entryAmount: 25,
          expiry: '10 seg',
          latestPrice: o.price,
        },
        Date.now()
      );
      assert.equal(placement.accepted, true, placement.accepted ? '' : placement.error);
      if (placement.accepted) {
        ordersAccepted++;
        const expirySec = placement.expiresAtSec - Math.floor(placement.openedAtBrokerMs / 1000);
        const outcome = await placement.settlementPromise;
        operationsCompleted++;
        results.push({
          direction: o.direction,
          orderId: placement.orderId,
          expirySec,
          result: outcome.result,
          pnl: outcome.pnl,
        });
      }
    }

    assert.equal(results[0].result, 'WIN');
    assert.equal(results[0].pnl, 21.25);
    assert.equal(results[1].result, 'LOSS');
    assert.equal(results[1].pnl, -25);
  } finally {
    clientWs.close();
    wss.close();
  }

  return { signalsIdentified, ordersSent, ordersAccepted, operationsCompleted, results };
}

async function testFullProductionBlitzPipelineWithMockWs(): Promise<void> {
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  const addr = wss.address();
  assert.ok(addr && typeof addr === 'object');
  const wsUrl = `ws://127.0.0.1:${addr.port}`;

  const nowSec = Math.floor(Date.now() / 1000);
  const alignedFrom = Math.floor(nowSec / 5) * 5;
  const baseLateral = buildLateralS5Candles(alignedFrom - 12 * 5);

  const toQuadcodeCandle = (c: Candle) => ({
    from: c.from,
    to: c.to,
    open: c.open,
    close: c.close,
    min: c.low,
    max: c.high,
    volume: c.volume,
  });

  const receivedOrders: Array<{
    activeId: number;
    optionTypeId: number;
    expirationSize: number;
    direction: string;
    price: number;
    profitPercent: number;
    expirySec: number;
    accepted: boolean;
    orderId?: number;
    rejectReason?: string;
    openedAtMs: number;
    closedAtMs?: number;
  }> = [];

  const openOrdersOnBroker = new Set<number>();
  let serverMaxConcurrentOpen = 0;
  let nextOrderId = 700001;
  let serverSocket: WebSocket | null = null;
  let getCandlesCount = 0;

  // Manual settlement control so we deterministically verify blocking while OPEN,
  // disappearing signals during the open trade, and immediate post-close re-evaluation.
  const settleOrderOnBroker = (orderId: number, result: 'win' | 'loose' | 'equal') => {
    const rec = receivedOrders.find((o) => o.orderId === orderId);
    assert.ok(rec && serverSocket, `Cannot settle unknown orderId ${orderId}`);
    openOrdersOnBroker.delete(orderId);
    rec.closedAtMs = Date.now();
    (serverSocket as WebSocket).send(
      JSON.stringify({
        name: 'socket-option-closed',
        msg: {
          id: orderId,
          win: result,
          price: rec.price,
          win_amount:
            result === 'win'
              ? Number((rec.price * (1 + rec.profitPercent / 100)).toFixed(2))
              : result === 'equal'
                ? rec.price
                : 0,
        },
      })
    );
  };

  wss.on('connection', (socket) => {
    serverSocket = socket;
    socket.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as {
        request_id?: string;
        msg?: { name?: string; body?: Record<string, unknown> };
      };
      const name = parsed.msg?.name;
      const body = parsed.msg?.body ?? {};

      if (name === 'get-initialization-data') {
        socket.send(
          JSON.stringify({
            name: 'initialization-data',
            request_id: parsed.request_id,
            msg: {
              blitz: {
                actives: {
                  '1': { id: 1, enabled: true, option: { deadtime: 0, profit: { commission: 12 } } }, // 88% BLITZ
                  '76': { id: 76, enabled: true, option: { deadtime: 0, profit: { commission: 12 } } }, // 88% BLITZ
                  '3': { id: 3, enabled: true, option: { deadtime: 0, profit: { commission: 12 } } }, // 88% BLITZ
                },
              },
              turbo: {
                actives: {
                  '4': { id: 4, enabled: true, option: { deadtime: 0, profit: { commission: 15 } } }, // Turbo-only (MUST BE SKIPPED!)
                },
              },
            },
          })
        );
      } else if (name === 'get-candles') {
        getCandlesCount++;
        const aid = Number(body.active_id);
        assert.equal(Number(body.size), 5, 'GUANY BLITZ MUST request S5 (size=5) candles from broker');
        const scale = aid === 3 ? 1.2915 / 1.085 : aid === 4 ? 154.35 / 1.085 : 1;
        const candles = baseLateral.map((c) =>
          toQuadcodeCandle({
            ...c,
            open: c.open * scale,
            close: c.close * scale,
            high: c.high * scale,
            low: c.low * scale,
          })
        );
        socket.send(
          JSON.stringify({
            name: 'candles',
            request_id: parsed.request_id,
            msg: { candles },
          })
        );
      } else if (name === 'binary-options.open-option') {
        const aid = Number(body.active_id);
        const optionTypeId = Number(body.option_type_id);
        const expirationSize = Number(body.expiration_size);
        const dir = String(body.direction);
        const stake = Number(body.price);
        const pp = Number(body.profit_percent);
        const expired = Number(body.expired);
        const created = Math.floor(Date.now() / 1000);
        const expirySec = expired - created;

        assert.equal(optionTypeId, 12, 'GUANY BLITZ MUST send exclusively option_type_id=12 (BLITZ)');
        assert.equal(expirationSize, 10, 'GUANY BLITZ MUST send expiration_size=10');
        assert.notEqual(aid, 4, 'Turbo-only USD/JPY (4) MUST NEVER receive a BLITZ order');
        assert.equal(pp, 88, 'Must send exact broker BLITZ profit_percent (88)');
        assert.equal(stake, 30, 'Must send configured entryAmount (30)');
        assert.ok(expirySec >= 9 && expirySec <= 11, `Expected 10s expiry, got ${expirySec}s`);

        if (aid === 3) {
          const rejectReason = 'Asset temporarily suspended by broker';
          receivedOrders.push({
            activeId: aid,
            optionTypeId,
            expirationSize,
            direction: dir,
            price: stake,
            profitPercent: pp,
            expirySec,
            accepted: false,
            rejectReason,
            openedAtMs: Date.now(),
          });
          socket.send(
            JSON.stringify({
              name: 'option-rejected',
              request_id: parsed.request_id,
              status: 4000,
              msg: { message: rejectReason },
            })
          );
          return;
        }

        const orderId = nextOrderId++;
        openOrdersOnBroker.add(orderId);
        if (openOrdersOnBroker.size > serverMaxConcurrentOpen) {
          serverMaxConcurrentOpen = openOrdersOnBroker.size;
        }
        receivedOrders.push({
          activeId: aid,
          optionTypeId,
          expirationSize,
          direction: dir,
          price: stake,
          profitPercent: pp,
          expirySec,
          accepted: true,
          orderId,
          openedAtMs: Date.now(),
        });
        socket.send(
          JSON.stringify({
            name: 'option',
            request_id: parsed.request_id,
            status: 2000,
            msg: {
              id: orderId,
              value: aid === 1 ? 1.08476 : 1.08531,
              created,
              expired,
            },
          })
        );
      }
    });
  });

  const clientWs = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    clientWs.once('open', () => resolve());
    clientWs.once('error', reject);
  });

  const session = createMockSession('session-prod-blitz-pipeline');
  session.ws = clientWs;
  session.balanceIds = { DEMO: 555777 };

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const gbpScale = 1.2915 / 1.085;
  const jpyScale = 154.35 / 1.085;

  try {
    startStrategy(session, {
      asset: 'EUR/USD',
      timeframe: 'S5',
      expiry: '10 seg',
      entryAmount: 30,
      profitGoal: 500,
      stopLoss: 200,
      maxOps: 10,
      maxLosses: 5,
    });

    // Wait for initial initialization-data + get-candles hydration
    await wait(250);
    assert.ok(getCandlesCount >= 1, 'Expected production engine to request real S5 get-candles');
    assert.ok(serverSocket, 'Mock WS server socket must be connected');

    const tickFrom = alignedFrom;

    // 1. Partial BB-only touch on EUR/USD -> must WAIT (not send order)
    (serverSocket as WebSocket).send(
      JSON.stringify({
        name: 'candle-generated',
        msg: {
          active_id: 1,
          size: 5,
          from: tickFrom,
          to: tickFrom + 5,
          open: 1.08506,
          max: 1.08509,
          min: 1.08480,
          close: 1.08487,
          volume: 65,
        },
      })
    );
    await wait(100);
    assert.equal(receivedOrders.length, 0, 'Partial BB-only touch must NOT send order');

    // 2. Round-robin scan advances -> pending EUR/USD movement MUST survive
    await runStrategyScanCycleForTest(session);
    assert.equal(receivedOrders.length, 0, 'Still waiting for Blitz confirmation');

    // 3. Complete Blitz lower zone on EUR/USD -> opens SINGLE CALL operation (phase: OPEN)
    (serverSocket as WebSocket).send(
      JSON.stringify({
        name: 'candle-generated',
        msg: {
          active_id: 1,
          size: 5,
          from: tickFrom,
          to: tickFrom + 5,
          open: 1.08506,
          max: 1.08509,
          min: 1.08475,
          close: 1.08476,
          volume: 82,
        },
      })
    );
    await wait(150);

    assert.equal(receivedOrders.length, 1, 'Only ONE order (EUR/USD CALL) may be open');
    const firstOrder = receivedOrders[0];
    assert.equal(firstOrder.activeId, 1);
    assert.equal(firstOrder.direction, 'call');
    assert.equal(firstOrder.optionTypeId, 12);
    assert.equal(firstOrder.expirationSize, 10);
    assert.ok(firstOrder.accepted && firstOrder.orderId);

    const diagWhileOpen = getStrategyExecutionDiagnosticsForTest(session);
    assert.ok(diagWhileOpen && diagWhileOpen.phase === 'OPEN' && diagWhileOpen.activeAsset === 'EUR/USD');

    // 4. Duplicate tick on same EUR/USD candle -> MUST NOT duplicate or queue
    (serverSocket as WebSocket).send(
      JSON.stringify({
        name: 'candle-generated',
        msg: {
          active_id: 1,
          size: 5,
          from: tickFrom,
          to: tickFrom + 5,
          open: 1.08506,
          max: 1.08509,
          min: 1.08474,
          close: 1.08475,
          volume: 88,
        },
      })
    );

    // 5. While EUR/USD CALL is OPEN, fire valid CALL signal on GBP/USD AND valid PUT signal on EUR/USD (OTC)
    //    -> BOTH MUST BE BLOCKED (zero simultaneous/queued orders!)
    (serverSocket as WebSocket).send(
      JSON.stringify({
        name: 'candle-generated',
        msg: {
          active_id: 3,
          size: 5,
          from: tickFrom,
          to: tickFrom + 5,
          open: 1.08506 * gbpScale,
          max: 1.08507 * gbpScale,
          min: 1.08475 * gbpScale,
          close: 1.08476 * gbpScale,
          volume: 79,
        },
      })
    );
    (serverSocket as WebSocket).send(
      JSON.stringify({
        name: 'candle-generated',
        msg: {
          active_id: 76,
          size: 5,
          from: tickFrom,
          to: tickFrom + 5,
          open: 1.08504,
          max: 1.08532,
          min: 1.08503,
          close: 1.08531,
          volume: 80,
        },
      })
    );
    await wait(150);

    // Verify broker STILL has strictly ONE order while EUR/USD is OPEN
    assert.equal(receivedOrders.length, 1, 'New signals while an operation is OPEN MUST NOT send or queue orders');
    const diagBlocked = getStrategyExecutionDiagnosticsForTest(session);
    assert.ok(diagBlocked && diagBlocked.blockedSignalsWhileBusy >= 2, `Expected >= 2 blocked signals while OPEN, got ${diagBlocked?.blockedSignalsWhileBusy}`);
    assert.equal(diagBlocked.maxSimultaneousOpenTrades, 1);
    assert.equal(diagBlocked.maxSimultaneousSendingOrders, 1);

    // 6. While EUR/USD CALL is STILL OPEN, GBP/USD retreats back to neutral -> signal DISAPPEARS!
    //    EUR/USD (OTC) stays at upper BB + Blitz +10 (still valid right at close!)
    (serverSocket as WebSocket).send(
      JSON.stringify({
        name: 'candle-generated',
        msg: {
          active_id: 3,
          size: 5,
          from: tickFrom,
          to: tickFrom + 5,
          open: 1.08506 * gbpScale,
          max: 1.08510 * gbpScale,
          min: 1.08475 * gbpScale,
          close: 1.08504 * gbpScale, // neutral pullback out of lower zone
          volume: 85,
        },
      })
    );
    await wait(100);
    assert.equal(receivedOrders.length, 1, 'Still strictly 1 order before broker close');

    // 7. Broker confirms close of EUR/USD CALL (WIN)!
    //    Immediately after close:
    //    - GBP/USD (disappeared) MUST be DISCARDED (0 orders!)
    //    - EUR/USD (OTC) PUT (still live & valid right now) MUST EXECUTE IMMEDIATELY!
    settleOrderOnBroker(firstOrder.orderId!, 'win');
    await wait(250);

    assert.equal(receivedOrders.length, 2, 'Expected EUR/USD (OTC) PUT to execute immediately after EUR/USD close (and GBP/USD discarded)');
    const secondOrder = receivedOrders[1];
    assert.equal(secondOrder.activeId, 76, 'Second order MUST be EUR/USD (OTC) PUT');
    assert.equal(secondOrder.direction, 'put');
    assert.equal(secondOrder.optionTypeId, 12);
    assert.equal(secondOrder.expirationSize, 10);
    assert.ok(secondOrder.accepted && secondOrder.orderId);
    assert.ok(firstOrder.closedAtMs && secondOrder.openedAtMs >= firstOrder.closedAtMs, 'Second order MUST open strictly AFTER first order closed');

    const diagAfterSecondOpen = getStrategyExecutionDiagnosticsForTest(session);
    assert.ok(diagAfterSecondOpen && diagAfterSecondOpen.discardedStaleSignalsOnClose >= 1, `Expected disappeared GBP/USD signal discarded after close, got ${diagAfterSecondOpen?.discardedStaleSignalsOnClose}`);
    assert.equal(diagAfterSecondOpen.phase, 'OPEN');
    assert.equal(diagAfterSecondOpen.activeAsset, 'EUR/USD (OTC)');

    // 8. Broker confirms close of EUR/USD (OTC) PUT (LOSS) -> lock returns to IDLE
    settleOrderOnBroker(secondOrder.orderId!, 'loose');
    await wait(150);

    const diagIdle = getStrategyExecutionDiagnosticsForTest(session);
    assert.ok(diagIdle && diagIdle.phase === 'IDLE', 'Execution lock MUST return to IDLE after broker close');

    // 9. Fresh new candle on GBP/USD triggers broker REJECTION -> recorded as REJECTED and lock released back to IDLE!
    const nextCandleFrom = tickFrom + 5;
    (serverSocket as WebSocket).send(
      JSON.stringify({
        name: 'candle-generated',
        msg: {
          active_id: 3,
          size: 5,
          from: nextCandleFrom,
          to: nextCandleFrom + 5,
          open: 1.08506 * gbpScale,
          max: 1.08507 * gbpScale,
          min: 1.08470 * gbpScale,
          close: 1.08471 * gbpScale,
          volume: 91,
        },
      })
    );
    // Also fire Turbo-only USD/JPY on the fresh candle -> MUST BE SKIPPED!
    (serverSocket as WebSocket).send(
      JSON.stringify({
        name: 'candle-generated',
        msg: {
          active_id: 4,
          size: 5,
          from: nextCandleFrom,
          to: nextCandleFrom + 5,
          open: 1.08506 * jpyScale,
          max: 1.08507 * jpyScale,
          min: 1.08470 * jpyScale,
          close: 1.08471 * jpyScale,
          volume: 95,
        },
      })
    );
    await wait(200);

    const state = getStrategyPublicState(session);
    const diagFinal = getStrategyExecutionDiagnosticsForTest(session);
    const rejOrder = receivedOrders.find((o) => o.activeId === 3);
    const jpyOrder = receivedOrders.find((o) => o.activeId === 4);

    assert.ok(rejOrder && !rejOrder.accepted && rejOrder.optionTypeId === 12, 'Fresh GBP/USD BLITZ rejection must be captured');
    assert.equal(jpyOrder, undefined, 'Turbo-only USD/JPY MUST be skipped and never sent to Turbo/Digital');
    assert.ok(diagFinal && diagFinal.phase === 'IDLE', 'Lock MUST return to IDLE immediately after broker rejection');
    assert.equal(diagFinal.maxSimultaneousOpenTrades, 1, 'Never more than 1 OPEN trade at a time');
    assert.equal(diagFinal.maxSimultaneousSendingOrders, 1, 'Never more than 1 SENDING order at a time');
    assert.equal(serverMaxConcurrentOpen, 1, 'Broker NEVER saw >1 simultaneous open trade');

    const winTrade = state.executedTrades.find((t) => t.asset === 'EUR/USD' && t.status === 'WIN');
    const lossTrade = state.executedTrades.find((t) => t.asset === 'EUR/USD (OTC)' && t.status === 'LOSS');
    const rejectedTrade = state.executedTrades.find((t) => t.asset === 'GBP/USD' && t.status === 'REJECTED');

    assert.ok(winTrade && winTrade.pnl === 26.4, `Expected EUR/USD WIN (+26.40), got ${JSON.stringify(winTrade)}`);
    assert.ok(lossTrade && lossTrade.pnl === -30, `Expected EUR/USD (OTC) LOSS (-30.00), got ${JSON.stringify(lossTrade)}`);
    assert.ok(rejectedTrade && /suspended/i.test(rejectedTrade.error || ''), 'Expected explicit REJECTED error captured');
    assert.equal(state.tradesCount, 2);
    assert.equal(state.winsCount, 1);

    // Ensure ZERO strategy/indicator names leaked into public executedTrades.signals
    const allReasons = state.executedTrades.flatMap((t) => t.signals).join(' ');
    assert.equal(/blitz|bollinger|rsi|zigzag|donchian|fractal/i.test(allReasons), false);

    console.log(
      `   ✓ Full sequential BLITZ pipeline verified | getCandles=${getCandlesCount}, sent=${receivedOrders.length}, accepted=2, rejected=1, skippedNonBlitz=1, blockedWhileOpen=${diagFinal.blockedSignalsWhileBusy}, discardedAfterClose=${diagFinal.discardedStaleSignalsOnClose}, maxOpen=${serverMaxConcurrentOpen}`
    );
    console.log(
      `     - #1 EUR/USD CALL | market=BLITZ(12) | orderId=${firstOrder.orderId} | profit=${firstOrder.profitPercent}% | expiry=${firstOrder.expirationSize}s | status=${winTrade.status} | pnl=+${winTrade.pnl.toFixed(2)}`
    );
    console.log(
      `     - #2 EUR/USD (OTC) PUT (after #1 close) | market=BLITZ(12) | orderId=${secondOrder.orderId} | profit=${secondOrder.profitPercent}% | expiry=${secondOrder.expirationSize}s | status=${lossTrade.status} | pnl=${lossTrade.pnl.toFixed(2)}`
    );
    console.log(
      `     - #3 GBP/USD CALL (fresh candle) | market=BLITZ(12) | status=${rejectedTrade.status} | brokerError="${rejectedTrade.error}"`
    );
    console.log(
      `     - USD/JPY (Turbo-only) | skipped=true | ordersSent=0`
    );
  } finally {
    stopStrategy(session.token);
    clientWs.close();
    wss.close();
  }
}

async function testSupportResistanceNextCandleOpenAndQuotePrecision(): Promise<void> {
  const wss = new WebSocketServer({ port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  const addr = wss.address();
  assert.ok(addr && typeof addr === 'object');
  const wsUrl = `ws://127.0.0.1:${addr.port}`;

  const toQuadcodeCandle = (c: Candle) => ({
    from: c.from,
    to: c.to,
    open: c.open,
    close: c.close,
    min: c.low,
    max: c.high,
    volume: c.volume,
  });

  // Fixed M1 timeline aligned cleanly to minute boundaries
  const baseMinSec = Math.floor(Date.now() / 60000) * 60;
  const startFrom = baseMinSec - 40 * 60;
  const baseRange = buildRangeCandles(1.0900, 1.1000, startFrom, 60);
  const { zones, zoneTolerance } = buildSupportResistanceZones(baseRange, baseRange.length);
  const supportZone = zones.find((z) => z.kind === 'SUPPORT' || z.kind === 'BOTH');
  const resistZone = zones.find((z) => z.kind === 'RESISTANCE' || z.kind === 'BOTH');
  assert.ok(supportZone && resistZone, 'Must identify fresh Support and Resistance zones');

  // Assert strict zone arrival: a near-miss candle just ABOVE supportZone.upper MUST NOT trigger!
  const lastBase = baseRange[baseRange.length - 1];
  const nearMissSupport: Candle = {
    from: lastBase.to,
    to: lastBase.to + 60,
    open: supportZone.upper + zoneTolerance * 0.65,
    close: supportZone.upper + zoneTolerance * 0.55,
    high: supportZone.upper + zoneTolerance * 0.85,
    low: supportZone.upper + zoneTolerance * 0.15, // stops short of zone.upper!
    volume: 180,
  };
  const nearMissEval = evaluateInternalStrategy([...baseRange, nearMissSupport], false);
  assert.equal(nearMissEval.valid, false, 'Near-miss candle outside support zone MUST NOT trigger early entry');

  // Prepare confirmation candles
  const supConfirmCandle: Candle = {
    from: lastBase.to,
    to: lastBase.to + 60,
    open: supportZone.center + 0.0008,
    close: supportZone.center + 0.0014,
    high: supportZone.center + 0.0016,
    low: supportZone.center - 0.0018, // clearly reaches inside support zone & rejects strongly
    volume: 250,
  };
  const resConfirmCandle: Candle = {
    from: lastBase.to,
    to: lastBase.to + 60,
    open: resistZone.center - 0.0008,
    close: resistZone.center - 0.0014,
    high: resistZone.center + 0.0018, // clearly reaches inside resistance zone & rejects strongly
    low: resistZone.center - 0.0016,
    volume: 250,
  };
  const bullBreakoutCandle: Candle = {
    from: lastBase.to,
    to: lastBase.to + 60,
    open: resistZone.center - 0.0015,
    close: resistZone.upper + 0.0038,
    high: resistZone.upper + 0.0040,
    low: resistZone.center - 0.0017,
    volume: 420,
  };
  const bullPullbackConfirm: Candle = {
    from: bullBreakoutCandle.to,
    to: bullBreakoutCandle.to + 60,
    open: resistZone.upper + 0.0012,
    close: resistZone.upper + 0.0022,
    high: resistZone.upper + 0.0025,
    low: resistZone.center - 0.0001, // retests broken resistance zone strictly inside it
    volume: 280,
  };

  // Serve per-asset history from our simulated Quadcode DEMO WebSocket
  // EUR/USD (1): Support reversal -> favorable open tick -> EXECUTED (CALL)
  // GBP/USD (3): Resistance reversal -> favorable open tick -> EXECUTED (PUT)
  // AUD/USD (99): Breakout + Pullback -> favorable open tick -> EXECUTED (CALL)
  // EUR/GBP (2): Support reversal -> UNFAVORABLE spike on next candle open -> CANCELLED (0 orders!)
  const assetHistories = new Map<number, Candle[]>([
    [1, [...baseRange]],
    [3, [...baseRange]],
    [99, [...baseRange, bullBreakoutCandle]],
    [2, [...baseRange]],
  ]);

  let currentMockBrokerPrice = new Map<number, number>();
  let mockBrokerTimeMs = (supConfirmCandle.from + 25) * 1000; // MID-CANDLE (second 25 of confirmation candle!)
  let nextOrderId = 800001;
  let serverSocket: WebSocket | null = null;
  const receivedOrders: Array<{
    activeId: number;
    direction: string;
    orderId: number;
    entryPrice: number;
    createdMs: number;
  }> = [];

  const settleOrder = (orderId: number, activeId: number, result: 'win' | 'loose' = 'win') => {
    assert.ok(serverSocket);
    (serverSocket as WebSocket).send(
      JSON.stringify({
        name: 'socket-option-closed',
        msg: {
          id: orderId,
          active_id: activeId,
          win: result,
          price: 40,
          win_amount: result === 'win' ? 74 : 0,
        },
      })
    );
  };

  wss.on('connection', (socket) => {
    serverSocket = socket;
    socket.on('message', (raw) => {
      const parsed = JSON.parse(raw.toString()) as {
        request_id?: string;
        msg?: { name?: string; body?: Record<string, unknown> };
      };
      const name = parsed.msg?.name;
      const body = parsed.msg?.body ?? {};

      if (name === 'get-initialization-data') {
        socket.send(
          JSON.stringify({
            name: 'initialization-data',
            request_id: parsed.request_id,
            msg: {
              turbo: {
                actives: {
                  '1': { id: 1, enabled: true, option: { deadtime: 0, profit: { commission: 15 } } },
                  '3': { id: 3, enabled: true, option: { deadtime: 0, profit: { commission: 15 } } },
                  '99': { id: 99, enabled: true, option: { deadtime: 0, profit: { commission: 15 } } },
                  '2': { id: 2, enabled: true, option: { deadtime: 0, profit: { commission: 15 } } },
                },
              },
            },
          })
        );
      } else if (name === 'get-candles') {
        const aid = Number(body.active_id);
        const hist = assetHistories.get(aid) ?? [...baseRange];
        socket.send(
          JSON.stringify({
            name: 'candles',
            request_id: parsed.request_id,
            msg: { candles: hist.map(toQuadcodeCandle) },
          })
        );
      } else if (name === 'binary-options.open-option') {
        const aid = Number(body.active_id);
        const orderId = nextOrderId++;
        const liveEntryPrice = currentMockBrokerPrice.get(aid) ?? 0;
        const createdSec = Math.floor(mockBrokerTimeMs / 1000);
        receivedOrders.push({
          activeId: aid,
          direction: String(body.direction),
          orderId,
          entryPrice: liveEntryPrice,
          createdMs: mockBrokerTimeMs,
        });
        socket.send(
          JSON.stringify({
            name: 'option',
            request_id: parsed.request_id,
            status: 2000,
            msg: {
              id: orderId,
              value: liveEntryPrice,
              created: createdSec,
              expired: createdSec + 60,
            },
          })
        );
      }
    });
  });

  const clientWs = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    clientWs.once('open', () => resolve());
    clientWs.once('error', reject);
  });

  const session = createMockSession('session-sr-precision-demo');
  session.ws = clientWs;
  session.balanceIds = { DEMO: 444999 };
  // Sync session clock cleanly with our controlled simulated broker time
  const setBrokerClockMs = (ms: number) => {
    mockBrokerTimeMs = ms;
    session.brokerTimeMs = ms;
    session.brokerTimeOffsetMs = ms - Date.now();
  };
  setBrokerClockMs((supConfirmCandle.from + 25) * 1000);

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const emitTick = (activeId: number, c: Candle) => {
    currentMockBrokerPrice.set(activeId, c.close);
    (serverSocket as WebSocket).send(
      JSON.stringify({
        name: 'candle-generated',
        msg: {
          active_id: activeId,
          size: 60,
          from: c.from,
          to: c.to,
          open: c.open,
          close: c.close,
          min: c.low,
          max: c.high,
          volume: c.volume,
        },
      })
    );
  };

  try {
    startStrategy(session, {
      asset: 'EUR/USD',
      timeframe: 'M1',
      expiry: '1 min',
      entryAmount: 40,
      profitGoal: 500,
      stopLoss: 200,
      maxOps: 10,
      maxLosses: 5,
    });
    await wait(250);
    assert.ok(serverSocket);

    // ─── Scenario 1: Reversão no suporte (EUR/USD, activeId=1) ───
    // 1a. Mid-candle forming tick (at second 25) MUST NOT execute!
    emitTick(1, supConfirmCandle);
    await wait(120);
    assert.equal(receivedOrders.length, 0, 'MUST NOT enter mid-candle while confirmation candle is still forming');

    // 1b. Exact close -> next candle opens at supConfirmCandle.to with favorable REAL broker quote
    const supOpenQuote = Number((supConfirmCandle.close - 0.00003).toFixed(5));
    setBrokerClockMs(supConfirmCandle.to * 1000 + 200);
    emitTick(1, {
      from: supConfirmCandle.to,
      to: supConfirmCandle.to + 60,
      open: supOpenQuote,
      high: supOpenQuote + 0.00005,
      low: supOpenQuote - 0.00002,
      close: supOpenQuote,
      volume: 12,
    });
    await wait(180);

    assert.equal(receivedOrders.length, 1, 'Support CALL MUST execute on the opening of the next candle');
    assert.equal(receivedOrders[0].activeId, 1);
    assert.equal(receivedOrders[0].direction, 'call');
    assert.equal(receivedOrders[0].entryPrice, supOpenQuote, 'Execution MUST use exact live opening quote, not old candle close');
    assert.ok(
      receivedOrders[0].createdMs >= supConfirmCandle.to * 1000 &&
        receivedOrders[0].createdMs <= (supConfirmCandle.to + 5) * 1000,
      'Order MUST be sent inside the opening window of the next candle'
    );

    // Confirm settlement releases single-operation lock back to IDLE
    settleOrder(receivedOrders[0].orderId, 1, 'win');
    await wait(150);

    // ─── Scenario 2: Reversão na resistência (GBP/USD, activeId=3) ───
    // Ensure forming candle tick does NOT fire early
    setBrokerClockMs((resConfirmCandle.from + 30) * 1000);
    emitTick(3, resConfirmCandle);
    await wait(100);
    assert.equal(receivedOrders.length, 1, 'Resistance PUT MUST NOT enter mid-candle');

    // Next candle opens with favorable REAL broker quote
    const resOpenQuote = Number((resConfirmCandle.close + 0.00002).toFixed(5));
    setBrokerClockMs(resConfirmCandle.to * 1000 + 300);
    emitTick(3, {
      from: resConfirmCandle.to,
      to: resConfirmCandle.to + 60,
      open: resOpenQuote,
      high: resOpenQuote + 0.00002,
      low: resOpenQuote - 0.00003,
      close: resOpenQuote,
      volume: 10,
    });
    await wait(180);

    assert.equal(receivedOrders.length, 2, 'Resistance PUT MUST execute at next candle open');
    assert.equal(receivedOrders[1].activeId, 3);
    assert.equal(receivedOrders[1].direction, 'put');
    assert.equal(receivedOrders[1].entryPrice, resOpenQuote, 'Resistance PUT MUST use exact live opening quote');

    settleOrder(receivedOrders[1].orderId, 3, 'win');
    await wait(150);

    // ─── Scenario 3: Rompimento seguido de Pullback (AUD/USD, activeId=99) ───
    // First confirm fresh breakout candle alone does NOT trigger mid-candle or immediately
    setBrokerClockMs((bullPullbackConfirm.from + 20) * 1000);
    emitTick(99, bullPullbackConfirm);
    await wait(120);
    assert.equal(receivedOrders.length, 2, 'Pullback CALL MUST wait for confirmation candle close');

    // Next candle opens with favorable REAL broker quote
    const pbOpenQuote = Number((bullPullbackConfirm.close - 0.00004).toFixed(5));
    setBrokerClockMs(bullPullbackConfirm.to * 1000 + 250);
    emitTick(99, {
      from: bullPullbackConfirm.to,
      to: bullPullbackConfirm.to + 60,
      open: pbOpenQuote,
      high: pbOpenQuote + 0.00004,
      low: pbOpenQuote - 0.00002,
      close: pbOpenQuote,
      volume: 14,
    });
    await wait(180);

    assert.equal(receivedOrders.length, 3, 'Breakout + Pullback CALL MUST execute at next candle open');
    assert.equal(receivedOrders[2].activeId, 99);
    assert.equal(receivedOrders[2].direction, 'call');
    assert.equal(receivedOrders[2].entryPrice, pbOpenQuote, 'Pullback CALL MUST use exact live opening quote');

    settleOrder(receivedOrders[2].orderId, 99, 'win');
    await wait(150);

    // ─── Scenario 4: Cancelamento por cotação desfavorável na abertura (EUR/GBP, activeId=2) ───
    setBrokerClockMs((supConfirmCandle.from + 35) * 1000);
    emitTick(2, supConfirmCandle);
    await wait(100);
    assert.equal(receivedOrders.length, 3, 'Must NOT enter EUR/GBP mid-candle');

    // Next candle opens with a HUGE unfavorable jump upward (price already ran away!)
    const badSpikeQuote = Number((supConfirmCandle.close + 0.0025).toFixed(5));
    setBrokerClockMs(supConfirmCandle.to * 1000 + 150);
    emitTick(2, {
      from: supConfirmCandle.to,
      to: supConfirmCandle.to + 60,
      open: badSpikeQuote,
      high: badSpikeQuote + 0.0001,
      low: badSpikeQuote - 0.0001,
      close: badSpikeQuote,
      volume: 22,
    });
    await wait(180);

    assert.equal(receivedOrders.length, 3, 'Unfavorable opening quote MUST cancel entry and send ZERO orders!');

    const auditSnap = getSrExecutionAuditForTest(session);
    const diag = getStrategyExecutionDiagnosticsForTest(session);
    assert.ok(auditSnap && diag);
    assert.equal(diag.maxSimultaneousOpenTrades, 1, 'Strictly 1 trade open at a time');
    assert.equal(diag.phase, 'IDLE', 'Lock returned cleanly to IDLE');

    const supExec = auditSnap.audit.find((e) => e.asset === 'EUR/USD' && e.status === 'EXECUTED');
    const resExec = auditSnap.audit.find((e) => e.asset === 'GBP/USD' && e.status === 'EXECUTED');
    const pbExec = auditSnap.audit.find((e) => e.asset === 'AUD/USD' && e.status === 'EXECUTED');
    const badCancel = auditSnap.audit.find((e) => e.asset === 'EUR/GBP' && e.status === 'CANCELLED');
    assert.ok(supExec && resExec && pbExec && badCancel, 'Audit must contain all 3 executed trades and 1 unfavorable-price cancellation');

    // Ensure ZERO UI leaks in public state
    const pubState = getStrategyPublicState(session);
    const allReasons = pubState.executedTrades.flatMap((t) => t.signals).join(' ');
    assert.equal(/zigzag|donchian|fractal|blitz|bollinger|rsi|pullback/i.test(allReasons), false);

    console.log('   ✓ All 6 mandatory Support & Resistance next-candle-open precision scenarios verified:');
    for (const row of [supExec, resExec, pbExec, badCancel]) {
      console.log(
        `     - ${row.asset} | mode=${row.entryMode} | dir=${row.direction} | status=${row.status} | zone=${row.zoneLevel.toFixed(5)} | signalPrice=${row.signalPrice.toFixed(5)} | execPrice=${row.executionPrice !== null ? row.executionPrice.toFixed(5) : 'CANCELLED'} | signalAt=${row.signalAtBrokerIso} | execAt=${row.executedAtBrokerIso ?? 'N/A'}${row.cancelReason ? ` | reason="${row.cancelReason}"` : ''}`
      );
    }
  } finally {
    stopStrategy(session.token);
    clientWs.close();
    wss.close();
  }
}

async function runAllTests(): Promise<void> {
  console.log('Running GUANY IQ BOT Support & Resistance + GUANY BLITZ – 10 SECONDS test suite...');

  console.log('1. Testing scanned assets list (Mercado Aberto + OTC)...');
  testScannedAssetsList();
  console.log('   ✓ Scanned assets verified.');

  console.log('2. Testing continuous scanning engine & UI leak prevention...');
  testMultiAssetContinuousScanningEngine();
  console.log('   ✓ Scanning engine & clean public state verified.');

  console.log('3. Testing ZigZag (12,5,3), Donchian (20), Williams Fractals (5), and 2+ vertex zones...');
  testIndicatorsAndZones();
  console.log('   ✓ Indicators and SR zones verified.');

  console.log('4. Testing tight sideways range rejection filter...');
  testTightSidewaysFilter();
  console.log('   ✓ Tight sideways filter verified.');

  console.log('5. Testing reversal wick rejections and stricter OTC confirmation...');
  testReversalRejectionsAndOtcConfirmation();
  console.log('   ✓ Reversal rejections & OTC confirmation verified.');

  console.log('6. Testing strong breakout detection and Pullback confirmation...');
  testBreakoutAndPullbackConfirmation();
  console.log('   ✓ Breakout waiting & Pullback confirmation verified.');

  console.log('7. Testing GUANY BLITZ – 10 SECONDS strict S5 + 10s authorization matrix...');
  testGuanyBlitzTimeframeAndExpiryGate();
  console.log('   ✓ GUANY BLITZ exact-match gate & S5 5-second candle sync verified.');

  console.log('8. Testing GUANY BLITZ indicators, confluence, cancellations & DEMO 10s CALL/PUT execution...');
  const blitzSummary = await testGuanyBlitzOperationalRulesAndExecution();
  console.log(
    `   ✓ GUANY BLITZ verified | signals=${blitzSummary.signalsIdentified}, sent=${blitzSummary.ordersSent}, accepted=${blitzSummary.ordersAccepted}, completed=${blitzSummary.operationsCompleted}`
  );
  for (const r of blitzSummary.results) {
    console.log(
      `     - ${r.direction} | orderId=${r.orderId} | expiry=${r.expirySec}s | result=${r.result} | pnl=${r.pnl >= 0 ? '+' : ''}${r.pnl.toFixed(2)}`
    );
  }

  console.log('9. Testing DEMO order dispatch & acceptance against mock Quadcode WebSocket...');
  await testBrokerOrderDispatchWithMockDemoWs();
  console.log('   ✓ DEMO order dispatch (profit_percent=85) and acceptance verified.');

  console.log('10. Testing trade history sync and expiry calculations...');
  testTradeHistoryAndCountdown();
  testExpiryCalculations();
  console.log('   ✓ History sync and expiry calculations verified.');

  console.log('11. Testing full production GUANY BLITZ pipeline (live S5 candles, priority pending state, CALL/PUT execution & rejection capture)...');
  await testFullProductionBlitzPipelineWithMockWs();

  console.log('12. Testing Support & Resistance strict next-candle-open execution, live quote sync & unfavorable-price cancellation...');
  await testSupportResistanceNextCandleOpenAndQuotePrecision();

  console.log('All tests passed successfully!');
}

runAllTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
