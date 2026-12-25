import crypto from 'node:crypto';
import { getBrokerNowMs, type AccountType, type InternalBrokerSession } from './brokerAuth.ts';
import {
  executeBrokerOrder,
  parseExpirySeconds,
  type OrderExecutionRequest,
} from './brokerExecutor.ts';

export type StrategyRunStatus =
  | 'INATIVA'
  | 'ANALISANDO'
  | 'OPERANDO'
  | 'PAUSADA'
  | 'ERRO';

export type SupportedTimeframe = 'S5' | 'M1' | 'M5' | 'M15';
export type MarketHoursMode = 'UTC' | 'OPEN' | 'BOTH';

export type InternalStrategyId = 'GUANY_BLITZ_10S' | 'SUPPORT_RESISTANCE';

export const GUANY_BLITZ_INDICATORS = Object.freeze({
  blitzMoney: Object.freeze({
    period: 5 as const,
    upperOuter: 10 as const,
    lowerOuter: -10 as const,
    upperInner1: 9 as const,
    lowerInner1: -9 as const,
    upperInner2: 9 as const,
    lowerInner2: -9 as const,
  }),
  bollinger: Object.freeze({
    period: 6 as const,
    stdDev: 2 as const,
  }),
  rsi: Object.freeze({
    period: 2 as const,
    required: false as const,
  }),
});

export const GUANY_BLITZ_10S_PROFILE = Object.freeze({
  id: 'GUANY_BLITZ_10S' as const,
  requiredMarketType: 'BLITZ' as const,
  optionTypeId: 12 as const,
  fixedTimeframe: 'S5' as SupportedTimeframe,
  fixedTimeframeSec: 5 as const,
  fixedExpirySec: 10 as const,
  indicators: GUANY_BLITZ_INDICATORS,
});

export function isGuanyBlitzAuthorized(
  timeframe: SupportedTimeframe,
  expiry: string
): boolean {
  const expirySec = parseExpirySeconds(expiry);
  return (
    timeframe === GUANY_BLITZ_10S_PROFILE.fixedTimeframe &&
    expirySec === GUANY_BLITZ_10S_PROFILE.fixedExpirySec
  );
}

export function getCompatibleInternalStrategies(
  timeframe: SupportedTimeframe,
  expiry: string
): InternalStrategyId[] {
  const expirySec = parseExpirySeconds(expiry);
  if (isGuanyBlitzAuthorized(timeframe, expiry)) {
    return ['GUANY_BLITZ_10S'];
  }
  if (timeframe !== 'S5' && expirySec >= 60) {
    return ['SUPPORT_RESISTANCE'];
  }
  return [];
}

export interface ExecutionLimits {
  profitGoal: number;
  stopLoss: number;
  maxOps: number;
  maxLosses: number;
  marketHours: MarketHoursMode;
}

export interface ExecutedTradeRecord {
  id: string;
  orderId: string | null;
  signalKey: string;
  time: string;
  timeframe: SupportedTimeframe;
  asset: string;
  resolvedSymbol: string;
  direction: 'CALL' | 'PUT';
  entryPrice: number;
  amount: number;
  expiry: string;
  signals: string[];
  primarySignal: string;
  status: 'OPEN' | 'WIN' | 'LOSS' | 'EMPATE' | 'REJECTED';
  pnl: number;
  error: string | null;
  openedAtBrokerMs: number;
  openedAtBrokerIso: string;
  expiresAtSec: number | null;
  expiresAtBrokerIso: string | null;
  expiresAtTime: string | null;
  closedAtBrokerIso: string | null;
}

export interface PublicStrategyState {
  status: StrategyRunStatus;
  currentlyAnalyzingAsset: string;
  marketType: 'OPEN' | 'OTC';
  analyzedAssetsCount: number;
  availableAssets: string[];
  timeframe: SupportedTimeframe;
  expiry: string;
  entryAmount: number;
  brokerTimeMs: number;
  brokerTimeIso: string;
  candlePeriodSec: number;
  candleStartMs: number;
  candleEndMs: number;
  executedTrades: ExecutedTradeRecord[];
  sessionResult: number;
  tradesCount: number;
  winsCount: number;
  consecutiveLosses: number;
  autoStoppedReason: string | null;
  balances: Record<AccountType, number>;
  error: string | null;
}

export interface ScannedAssetDefinition {
  name: string;
  symbol: string;
  activeId: number | string;
  isOtc: boolean;
  basePrice: number;
}

export const DEFAULT_SCANNED_ASSETS: ScannedAssetDefinition[] = [
  { name: 'EUR/USD', symbol: 'EURUSD', activeId: 1, isOtc: false, basePrice: 1.0852 },
  { name: 'GBP/USD', symbol: 'GBPUSD', activeId: 3, isOtc: false, basePrice: 1.2915 },
  { name: 'USD/JPY', symbol: 'USDJPY', activeId: 4, isOtc: false, basePrice: 154.35 },
  { name: 'EUR/JPY', symbol: 'EURJPY', activeId: 8, isOtc: false, basePrice: 167.45 },
  { name: 'AUD/USD', symbol: 'AUDUSD', activeId: 99, isOtc: false, basePrice: 0.6548 },
  { name: 'USD/CAD', symbol: 'USDCAD', activeId: 100, isOtc: false, basePrice: 1.3820 },
  { name: 'EUR/GBP', symbol: 'EURGBP', activeId: 2, isOtc: false, basePrice: 0.8405 },
  { name: 'BTC/USD', symbol: 'BTCUSD', activeId: 816, isOtc: false, basePrice: 94650.0 },
  { name: 'ETH/USD', symbol: 'ETHUSD', activeId: 818, isOtc: false, basePrice: 3420.0 },
  { name: 'EUR/USD (OTC)', symbol: 'EURUSD-OTC', activeId: 76, isOtc: true, basePrice: 1.0860 },
  { name: 'GBP/USD (OTC)', symbol: 'GBPUSD-OTC', activeId: 81, isOtc: true, basePrice: 1.2940 },
  { name: 'USD/JPY (OTC)', symbol: 'USDJPY-OTC', activeId: 78, isOtc: true, basePrice: 154.15 },
  { name: 'EUR/JPY (OTC)', symbol: 'EURJPY-OTC', activeId: 79, isOtc: true, basePrice: 167.10 },
  { name: 'AUD/CAD (OTC)', symbol: 'AUDCAD-OTC', activeId: 82, isOtc: true, basePrice: 0.8935 },
  { name: 'NZD/USD (OTC)', symbol: 'NZDUSD-OTC', activeId: 80, isOtc: true, basePrice: 0.5885 },
  { name: 'USD/CHF (OTC)', symbol: 'USDCHF-OTC', activeId: 77, isOtc: true, basePrice: 0.8970 },
];

export interface Candle {
  from: number;
  to: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface ZigZagPivot {
  index: number;
  from: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

export interface DonchianChannelResult {
  upper: number;
  lower: number;
  middle: number;
  width: number;
  widthPct: number;
}

export interface WilliamsFractal {
  index: number;
  from: number;
  price: number;
  kind: 'HIGH' | 'LOW';
}

export interface SupportResistanceZone {
  center: number;
  lower: number;
  upper: number;
  touches: number;
  kind: 'SUPPORT' | 'RESISTANCE' | 'BOTH';
  sources: Array<'ZIGZAG' | 'FRACTAL' | 'DONCHIAN'>;
  lastTouchIndex?: number;
}

export type EntryMode = 'REVERSAL' | 'PULLBACK' | 'WAITING_PULLBACK' | 'NENHUM';

export interface StrategySignal {
  valid: boolean;
  direction: 'CALL' | 'PUT' | 'NEUTRO';
  entryMode: EntryMode;
  reason: string;
  winRate: number;
  zoneLevel?: number;
  zoneLower?: number;
  zoneUpper?: number;
  zoneTolerance?: number;
  signalPrice?: number;
  confirmationCandleFrom?: number;
  confirmationCandleTo?: number;
  expectedOpenCandleFrom?: number;
  zonesCount: number;
}

function getPricePointSize(price: number): number {
  if (price >= 1000) return 0.1;
  if (price >= 10) return 0.001;
  return 0.00001;
}

/**
 * Internal ZigZag (depth=12, deviation=5, backstep=3)
 */
export function computeZigZag(
  candles: Candle[],
  depth = 12,
  deviation = 5,
  backstep = 3
): ZigZagPivot[] {
  const n = candles.length;
  if (n < depth) return [];

  const refPrice = candles[n - 1].close || 1;
  const deviationPrice = deviation * getPricePointSize(refPrice);

  const highMap = new Array<number>(n).fill(0);
  const lowMap = new Array<number>(n).fill(0);

  let lastLow = 0;
  let lastHigh = 0;

  for (let i = depth - 1; i < n; i++) {
    // Lowest low in lookback window
    let lowest = Infinity;
    for (let k = i - depth + 1; k <= i; k++) {
      if (candles[k].low < lowest) lowest = candles[k].low;
    }
    if (lowest === lastLow) {
      lowest = 0;
    } else {
      lastLow = lowest;
      if (candles[i].low - lowest > deviationPrice) {
        lowest = 0;
      } else {
        for (let back = 1; back <= backstep && i - back >= 0; back++) {
          const prev = lowMap[i - back];
          if (prev !== 0 && prev > lowest) {
            lowMap[i - back] = 0;
          }
        }
      }
    }
    lowMap[i] = candles[i].low === lowest ? lowest : 0;

    // Highest high in lookback window
    let highest = -Infinity;
    for (let k = i - depth + 1; k <= i; k++) {
      if (candles[k].high > highest) highest = candles[k].high;
    }
    if (highest === lastHigh) {
      highest = 0;
    } else {
      lastHigh = highest;
      if (highest - candles[i].high > deviationPrice) {
        highest = 0;
      } else {
        for (let back = 1; back <= backstep && i - back >= 0; back++) {
          const prev = highMap[i - back];
          if (prev !== 0 && prev < highest) {
            highMap[i - back] = 0;
          }
        }
      }
    }
    highMap[i] = candles[i].high === highest ? highest : 0;
  }

  // Build alternating pivot sequence
  const pivots: ZigZagPivot[] = [];
  for (let i = 0; i < n; i++) {
    const h = highMap[i];
    const l = lowMap[i];
    if (h === 0 && l === 0) continue;

    if (h > 0 && l === 0) {
      const last = pivots[pivots.length - 1];
      if (!last || last.kind === 'LOW') {
        pivots.push({ index: i, from: candles[i].from, price: h, kind: 'HIGH' });
      } else if (h >= last.price) {
        pivots[pivots.length - 1] = { index: i, from: candles[i].from, price: h, kind: 'HIGH' };
      }
    } else if (l > 0 && h === 0) {
      const last = pivots[pivots.length - 1];
      if (!last || last.kind === 'HIGH') {
        pivots.push({ index: i, from: candles[i].from, price: l, kind: 'LOW' });
      } else if (l <= last.price) {
        pivots[pivots.length - 1] = { index: i, from: candles[i].from, price: l, kind: 'LOW' };
      }
    } else if (h > 0 && l > 0) {
      const last = pivots[pivots.length - 1];
      if (!last) {
        pivots.push({ index: i, from: candles[i].from, price: h, kind: 'HIGH' });
      } else if (last.kind === 'LOW') {
        pivots.push({ index: i, from: candles[i].from, price: h, kind: 'HIGH' });
      } else {
        pivots.push({ index: i, from: candles[i].from, price: l, kind: 'LOW' });
      }
    }
  }

  return pivots;
}

/**
 * Internal Donchian Channel (period=20)
 */
export function computeDonchianChannel(
  candles: Candle[],
  period = 20,
  endIndex?: number
): DonchianChannelResult | null {
  const end = endIndex !== undefined ? endIndex : candles.length - 1;
  const start = end - period + 1;
  if (start < 0 || end >= candles.length) return null;

  let upper = -Infinity;
  let lower = Infinity;
  for (let k = start; k <= end; k++) {
    if (candles[k].high > upper) upper = candles[k].high;
    if (candles[k].low < lower) lower = candles[k].low;
  }
  const middle = (upper + lower) / 2;
  const width = Math.max(0, upper - lower);
  const widthPct = middle > 0 ? width / middle : 0;

  return { upper, lower, middle, width, widthPct };
}

/**
 * Internal Williams Fractals (period=5: 2 left, pivot, 2 right)
 */
export function computeWilliamsFractals(
  candles: Candle[],
  period = 5
): WilliamsFractal[] {
  const half = Math.max(1, Math.floor(period / 2));
  const fractals: WilliamsFractal[] = [];
  if (candles.length < half * 2 + 1) return fractals;

  for (let i = half; i < candles.length - half; i++) {
    let isHigh = true;
    let isLow = true;
    for (let offset = 1; offset <= half; offset++) {
      if (
        candles[i].high <= candles[i - offset].high ||
        candles[i].high <= candles[i + offset].high
      ) {
        isHigh = false;
      }
      if (
        candles[i].low >= candles[i - offset].low ||
        candles[i].low >= candles[i + offset].low
      ) {
        isLow = false;
      }
    }
    if (isHigh) {
      fractals.push({ index: i, from: candles[i].from, price: candles[i].high, kind: 'HIGH' });
    }
    if (isLow) {
      fractals.push({ index: i, from: candles[i].from, price: candles[i].low, kind: 'LOW' });
    }
  }

  return fractals;
}

interface RawVertex {
  barIndex: number;
  price: number;
  kind: 'HIGH' | 'LOW';
  source: 'ZIGZAG' | 'FRACTAL' | 'DONCHIAN';
}

export function buildSupportResistanceZones(
  candles: Candle[],
  upToExclusiveIndex?: number
): {
  zones: SupportResistanceZone[];
  donchian: DonchianChannelResult | null;
  pivots: ZigZagPivot[];
  fractals: WilliamsFractal[];
  zoneTolerance: number;
  avgRange: number;
} {
  const endIdx = upToExclusiveIndex !== undefined ? upToExclusiveIndex : candles.length - 1;
  const clampedEnd = Math.max(0, endIdx);
  // Keep only recent market structure (up to 60 closed bars) so old/outdated levels are discarded
  const windowStart = Math.max(0, clampedEnd - 60);
  const hist = candles.slice(windowStart, clampedEnd);

  const pivots = computeZigZag(hist, 12, 5, 3);
  const fractals = computeWilliamsFractals(hist, 5);
  const donchian = computeDonchianChannel(hist, 20);

  const rangeSample = hist.slice(-20);
  const avgRange =
    rangeSample.length > 0
      ? rangeSample.reduce((sum, c) => sum + Math.max(0, c.high - c.low), 0) / rangeSample.length
      : 0;
  const refPrice = hist.length > 0 ? hist[hist.length - 1].close : 1;
  // Tighter zone tolerance around real reaction levels (no wide anticipatory bands)
  const zoneTolerance = Math.max(avgRange * 0.35, refPrice * 0.00015);

  const vertices: RawVertex[] = [];
  for (const p of pivots) {
    vertices.push({ barIndex: p.index, price: p.price, kind: p.kind, source: 'ZIGZAG' });
  }
  for (const f of fractals) {
    vertices.push({ barIndex: f.index, price: f.price, kind: f.kind, source: 'FRACTAL' });
  }

  if (donchian && hist.length >= 20) {
    let hiBar = hist.length - 1;
    let loBar = hist.length - 1;
    for (let k = hist.length - 20; k < hist.length; k++) {
      if (hist[k].high === donchian.upper) hiBar = k;
      if (hist[k].low === donchian.lower) loBar = k;
    }
    vertices.push({ barIndex: hiBar, price: donchian.upper, kind: 'HIGH', source: 'DONCHIAN' });
    vertices.push({ barIndex: loBar, price: donchian.lower, kind: 'LOW', source: 'DONCHIAN' });
  }

  vertices.sort((a, b) => a.price - b.price);

  const clusters: Array<{
    prices: number[];
    barIndices: Set<number>;
    lastBarIndex: number;
    hasHigh: boolean;
    hasLow: boolean;
    sources: Set<'ZIGZAG' | 'FRACTAL' | 'DONCHIAN'>;
  }> = [];

  for (const v of vertices) {
    let matched = false;
    for (const cl of clusters) {
      const avg = cl.prices.reduce((a, b) => a + b, 0) / cl.prices.length;
      if (Math.abs(v.price - avg) <= zoneTolerance) {
        cl.prices.push(v.price);
        cl.barIndices.add(v.barIndex);
        if (v.barIndex > cl.lastBarIndex) cl.lastBarIndex = v.barIndex;
        if (v.kind === 'HIGH') cl.hasHigh = true;
        if (v.kind === 'LOW') cl.hasLow = true;
        cl.sources.add(v.source);
        matched = true;
        break;
      }
    }
    if (!matched) {
      clusters.push({
        prices: [v.price],
        barIndices: new Set([v.barIndex]),
        lastBarIndex: v.barIndex,
        hasHigh: v.kind === 'HIGH',
        hasLow: v.kind === 'LOW',
        sources: new Set([v.source]),
      });
    }
  }

  // Keep only zones with >= 2 distinct nearby vertices where at least one reaction is recent (last 45 bars)
  const minFreshBarIndex = Math.max(0, hist.length - 45);
  const zones: SupportResistanceZone[] = clusters
    .filter((cl) => cl.barIndices.size >= 2 && cl.lastBarIndex >= minFreshBarIndex)
    .map((cl) => {
      const center = cl.prices.reduce((a, b) => a + b, 0) / cl.prices.length;
      const minP = Math.min(...cl.prices);
      const maxP = Math.max(...cl.prices);
      const kind: 'SUPPORT' | 'RESISTANCE' | 'BOTH' =
        cl.hasHigh && cl.hasLow ? 'BOTH' : cl.hasLow ? 'SUPPORT' : 'RESISTANCE';
      return {
        center,
        lower: Math.min(minP, center - zoneTolerance * 0.18),
        upper: Math.max(maxP, center + zoneTolerance * 0.18),
        touches: cl.barIndices.size,
        kind,
        sources: Array.from(cl.sources),
        lastTouchIndex: cl.lastBarIndex,
      };
    });

  return { zones, donchian, pivots, fractals, zoneTolerance, avgRange };
}

function getCandleMetrics(c: Candle) {
  const body = Math.abs(c.close - c.open);
  const range = Math.max(1e-9, c.high - c.low);
  const upperWick = Math.max(0, c.high - Math.max(c.open, c.close));
  const lowerWick = Math.max(0, Math.min(c.open, c.close) - c.low);
  return { body, range, upperWick, lowerWick };
}

export function evaluateInternalStrategy(candles: Candle[], isOtc: boolean): StrategySignal {
  if (candles.length < 30) {
    return {
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: 'Histórico insuficiente para mapear zonas',
      winRate: 0,
      zonesCount: 0,
    };
  }

  const i = candles.length - 1;
  const curr = candles[i];
  const { zones, donchian, zoneTolerance, avgRange } = buildSupportResistanceZones(candles, i);

  // 1. Avoid very tight sideways ranges (Donchian 20 compression filter)
  if (!donchian || donchian.width <= 0 || donchian.widthPct < 0.0008 || (avgRange > 0 && donchian.width < avgRange * 2.2)) {
    return {
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: 'Lateralização muito apertada',
      winRate: 0,
      zonesCount: zones.length,
    };
  }

  if (zones.length === 0) {
    return {
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: 'Nenhuma zona com 2 ou mais vértices próximos identificada',
      winRate: 0,
      zonesCount: 0,
    };
  }

  const bodySample = candles.slice(Math.max(0, i - 10), i);
  const avgBody =
    bodySample.length > 0
      ? bodySample.reduce((sum, c) => sum + Math.abs(c.close - c.open), 0) / bodySample.length
      : Math.abs(curr.close - curr.open);
  const cm = getCandleMetrics(curr);

  // Rejection confirmation thresholds (stricter for OTC)
  const minWickRatio = isOtc ? 0.52 : 0.42;
  const minWickToBody = isOtc ? 1.6 : 1.1;

  // 2. MODE 2 — Breakout + Pullback confirmation over recent closed bars [i - 5 .. i - 1]
  //    Price MUST return into the broken zone (strict touch, no premature pullback) and reject cleanly.
  const breakoutLookbackStart = Math.max(20, i - 5);
  for (let b = i - 1; b >= breakoutLookbackStart; b--) {
    const brk = candles[b];
    const bm = getCandleMetrics(brk);
    const isStrongCandle = bm.body >= avgBody * 1.35 && bm.body / bm.range >= 0.55;
    if (!isStrongCandle) continue;

    for (const zone of zones) {
      // Bullish breakout above resistance -> wait for pullback retest as support (CALL on next candle open)
      const brokeUp =
        brk.close > zone.upper + zoneTolerance * 0.25 &&
        brk.open <= zone.upper + zoneTolerance * 0.15;
      if (brokeUp) {
        const retestedZone =
          curr.low <= zone.upper + zoneTolerance * 0.10 &&
          curr.low >= zone.lower - zoneTolerance * 0.5;
        const heldAbove = curr.close >= zone.center;
        const pbWickMin = isOtc ? 0.45 : 0.30;
        const rejectedUp =
          cm.lowerWick / cm.range >= pbWickMin &&
          (isOtc
            ? curr.close > curr.open && (curr.close - curr.low) / cm.range >= 0.62
            : curr.close >= curr.open || cm.lowerWick >= cm.body * 1.0);
        if (retestedZone && heldAbove && rejectedUp) {
          return {
            valid: true,
            direction: 'CALL',
            entryMode: 'PULLBACK',
            reason: `CALL por confirmação após rompimento e reteste (${zone.touches} vértices)`,
            winRate: 74,
            zoneLevel: zone.center,
            zoneLower: zone.lower,
            zoneUpper: zone.upper,
            zoneTolerance,
            signalPrice: curr.close,
            confirmationCandleFrom: curr.from,
            confirmationCandleTo: curr.to,
            expectedOpenCandleFrom: curr.to,
            zonesCount: zones.length,
          };
        }
      }

      // Bearish breakout below support -> wait for pullback retest as resistance (PUT on next candle open)
      const brokeDown =
        brk.close < zone.lower - zoneTolerance * 0.25 &&
        brk.open >= zone.lower - zoneTolerance * 0.15;
      if (brokeDown) {
        const retestedZone =
          curr.high >= zone.lower - zoneTolerance * 0.10 &&
          curr.high <= zone.upper + zoneTolerance * 0.5;
        const heldBelow = curr.close <= zone.center;
        const pbWickMin = isOtc ? 0.45 : 0.30;
        const rejectedDown =
          cm.upperWick / cm.range >= pbWickMin &&
          (isOtc
            ? curr.close < curr.open && (curr.high - curr.close) / cm.range >= 0.62
            : curr.close <= curr.open || cm.upperWick >= cm.body * 1.0);
        if (retestedZone && heldBelow && rejectedDown) {
          return {
            valid: true,
            direction: 'PUT',
            entryMode: 'PULLBACK',
            reason: `PUT por confirmação após rompimento e reteste (${zone.touches} vértices)`,
            winRate: 74,
            zoneLevel: zone.center,
            zoneLower: zone.lower,
            zoneUpper: zone.upper,
            zoneTolerance,
            signalPrice: curr.close,
            confirmationCandleFrom: curr.from,
            confirmationCandleTo: curr.to,
            expectedOpenCandleFrom: curr.to,
            zonesCount: zones.length,
          };
        }
      }
    }
  }

  // 3. Detect fresh strong breakout on confirmation candle -> wait for Pullback (NEVER enter on breakout!)
  const isCurrStrong = cm.body >= avgBody * 1.35 && cm.body / cm.range >= 0.55;
  if (isCurrStrong) {
    for (const zone of zones) {
      const freshBreakUp =
        curr.close > zone.upper + zoneTolerance * 0.25 &&
        curr.open <= zone.upper + zoneTolerance * 0.15;
      const freshBreakDown =
        curr.close < zone.lower - zoneTolerance * 0.25 &&
        curr.open >= zone.lower - zoneTolerance * 0.15;
      if (freshBreakUp || freshBreakDown) {
        return {
          valid: false,
          direction: 'NEUTRO',
          entryMode: 'WAITING_PULLBACK',
          reason: 'Rompimento de força detetado; aguardando reteste confirmado',
          winRate: 0,
          zoneLevel: zone.center,
          zoneLower: zone.lower,
          zoneUpper: zone.upper,
          zoneTolerance,
          zonesCount: zones.length,
        };
      }
    }
  }

  // 4. MODE 1 — Reversal on confirmed wick rejection INSIDE the actual S/R zone (no premature proximity entries)
  let bestReversal: StrategySignal | null = null;
  let bestTouches = 0;
  let bestLastTouch = -1;
  for (const zone of zones) {
    // Support rejection -> price MUST actually reach zone.upper or lower (zero anticipatory buffer!)
    if (zone.kind === 'SUPPORT' || zone.kind === 'BOTH') {
      const touchedSupport =
        curr.low <= zone.upper &&
        curr.low >= zone.lower - zoneTolerance * 1.5;
      const lowerWickRatio = cm.lowerWick / cm.range;
      const closedAboveZone = isOtc
        ? curr.close > zone.center &&
          (curr.close > curr.open || (curr.close - curr.low) / cm.range >= 0.65)
        : curr.close >= zone.center;
      const strongLowerWick =
        lowerWickRatio >= minWickRatio && cm.lowerWick >= Math.max(cm.body * minWickToBody, avgRange * 0.22);

      if (touchedSupport && closedAboveZone && strongLowerWick) {
        const candidate: StrategySignal = {
          valid: true,
          direction: 'CALL',
          entryMode: 'REVERSAL',
          reason: `CALL por rejeição confirmada em nível de preço (${zone.touches} vértices)`,
          winRate: isOtc ? 72 : 70,
          zoneLevel: zone.center,
          zoneLower: zone.lower,
          zoneUpper: zone.upper,
          zoneTolerance,
          signalPrice: curr.close,
          confirmationCandleFrom: curr.from,
          confirmationCandleTo: curr.to,
          expectedOpenCandleFrom: curr.to,
          zonesCount: zones.length,
        };
        const zLast = zone.lastTouchIndex ?? -1;
        if (!bestReversal || zone.touches > bestTouches || (zone.touches === bestTouches && zLast > bestLastTouch)) {
          bestReversal = candidate;
          bestTouches = zone.touches;
          bestLastTouch = zLast;
        }
      }
    }

    // Resistance rejection -> price MUST actually reach zone.lower or higher (zero anticipatory buffer!)
    if (zone.kind === 'RESISTANCE' || zone.kind === 'BOTH') {
      const touchedResistance =
        curr.high >= zone.lower &&
        curr.high <= zone.upper + zoneTolerance * 1.5;
      const upperWickRatio = cm.upperWick / cm.range;
      const closedBelowZone = isOtc
        ? curr.close < zone.center &&
          (curr.close < curr.open || (curr.high - curr.close) / cm.range >= 0.65)
        : curr.close <= zone.center;
      const strongUpperWick =
        upperWickRatio >= minWickRatio && cm.upperWick >= Math.max(cm.body * minWickToBody, avgRange * 0.22);

      if (touchedResistance && closedBelowZone && strongUpperWick) {
        const candidate: StrategySignal = {
          valid: true,
          direction: 'PUT',
          entryMode: 'REVERSAL',
          reason: `PUT por rejeição confirmada em nível de preço (${zone.touches} vértices)`,
          winRate: isOtc ? 72 : 70,
          zoneLevel: zone.center,
          zoneLower: zone.lower,
          zoneUpper: zone.upper,
          zoneTolerance,
          signalPrice: curr.close,
          confirmationCandleFrom: curr.from,
          confirmationCandleTo: curr.to,
          expectedOpenCandleFrom: curr.to,
          zonesCount: zones.length,
        };
        const zLast = zone.lastTouchIndex ?? -1;
        if (!bestReversal || zone.touches > bestTouches || (zone.touches === bestTouches && zLast > bestLastTouch)) {
          bestReversal = candidate;
          bestTouches = zone.touches;
          bestLastTouch = zLast;
        }
      }
    }
  }

  if (bestReversal) {
    return bestReversal;
  }

  return {
    valid: false,
    direction: 'NEUTRO',
    entryMode: 'NENHUM',
    reason: isOtc
      ? 'Aguardando confirmação forte de rejeição em zona de preço'
      : 'Sem rejeição ou Pullback confirmado em zona relevante',
    winRate: 0,
    zonesCount: zones.length,
  };
}

export interface BlitzMoneyReading {
  period: number;
  value: number;
  highBound: number;
  lowBound: number;
  upperOuter: number;
  lowerOuter: number;
  upperInner1: number;
  lowerInner1: number;
  upperInner2: number;
  lowerInner2: number;
  inUpperZone: boolean;
  inLowerZone: boolean;
  hitUpperOuter: boolean;
  hitLowerOuter: boolean;
}

export interface BollingerBandsReading {
  period: number;
  stdDev: number;
  upper: number;
  middle: number;
  lower: number;
  width: number;
  widthPct: number;
  slopePerBar: number;
  normalizedSlope3: number;
}

export interface RsiReading {
  period: number;
  value: number;
}

export type BlitzEvaluationState =
  | 'INCOMPATIBLE_CONFIG'
  | 'INSUFFICIENT_DATA'
  | 'MARKET_BLOCKED'
  | 'NEUTRAL'
  | 'WAITING_BLITZ'
  | 'WAITING_BOLLINGER'
  | 'CONFIRMED'
  | 'CANCELLED_PULLBACK'
  | 'CANCELLED_LATE_ENTRY'
  | 'STALE_SIGNAL_IGNORED';

export interface BlitzMovementState {
  direction: 'CALL' | 'PUT';
  touchedBollinger: boolean;
  touchedBlitz: boolean;
  startedAtCandleFrom: number;
  lastUpdatedCandleFrom: number;
  anchorPrice: number;
  bandLevel: number;
}

export interface BlitzMarketContext {
  allowed: boolean;
  reason: string;
  avgBody: number;
  avgRange: number;
  alternations: number;
  maxConsecutiveSameDir: number;
  bbSlopeNormalized: number;
  upperWickRatio: number;
  lowerWickRatio: number;
  bodyRatio: number;
}

export interface BlitzEvaluationResult extends StrategySignal {
  state: BlitzEvaluationState;
  indicators: {
    blitzMoney: BlitzMoneyReading | null;
    bollinger: BollingerBandsReading | null;
    rsi: RsiReading | null;
  };
  market: BlitzMarketContext | null;
  touchedBollingerLower: boolean;
  touchedBollingerUpper: boolean;
  blitzLowerZone: boolean;
  blitzUpperZone: boolean;
  pendingMovement: BlitzMovementState | null;
}

/**
 * Blitz Money internal oscillator (5, 10, -10, 9, -9, 9, -9).
 * Maps price position within the 5-bar envelope strictly onto [-10, +10].
 * Upper purple zone (PUT): value >= 9 (inner 9, outer 10).
 * Lower purple zone (CALL): value <= -9 (inner -9, outer -10).
 */
export function computeBlitzMoney(
  candles: Candle[],
  params = GUANY_BLITZ_INDICATORS.blitzMoney,
  endIndex?: number
): BlitzMoneyReading | null {
  const end = endIndex !== undefined ? endIndex : candles.length - 1;
  const start = end - params.period + 1;
  if (start < 0 || end >= candles.length) return null;

  let hh = -Infinity;
  let ll = Infinity;
  for (let k = start; k <= end; k++) {
    if (candles[k].high > hh) hh = candles[k].high;
    if (candles[k].low < ll) ll = candles[k].low;
  }

  const span = hh - ll;
  const currClose = candles[end].close;
  let value = 0;
  if (span > 0) {
    const mid = (hh + ll) / 2;
    const half = span / 2;
    value = Math.max(-10, Math.min(10, ((currClose - mid) / half) * params.upperOuter));
  }

  return {
    period: params.period,
    value,
    highBound: hh,
    lowBound: ll,
    upperOuter: params.upperOuter,
    lowerOuter: params.lowerOuter,
    upperInner1: params.upperInner1,
    lowerInner1: params.lowerInner1,
    upperInner2: params.upperInner2,
    lowerInner2: params.lowerInner2,
    inUpperZone: value >= params.upperInner1 - 1e-6,
    inLowerZone: value <= params.lowerInner1 + 1e-6,
    hitUpperOuter: value >= params.upperOuter - 0.05,
    hitLowerOuter: value <= params.lowerOuter + 0.05,
  };
}

/**
 * Bollinger Bands internal indicator (period=6, stdDev=2).
 */
export function computeBollingerBands(
  candles: Candle[],
  period: number = GUANY_BLITZ_INDICATORS.bollinger.period,
  stdDev: number = GUANY_BLITZ_INDICATORS.bollinger.stdDev,
  endIndex?: number
): BollingerBandsReading | null {
  const end = endIndex !== undefined ? endIndex : candles.length - 1;
  const start = end - period + 1;
  if (start < 0 || end >= candles.length) return null;

  let sum = 0;
  for (let k = start; k <= end; k++) {
    sum += candles[k].close;
  }
  const middle = sum / period;

  let sqSum = 0;
  for (let k = start; k <= end; k++) {
    const diff = candles[k].close - middle;
    sqSum += diff * diff;
  }
  const sd = Math.sqrt(sqSum / period);
  const upper = middle + stdDev * sd;
  const lower = middle - stdDev * sd;
  const width = Math.max(0, upper - lower);
  const widthPct = middle > 0 ? width / middle : 0;

  let slopePerBar = 0;
  if (end - 1 >= period - 1) {
    let prevSum = 0;
    for (let k = end - period; k <= end - 1; k++) {
      prevSum += candles[k].close;
    }
    slopePerBar = middle - prevSum / period;
  }

  let normalizedSlope3 = 0;
  const refIdx = end - 3;
  if (refIdx >= period - 1 && width > 0) {
    let refSum = 0;
    for (let k = refIdx - period + 1; k <= refIdx; k++) {
      refSum += candles[k].close;
    }
    const refMiddle = refSum / period;
    normalizedSlope3 = (middle - refMiddle) / width;
  } else if (width > 0) {
    normalizedSlope3 = slopePerBar / width;
  }

  return {
    period,
    stdDev,
    upper,
    middle,
    lower,
    width,
    widthPct,
    slopePerBar,
    normalizedSlope3,
  };
}

/**
 * RSI internal optional indicator (period=2).
 * Never used as a mandatory entry requirement for GUANY BLITZ.
 */
export function computeRsi(
  candles: Candle[],
  period: number = GUANY_BLITZ_INDICATORS.rsi.period,
  endIndex?: number
): RsiReading | null {
  const end = endIndex !== undefined ? endIndex : candles.length - 1;
  if (end < period || end >= candles.length) return null;

  let gainSum = 0;
  let lossSum = 0;
  for (let k = 1; k <= period; k++) {
    const delta = candles[k].close - candles[k - 1].close;
    if (delta >= 0) gainSum += delta;
    else lossSum += -delta;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  for (let k = period + 1; k <= end; k++) {
    const delta = candles[k].close - candles[k - 1].close;
    const gain = delta >= 0 ? delta : 0;
    const loss = delta < 0 ? -delta : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  let value = 50;
  if (avgLoss === 0) {
    value = avgGain === 0 ? 50 : 100;
  } else {
    const rs = avgGain / avgLoss;
    value = 100 - 100 / (1 + rs);
  }

  return { period, value };
}

/**
 * Evaluates lateral market suitability for GUANY BLITZ – 10 SECONDS:
 * - Band slope & width behavior
 * - Candle body sizes (reject excessively small candles)
 * - Wick lengths
 * - Alternation between up and down moves
 * - Absence of strong continuous directional moves / impulses
 */
export function analyzeBlitzMarketContext(
  candles: Candle[],
  bb: BollingerBandsReading
): BlitzMarketContext {
  const i = candles.length - 1;
  const curr = candles[i];
  const cm = getCandleMetrics(curr);
  const sampleStart = Math.max(0, i - 10);
  const sample = candles.slice(sampleStart, i);

  const avgBody =
    sample.length > 0
      ? sample.reduce((s, c) => s + Math.abs(c.close - c.open), 0) / sample.length
      : cm.body;
  const avgRange =
    sample.length > 0
      ? sample.reduce((s, c) => s + Math.max(0, c.high - c.low), 0) / sample.length
      : cm.range;

  const refPrice = curr.close > 0 ? curr.close : 1;
  const upperWickRatio = cm.upperWick / cm.range;
  const lowerWickRatio = cm.lowerWick / cm.range;
  const bodyRatio = cm.body / cm.range;
  const bbSlopeNormalized = Math.abs(bb.normalizedSlope3);

  // Measure alternation & consecutive same-direction runs over prior candles
  const dirWindow = candles.slice(Math.max(0, i - 7), i);
  let alternations = 0;
  let prevDir = 0;
  let maxConsecutiveSameDir = 0;
  let curRun = 0;
  let runDir = 0;

  for (const c of dirWindow) {
    const dir = c.close > c.open ? 1 : c.close < c.open ? -1 : 0;
    if (dir === 0) continue;
    if (prevDir !== 0 && dir !== prevDir) {
      alternations++;
    }
    prevDir = dir;
    if (dir === runDir) {
      curRun++;
    } else {
      runDir = dir;
      curRun = 1;
    }
    if (curRun > maxConsecutiveSameDir) maxConsecutiveSameDir = curRun;
  }

  // Also check if current candle extends an existing one-way run
  const currDir = curr.close > curr.open ? 1 : curr.close < curr.open ? -1 : 0;
  const extendedRun = currDir !== 0 && currDir === runDir ? curRun + 1 : curRun;
  const peakRun = Math.max(maxConsecutiveSameDir, extendedRun);

  // 1. Stuck / compressed market (scaled cleanly for S5 volatility)
  if (bb.width <= 0 || bb.widthPct < 0.00004 || (avgRange > 0 && bb.width < avgRange * 0.55)) {
    return {
      allowed: false,
      reason: 'Mercado demasiado travado para reversão',
      avgBody,
      avgRange,
      alternations,
      maxConsecutiveSameDir: peakRun,
      bbSlopeNormalized,
      upperWickRatio,
      lowerWickRatio,
      bodyRatio,
    };
  }

  // 2. Excessively small candle bodies (dead volatility)
  const minAbsBody = refPrice * 0.000008;
  if (avgBody < minAbsBody || (avgRange > 0 && cm.range < avgRange * 0.12 && cm.body < avgBody * 0.12)) {
    return {
      allowed: false,
      reason: 'Velas excessivamente pequenas para operar',
      avgBody,
      avgRange,
      alternations,
      maxConsecutiveSameDir: peakRun,
      bbSlopeNormalized,
      upperWickRatio,
      lowerWickRatio,
      bodyRatio,
    };
  }

  // 3. Strong continuous directional moves / steep band slope (no lateral alternation)
  if (maxConsecutiveSameDir >= 4 && alternations <= 1) {
    return {
      allowed: false,
      reason: 'Movimento forte e contínuo numa única direção',
      avgBody,
      avgRange,
      alternations,
      maxConsecutiveSameDir: peakRun,
      bbSlopeNormalized,
      upperWickRatio,
      lowerWickRatio,
      bodyRatio,
    };
  }

  if (bbSlopeNormalized > 0.60 && maxConsecutiveSameDir >= 4) {
    return {
      allowed: false,
      reason: 'Tendência direcional forte identificada',
      avgBody,
      avgRange,
      alternations,
      maxConsecutiveSameDir: peakRun,
      bbSlopeNormalized,
      upperWickRatio,
      lowerWickRatio,
      bodyRatio,
    };
  }

  // 4. Impulsive runaway candle extending a directional streak without rejection wick
  const oppositeWickRatio = currDir === 1 ? upperWickRatio : lowerWickRatio;
  if (
    maxConsecutiveSameDir >= 4 &&
    avgBody > 0 &&
    cm.body >= avgBody * 3.0 &&
    oppositeWickRatio < 0.08
  ) {
    return {
      allowed: false,
      reason: 'Impulso direcional forte sem retração',
      avgBody,
      avgRange,
      alternations,
      maxConsecutiveSameDir: peakRun,
      bbSlopeNormalized,
      upperWickRatio,
      lowerWickRatio,
      bodyRatio,
    };
  }

  return {
    allowed: true,
    reason: 'Condição lateral adequada',
    avgBody,
    avgRange,
    alternations,
    maxConsecutiveSameDir: peakRun,
    bbSlopeNormalized,
    upperWickRatio,
    lowerWickRatio,
    bodyRatio,
  };
}

/**
 * GUANY BLITZ – 10 SECONDS complete internal operational rules.
 * - Fixed timeframe: S5 (5-second candles).
 * - Fixed expiration: 10 seconds.
 * - Strictly authorized ONLY for exact S5 + 10 seconds.
 * - Blitz Money (5, 10, -10, 9, -9, 9, -9) + Bollinger Bands (6, 2) + optional RSI (2).
 * - Does NOT emit strategy or indicator names in public `reason` strings.
 */
export function evaluateGuanyBlitz10s(
  candles: Candle[],
  _isOtc: boolean,
  timeframe: SupportedTimeframe,
  expiry: string,
  previousPending: BlitzMovementState | null = null
): BlitzEvaluationResult {
  if (!isGuanyBlitzAuthorized(timeframe, expiry)) {
    return {
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: 'Configuração incompatível com os requisitos fixos (requer S5 + 10 segundos)',
      winRate: 0,
      zonesCount: 0,
      state: 'INCOMPATIBLE_CONFIG',
      indicators: { blitzMoney: null, bollinger: null, rsi: null },
      market: null,
      touchedBollingerLower: false,
      touchedBollingerUpper: false,
      blitzLowerZone: false,
      blitzUpperZone: false,
      pendingMovement: null,
    };
  }

  const minBars = Math.max(
    GUANY_BLITZ_INDICATORS.bollinger.period + 2,
    GUANY_BLITZ_INDICATORS.blitzMoney.period + 2
  );
  if (candles.length < minBars) {
    return {
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: 'Histórico S5 insuficiente',
      winRate: 0,
      zonesCount: 0,
      state: 'INSUFFICIENT_DATA',
      indicators: { blitzMoney: null, bollinger: null, rsi: null },
      market: null,
      touchedBollingerLower: false,
      touchedBollingerUpper: false,
      blitzLowerZone: false,
      blitzUpperZone: false,
      pendingMovement: null,
    };
  }

  const blitzMoney = computeBlitzMoney(candles, GUANY_BLITZ_INDICATORS.blitzMoney);
  const bollinger = computeBollingerBands(
    candles,
    GUANY_BLITZ_INDICATORS.bollinger.period,
    GUANY_BLITZ_INDICATORS.bollinger.stdDev
  );
  // RSI (2) is strictly optional and NEVER blocks CALL or PUT entries
  const rsi = computeRsi(candles, GUANY_BLITZ_INDICATORS.rsi.period);

  if (!blitzMoney || !bollinger) {
    return {
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: 'Aguardando formação completa das velas S5',
      winRate: 0,
      zonesCount: 0,
      state: 'INSUFFICIENT_DATA',
      indicators: { blitzMoney, bollinger, rsi },
      market: null,
      touchedBollingerLower: false,
      touchedBollingerUpper: false,
      blitzLowerZone: false,
      blitzUpperZone: false,
      pendingMovement: null,
    };
  }

  const curr = candles[candles.length - 1];
  const market = analyzeBlitzMarketContext(candles, bollinger);

  const touchedBollingerLower = curr.low <= bollinger.lower;
  const touchedBollingerUpper = curr.high >= bollinger.upper;
  const blitzLowerZone = blitzMoney.inLowerZone;
  const blitzUpperZone = blitzMoney.inUpperZone;

  const zoneBuffer = bollinger.width * 0.25;
  const stillInCallZone =
    curr.close <= bollinger.lower + zoneBuffer && curr.close < bollinger.middle;
  const stillInPutZone =
    curr.close >= bollinger.upper - zoneBuffer && curr.close > bollinger.middle;

  const baseResult = {
    indicators: { blitzMoney, bollinger, rsi },
    market,
    touchedBollingerLower,
    touchedBollingerUpper,
    blitzLowerZone,
    blitzUpperZone,
  };

  if (!market.allowed) {
    return {
      ...baseResult,
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: market.reason,
      winRate: 0,
      zonesCount: 0,
      state: 'MARKET_BLOCKED',
      pendingMovement: null,
    };
  }

  // Validate prior pending movement freshness & pullback cancellation
  let activePending: BlitzMovementState | null = previousPending;
  if (activePending) {
    const candleAgeSec = curr.from - activePending.startedAtCandleFrom;
    const isStale = candleAgeSec > GUANY_BLITZ_10S_PROFILE.fixedTimeframeSec;
    if (isStale) {
      // Old signal cannot confirm a new movement
      const hasSingleNewTouch =
        (touchedBollingerLower && !blitzLowerZone) ||
        (blitzLowerZone && !touchedBollingerLower) ||
        (touchedBollingerUpper && !blitzUpperZone) ||
        (blitzUpperZone && !touchedBollingerUpper);
      const hasFullNewConfluence =
        (touchedBollingerLower && blitzLowerZone) ||
        (touchedBollingerUpper && blitzUpperZone);

      if (!hasFullNewConfluence) {
        if (hasSingleNewTouch) {
          const nextPending: BlitzMovementState = touchedBollingerLower
            ? {
                direction: 'CALL',
                touchedBollinger: true,
                touchedBlitz: false,
                startedAtCandleFrom: curr.from,
                lastUpdatedCandleFrom: curr.from,
                anchorPrice: curr.low,
                bandLevel: bollinger.lower,
              }
            : blitzLowerZone
              ? {
                  direction: 'CALL',
                  touchedBollinger: false,
                  touchedBlitz: true,
                  startedAtCandleFrom: curr.from,
                  lastUpdatedCandleFrom: curr.from,
                  anchorPrice: curr.low,
                  bandLevel: bollinger.lower,
                }
              : touchedBollingerUpper
                ? {
                    direction: 'PUT',
                    touchedBollinger: true,
                    touchedBlitz: false,
                    startedAtCandleFrom: curr.from,
                    lastUpdatedCandleFrom: curr.from,
                    anchorPrice: curr.high,
                    bandLevel: bollinger.upper,
                  }
                : {
                    direction: 'PUT',
                    touchedBollinger: false,
                    touchedBlitz: true,
                    startedAtCandleFrom: curr.from,
                    lastUpdatedCandleFrom: curr.from,
                    anchorPrice: curr.high,
                    bandLevel: bollinger.upper,
                  };
          return {
            ...baseResult,
            valid: false,
            direction: 'NEUTRO',
            entryMode: 'NENHUM',
            reason: 'Sinal antigo descartado; aguardando confirmação do novo movimento',
            winRate: 0,
            zonesCount: 0,
            state: 'STALE_SIGNAL_IGNORED',
            pendingMovement: nextPending,
          };
        }
        return {
          ...baseResult,
          valid: false,
          direction: 'NEUTRO',
          entryMode: 'NENHUM',
          reason: 'Sinal antigo descartado; movimento expirado',
          winRate: 0,
          zonesCount: 0,
          state: 'STALE_SIGNAL_IGNORED',
          pendingMovement: null,
        };
      }
      activePending = null;
    } else if (
      (activePending.direction === 'CALL' && !stillInCallZone) ||
      (activePending.direction === 'PUT' && !stillInPutZone)
    ) {
      // Price retreated before completing both touches -> cancel opportunity
      return {
        ...baseResult,
        valid: false,
        direction: 'NEUTRO',
        entryMode: 'NENHUM',
        reason: 'Oportunidade cancelada por recuo do preço antes da confirmação',
        winRate: 0,
        zonesCount: 0,
        state: 'CANCELLED_PULLBACK',
        pendingMovement: null,
      };
    }
  }

  // Simultaneous CALL confluence check (both events in same movement)
  const callSameMovement =
    (touchedBollingerLower && blitzLowerZone) ||
    (activePending?.direction === 'CALL' &&
      ((activePending.touchedBollinger && blitzLowerZone) ||
        (activePending.touchedBlitz && touchedBollingerLower)));

  if (callSameMovement) {
    if (!stillInCallZone) {
      return {
        ...baseResult,
        valid: false,
        direction: 'NEUTRO',
        entryMode: 'NENHUM',
        reason: 'Entrada atrasada bloqueada; preço abandonou a zona inferior',
        winRate: 0,
        zonesCount: 0,
        state: 'CANCELLED_LATE_ENTRY',
        pendingMovement: null,
      };
    }
    return {
      ...baseResult,
      valid: true,
      direction: 'CALL',
      entryMode: 'REVERSAL',
      reason: 'Reversão de compra confirmada na zona inferior',
      winRate: 76,
      zoneLevel: bollinger.lower,
      zonesCount: 1,
      state: 'CONFIRMED',
      pendingMovement: null,
    };
  }

  // Simultaneous PUT confluence check (both events in same movement)
  const putSameMovement =
    (touchedBollingerUpper && blitzUpperZone) ||
    (activePending?.direction === 'PUT' &&
      ((activePending.touchedBollinger && blitzUpperZone) ||
        (activePending.touchedBlitz && touchedBollingerUpper)));

  if (putSameMovement) {
    if (!stillInPutZone) {
      return {
        ...baseResult,
        valid: false,
        direction: 'NEUTRO',
        entryMode: 'NENHUM',
        reason: 'Entrada atrasada bloqueada; preço abandonou a zona superior',
        winRate: 0,
        zonesCount: 0,
        state: 'CANCELLED_LATE_ENTRY',
        pendingMovement: null,
      };
    }
    return {
      ...baseResult,
      valid: true,
      direction: 'PUT',
      entryMode: 'REVERSAL',
      reason: 'Reversão de venda confirmada na zona superior',
      winRate: 76,
      zoneLevel: bollinger.upper,
      zonesCount: 1,
      state: 'CONFIRMED',
      pendingMovement: null,
    };
  }

  // Single touch only -> wait (never execute partial confluence)
  if (touchedBollingerLower && !blitzLowerZone) {
    if (!stillInCallZone) {
      return {
        ...baseResult,
        valid: false,
        direction: 'NEUTRO',
        entryMode: 'NENHUM',
        reason: 'Oportunidade cancelada; preço deixou a zona inferior',
        winRate: 0,
        zonesCount: 0,
        state: 'CANCELLED_LATE_ENTRY',
        pendingMovement: null,
      };
    }
    return {
      ...baseResult,
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: 'Aguardando confirmação completa na zona inferior',
      winRate: 0,
      zonesCount: 0,
      state: 'WAITING_BLITZ',
      pendingMovement: {
        direction: 'CALL',
        touchedBollinger: true,
        touchedBlitz: false,
        startedAtCandleFrom:
          activePending?.direction === 'CALL' && activePending.touchedBollinger
            ? activePending.startedAtCandleFrom
            : curr.from,
        lastUpdatedCandleFrom: curr.from,
        anchorPrice: curr.low,
        bandLevel: bollinger.lower,
      },
    };
  }

  if (blitzLowerZone && !touchedBollingerLower) {
    return {
      ...baseResult,
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: 'Aguardando confirmação completa na zona inferior',
      winRate: 0,
      zonesCount: 0,
      state: 'WAITING_BOLLINGER',
      pendingMovement: {
        direction: 'CALL',
        touchedBollinger: false,
        touchedBlitz: true,
        startedAtCandleFrom:
          activePending?.direction === 'CALL' && activePending.touchedBlitz
            ? activePending.startedAtCandleFrom
            : curr.from,
        lastUpdatedCandleFrom: curr.from,
        anchorPrice: curr.low,
        bandLevel: bollinger.lower,
      },
    };
  }

  if (touchedBollingerUpper && !blitzUpperZone) {
    if (!stillInPutZone) {
      return {
        ...baseResult,
        valid: false,
        direction: 'NEUTRO',
        entryMode: 'NENHUM',
        reason: 'Oportunidade cancelada; preço deixou a zona superior',
        winRate: 0,
        zonesCount: 0,
        state: 'CANCELLED_LATE_ENTRY',
        pendingMovement: null,
      };
    }
    return {
      ...baseResult,
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: 'Aguardando confirmação completa na zona superior',
      winRate: 0,
      zonesCount: 0,
      state: 'WAITING_BLITZ',
      pendingMovement: {
        direction: 'PUT',
        touchedBollinger: true,
        touchedBlitz: false,
        startedAtCandleFrom:
          activePending?.direction === 'PUT' && activePending.touchedBollinger
            ? activePending.startedAtCandleFrom
            : curr.from,
        lastUpdatedCandleFrom: curr.from,
        anchorPrice: curr.high,
        bandLevel: bollinger.upper,
      },
    };
  }

  if (blitzUpperZone && !touchedBollingerUpper) {
    return {
      ...baseResult,
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: 'Aguardando confirmação completa na zona superior',
      winRate: 0,
      zonesCount: 0,
      state: 'WAITING_BOLLINGER',
      pendingMovement: {
        direction: 'PUT',
        touchedBollinger: false,
        touchedBlitz: true,
        startedAtCandleFrom:
          activePending?.direction === 'PUT' && activePending.touchedBlitz
            ? activePending.startedAtCandleFrom
            : curr.from,
        lastUpdatedCandleFrom: curr.from,
        anchorPrice: curr.high,
        bandLevel: bollinger.upper,
      },
    };
  }

  return {
    ...baseResult,
    valid: false,
    direction: 'NEUTRO',
    entryMode: 'NENHUM',
    reason: 'Aguardando zona de reversão',
    winRate: 0,
    zonesCount: 0,
    state: 'NEUTRAL',
    pendingMovement: null,
  };
}

/**
 * Internal strategy dispatcher: selects ONLY strategies compatible with the
 * exact user timeframe and expiration. Never adapts GUANY BLITZ to other timeframes.
 */
export function evaluateStrategyForSelection(
  candles: Candle[],
  isOtc: boolean,
  timeframe: SupportedTimeframe,
  expiry: string,
  previousBlitzPending: BlitzMovementState | null = null
): {
  selectedStrategy: InternalStrategyId | null;
  compatibleStrategies: InternalStrategyId[];
  signal: StrategySignal;
  blitzPendingMovement?: BlitzMovementState | null;
} {
  const compatibleStrategies = getCompatibleInternalStrategies(timeframe, expiry);

  if (compatibleStrategies.includes('GUANY_BLITZ_10S')) {
    const res = evaluateGuanyBlitz10s(
      candles,
      isOtc,
      timeframe,
      expiry,
      previousBlitzPending
    );
    return {
      selectedStrategy: 'GUANY_BLITZ_10S',
      compatibleStrategies,
      signal: res,
      blitzPendingMovement: res.pendingMovement,
    };
  }

  if (compatibleStrategies.includes('SUPPORT_RESISTANCE')) {
    return {
      selectedStrategy: 'SUPPORT_RESISTANCE',
      compatibleStrategies,
      signal: evaluateInternalStrategy(candles, isOtc),
    };
  }

  return {
    selectedStrategy: null,
    compatibleStrategies,
    signal: {
      valid: false,
      direction: 'NEUTRO',
      entryMode: 'NENHUM',
      reason: 'Nenhuma estratégia interna compatível com a combinação de timeframe e expiração selecionada',
      winRate: 0,
      zonesCount: 0,
    },
  };
}

export function generateSeedCandles(
  basePrice: number,
  count = 80,
  stepSec = 60,
  isOtc = false,
  trend = 0,
  nowMs = Date.now()
): Candle[] {
  const candles: Candle[] = [];
  const nowSec = Math.floor(nowMs / 1000);
  const currentCandleStartSec = Math.floor(nowSec / stepSec) * stepSec;
  const startSec = currentCandleStartSec - (count - 1) * stepSec;
  let prevClose = basePrice;

  // Scale volatility proportionally to asset price so JPY, Crypto, and FX all behave properly
  const stepVolPct = stepSec <= 5 ? 0.00014 : 0.00032;
  const unit = Math.max(basePrice * stepVolPct, 1e-6);

  for (let k = 0; k < count; k++) {
    const from = startSec + k * stepSec;
    const to = from + stepSec;
    const osc = (k % 2 === 0 ? 1 : -1) * unit * 0.65;
    const drift = trend !== 0 ? trend * k * unit * 0.12 : 0;
    const noise = (Math.random() - 0.5) * unit * (isOtc ? 1.15 : 0.9);
    const delta = osc + drift + noise;
    const open = prevClose;
    const close = Math.max(basePrice * 0.5, open + delta);
    const wickScale = stepSec <= 5 ? 0.18 : 0.35;
    const high = Math.max(open, close) + Math.random() * unit * wickScale;
    const low = Math.min(open, close) - Math.random() * unit * wickScale;
    const volume = Math.floor(30 + Math.random() * 120);

    candles.push({ from, to, open, high, low, close, volume });
    prevClose = close;
  }

  return candles;
}

interface BrokerAssetMeta {
  activeId: number;
  profitPercent: number | null;
  deadtimeSec: number | null;
  optionTypeId: 1 | 3 | 12;
  blitzAvailable: boolean;
  enabled: boolean;
  updatedAtMs: number;
}

export type ExecutionLockPhase = 'IDLE' | 'SENDING' | 'OPEN';

interface ActiveExecutionLock {
  phase: ExecutionLockPhase;
  asset: string | null;
  orderId: string | null;
  direction: 'CALL' | 'PUT' | null;
  startedAtMs: number | null;
  openedCandleFrom: number | null;
  expiresAtSec: number | null;
}

export interface LiveQuote {
  price: number;
  candleFrom: number;
  candleTo: number;
  updatedAtMs: number;
  source: 'BROKER_STREAM' | 'BROKER_CANDLES';
}

export interface PendingSrOrder {
  asset: string;
  direction: 'CALL' | 'PUT';
  entryMode: 'REVERSAL' | 'PULLBACK';
  confirmationCandleFrom: number;
  confirmationCandleTo: number;
  expectedOpenCandleFrom: number;
  signalPrice: number;
  zoneLevel: number;
  zoneLower: number;
  zoneUpper: number;
  zoneTolerance: number;
  reason: string;
  preparedAtBrokerMs: number;
  preparedAtBrokerIso: string;
  maxAcceptableSlippage: number;
}

export interface SrExecutionAuditEntry {
  asset: string;
  direction: 'CALL' | 'PUT';
  entryMode: 'REVERSAL' | 'PULLBACK';
  status: 'EXECUTED' | 'CANCELLED' | 'REJECTED';
  cancelReason: string | null;
  zoneLevel: number;
  signalPrice: number;
  executionPrice: number | null;
  confirmationCandleFrom: number;
  expectedOpenCandleFrom: number;
  signalAtBrokerIso: string;
  executedAtBrokerIso: string | null;
  orderId: string | null;
}

interface StrategyRuntime {
  sessionToken: string;
  status: StrategyRunStatus;
  currentlyAnalyzingAsset: string;
  marketType: 'OPEN' | 'OTC';
  analyzedAssetsCount: number;
  availableAssets: string[];
  assetIndex: number;
  timeframe: SupportedTimeframe;
  expiry: string;
  entryAmount: number;
  limits: ExecutionLimits;
  scanInterval: NodeJS.Timeout | null;
  assetCandles: Map<string, Candle[]>;
  liveCandleAssets: Set<string>;
  fetchingCandleAssets: Set<string>;
  subscribedAssets: Set<string>;
  liveQuotes: Map<string, LiveQuote>;
  pendingSrOrders: Map<string, PendingSrOrder>;
  srExecutionAudit: SrExecutionAuditEntry[];
  brokerAssetMeta: Map<string, BrokerAssetMeta>;
  lastCandleFetchByAsset: Map<string, number>;
  lastTradeTimeByAsset: Map<string, number>;
  lastSignalCandleByAsset: Map<string, number>;
  executionLock: ActiveExecutionLock;
  signalsSeenWhileLocked: Set<string>;
  blockedSignalsWhileBusy: number;
  discardedStaleSignalsOnClose: number;
  currentSendingCount: number;
  maxSimultaneousSendingOrders: number;
  maxSimultaneousOpenTrades: number;
  blitzMovementStates: Map<string, BlitzMovementState>;
  wsCandleListener: ((raw: import('ws').RawData) => void) | null;
  wsRef: import('ws').default | null;
  executedTrades: ExecutedTradeRecord[];
  sessionResult: number;
  tradesCount: number;
  winsCount: number;
  consecutiveLosses: number;
  autoStoppedReason: string | null;
  error: string | null;
}

const runtimes = new Map<string, StrategyRuntime>();

function formatIsoSeconds(ms: number): string {
  return new Date(ms).toISOString();
}

function getTimeframeSec(tf: SupportedTimeframe): number {
  switch (tf) {
    case 'S5':
      return 5;
    case 'M5':
      return 300;
    case 'M15':
      return 900;
    default:
      return 60;
  }
}

function normalizeBrokerCandle(raw: Record<string, unknown>, stepSec: number): Candle | null {
  const fromRaw = Number(raw.from ?? raw.at ?? 0);
  if (!Number.isFinite(fromRaw) || fromRaw <= 0) return null;
  const from = fromRaw > 1e12 ? Math.floor(fromRaw / 1000) : Math.floor(fromRaw);
  const toRaw = Number(raw.to ?? 0);
  const to =
    Number.isFinite(toRaw) && toRaw > 0
      ? toRaw > 1e12
        ? Math.floor(toRaw / 1000)
        : Math.floor(toRaw)
      : from + stepSec;
  const open = Number(raw.open);
  const close = Number(raw.close);
  const high = Number(raw.max ?? raw.high ?? Math.max(open, close));
  const low = Number(raw.min ?? raw.low ?? Math.min(open, close));
  const volume = Number(raw.volume ?? 0);
  if (![open, close, high, low].every((v) => Number.isFinite(v) && v > 0)) return null;
  return {
    from,
    to,
    open,
    high: Math.max(high, open, close),
    low: Math.min(low, open, close),
    close,
    volume: Number.isFinite(volume) && volume >= 0 ? volume : 0,
  };
}

function upsertLiveCandle(candles: Candle[], next: Candle): void {
  const last = candles[candles.length - 1];
  if (!last) {
    candles.push(next);
    return;
  }
  if (next.from === last.from) {
    last.open = next.open;
    last.close = next.close;
    last.high = Math.max(last.high, next.high);
    last.low = Math.min(last.low, next.low);
    last.volume = Math.max(last.volume, next.volume);
    return;
  }
  if (next.from > last.from) {
    candles.push(next);
    if (candles.length > 120) {
      candles.shift();
    }
  }
}

async function fetchQuadcodeCandles(
  session: InternalBrokerSession,
  activeId: number,
  sizeSec: number,
  count = 60,
  brokerNowMs = Date.now()
): Promise<Candle[] | null> {
  const ws = session.ws;
  if (!ws || ws.readyState !== 1 /* WebSocket.OPEN */) return null;

  return new Promise((resolve) => {
    const reqId = `candles-${activeId}-${sizeSec}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    let done = false;

    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMsg);
      ws.off('close', onFail);
      ws.off('error', onFail);
    };

    const finish = (res: Candle[] | null) => {
      if (done) return;
      done = true;
      cleanup();
      resolve(res);
    };

    const timer = setTimeout(() => finish(null), 1500);
    const onFail = () => finish(null);

    const onMsg = (raw: import('ws').RawData) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      if (parsed.request_id !== reqId) return;
      const msg =
        parsed.msg && typeof parsed.msg === 'object' ? (parsed.msg as Record<string, unknown>) : null;
      const list = Array.isArray(msg?.candles)
        ? (msg?.candles as Array<Record<string, unknown>>)
        : Array.isArray(parsed.msg)
          ? (parsed.msg as Array<Record<string, unknown>>)
          : null;
      if (!list || list.length === 0) {
        finish(null);
        return;
      }
      const normalized = list
        .map((c) => normalizeBrokerCandle(c, sizeSec))
        .filter((c): c is Candle => c !== null)
        .sort((a, b) => a.from - b.from);
      finish(normalized.length > 0 ? normalized : null);
    };

    ws.on('message', onMsg);
    ws.on('close', onFail);
    ws.on('error', onFail);

    try {
      ws.send(
        JSON.stringify({
          name: 'sendMessage',
          request_id: reqId,
          msg: {
            name: 'get-candles',
            version: '2.0',
            body: {
              active_id: activeId,
              size: sizeSec,
              to: Math.floor(brokerNowMs / 1000),
              count,
            },
          },
        })
      );
    } catch {
      finish(null);
    }
  });
}

function subscribeQuadcodeCandleStream(
  session: InternalBrokerSession,
  rt: StrategyRuntime,
  activeId: number,
  sizeSec: number
): void {
  const ws = session.ws;
  if (!ws || ws.readyState !== 1 /* WebSocket.OPEN */) return;
  const subKey = `${activeId}:${sizeSec}`;
  if (rt.subscribedAssets.has(subKey)) return;
  rt.subscribedAssets.add(subKey);

  try {
    ws.send(
      JSON.stringify({
        name: 'subscribeMessage',
        request_id: `sub-candle-${activeId}-${sizeSec}-${Date.now()}`,
        msg: {
          name: 'candle-generated',
          params: {
            routingFilters: {
              active_id: activeId,
              size: sizeSec,
            },
          },
        },
      })
    );
  } catch {
    // ignore subscription failure gracefully
  }
}

async function hydrateQuadcodeActiveMeta(
  session: InternalBrokerSession,
  rt: StrategyRuntime
): Promise<void> {
  const ws = session.ws;
  if (!ws || ws.readyState !== 1 /* WebSocket.OPEN */) return;

  await new Promise<void>((resolve) => {
    const reqId = `meta-blitz-init-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    let done = false;

    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMsg);
      ws.off('close', onFail);
      ws.off('error', onFail);
    };

    const finish = () => {
      if (done) return;
      done = true;
      cleanup();
      resolve();
    };

    const timer = setTimeout(finish, 1800);
    const onFail = () => finish();

    const onMsg = (raw: import('ws').RawData) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }
      if (parsed.request_id !== reqId && parsed.name !== 'initialization-data') return;

      const rawMsg =
        parsed.msg && typeof parsed.msg === 'object' ? (parsed.msg as Record<string, unknown>) : null;
      const root =
        rawMsg?.result && typeof rawMsg.result === 'object'
          ? (rawMsg.result as Record<string, unknown>)
          : rawMsg;

      if (root) {
        const blitzMode = isGuanyBlitzAuthorized(rt.timeframe, rt.expiry);
        const nowMs = Date.now();

        if (blitzMode) {
          // STRICT BLITZ MODE: inspect EXCLUSIVELY root.blitz; ignore Turbo, Binary, and Digital
          const blitzGrp = root.blitz;
          const blitzActives =
            blitzGrp && typeof blitzGrp === 'object'
              ? ((blitzGrp as Record<string, unknown>).actives as
                  | Record<string, Record<string, unknown>>
                  | undefined)
              : undefined;

          for (const assetDef of DEFAULT_SCANNED_ASSETS) {
            const aid = Number(assetDef.activeId);
            if (!Number.isFinite(aid)) continue;
            const entry =
              blitzActives && typeof blitzActives === 'object'
                ? (blitzActives[String(aid)] ??
                  Object.values(blitzActives).find((a) => a && Number(a.id) === aid))
                : undefined;

            if (!entry || typeof entry !== 'object') {
              rt.brokerAssetMeta.set(assetDef.name, {
                activeId: aid,
                profitPercent: null,
                deadtimeSec: null,
                optionTypeId: 12,
                blitzAvailable: false,
                enabled: false,
                updatedAtMs: nowMs,
              });
              continue;
            }

            const opt =
              entry.option && typeof entry.option === 'object'
                ? (entry.option as Record<string, unknown>)
                : null;
            const profitObj =
              opt?.profit && typeof opt.profit === 'object'
                ? (opt.profit as Record<string, unknown>)
                : null;
            const rawComm = profitObj?.commission ?? opt?.commission ?? entry.commission;
            const comm = Number(rawComm);
            const profitPercent =
              rawComm !== undefined && rawComm !== null && Number.isFinite(comm) && comm >= 0 && comm < 100
                ? Math.round(100 - comm)
                : null;
            const deadtime = Number(opt?.deadtime);
            const enabled =
              entry.enabled !== false &&
              entry.is_suspended !== true &&
              profitPercent !== null &&
              profitPercent > 0;

            rt.brokerAssetMeta.set(assetDef.name, {
              activeId: aid,
              profitPercent,
              deadtimeSec: Number.isFinite(deadtime) ? deadtime : null,
              optionTypeId: 12,
              blitzAvailable: enabled,
              enabled,
              updatedAtMs: nowMs,
            });
          }
        } else {
          // Non-BLITZ strategies keep using Turbo/Binary unchanged
          const groups: Array<{ grp: unknown; typeId: 1 | 3 }> = [
            { grp: root.turbo, typeId: 3 },
            { grp: root.binary, typeId: 1 },
          ];
          for (const { grp, typeId } of groups) {
            if (!grp || typeof grp !== 'object') continue;
            const actives = (grp as Record<string, unknown>).actives as
              | Record<string, Record<string, unknown>>
              | undefined;
            if (!actives || typeof actives !== 'object') continue;

            for (const assetDef of DEFAULT_SCANNED_ASSETS) {
              const aid = Number(assetDef.activeId);
              if (!Number.isFinite(aid)) continue;
              const entry =
                actives[String(aid)] ??
                Object.values(actives).find((a) => a && Number(a.id) === aid);
              if (!entry || typeof entry !== 'object') continue;
              if (rt.brokerAssetMeta.has(assetDef.name) && typeId === 1) continue;

              const opt =
                entry.option && typeof entry.option === 'object'
                  ? (entry.option as Record<string, unknown>)
                  : null;
              const profitObj =
                opt?.profit && typeof opt.profit === 'object'
                  ? (opt.profit as Record<string, unknown>)
                  : null;
              const rawComm = profitObj?.commission ?? opt?.commission ?? entry.commission;
              const comm = Number(rawComm);
              const profitPercent =
                rawComm !== undefined && rawComm !== null && Number.isFinite(comm) && comm >= 0 && comm < 100
                  ? Math.round(100 - comm)
                  : null;
              const deadtime = Number(opt?.deadtime);
              const enabled = entry.enabled !== false && entry.is_suspended !== true;

              rt.brokerAssetMeta.set(assetDef.name, {
                activeId: aid,
                profitPercent,
                deadtimeSec: Number.isFinite(deadtime) ? deadtime : null,
                optionTypeId: typeId,
                blitzAvailable: false,
                enabled,
                updatedAtMs: nowMs,
              });
            }
          }
        }
      }
      finish();
    };

    ws.on('message', onMsg);
    ws.on('close', onFail);
    ws.on('error', onFail);

    try {
      ws.send(
        JSON.stringify({
          name: 'sendMessage',
          request_id: reqId,
          msg: {
            name: 'get-initialization-data',
            version: '3.0',
            body: {},
          },
        })
      );
    } catch {
      finish();
    }
  });
}

function attachLiveCandleListener(session: InternalBrokerSession, rt: StrategyRuntime): void {
  const ws = session.ws;
  if (!ws || rt.wsCandleListener) return;
  if (typeof ws.setMaxListeners === 'function' && (ws.getMaxListeners?.() ?? 10) < 64) {
    ws.setMaxListeners(64);
  }

  const stepSec = getTimeframeSec(rt.timeframe);
  const byActiveId = new Map<number, ScannedAssetDefinition>();
  for (const assetDef of DEFAULT_SCANNED_ASSETS) {
    const aid = Number(assetDef.activeId);
    if (Number.isFinite(aid)) byActiveId.set(aid, assetDef);
  }

  const listener = (raw: import('ws').RawData) => {
    if (rt.status !== 'ANALISANDO') return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
    } catch {
      return;
    }
    if (parsed.name !== 'candle-generated' || !parsed.msg || typeof parsed.msg !== 'object') return;
    const msg = parsed.msg as Record<string, unknown>;
    const activeId = Number(msg.active_id);
    const size = Number(msg.size);
    if (!Number.isFinite(activeId) || (Number.isFinite(size) && size !== stepSec)) return;
    const assetDef = byActiveId.get(activeId);
    if (!assetDef) return;

    const candle = normalizeBrokerCandle(msg, stepSec);
    if (!candle) return;

    const brokerNowMs = getBrokerNowMs(session);
    // Always store the freshest live broker quote for exact next-candle-open verification
    rt.liveQuotes.set(assetDef.name, {
      price: candle.close,
      candleFrom: candle.from,
      candleTo: candle.to,
      updatedAtMs: brokerNowMs,
      source: 'BROKER_STREAM',
    });

    if (!rt.liveCandleAssets.has(assetDef.name)) {
      if (!rt.fetchingCandleAssets.has(assetDef.name)) {
        rt.fetchingCandleAssets.add(assetDef.name);
        void fetchQuadcodeCandles(session, activeId, stepSec, 80, brokerNowMs)
          .then((hist) => {
            if (hist && hist.length >= 8) {
              upsertLiveCandle(hist, candle);
              rt.assetCandles.set(assetDef.name, hist);
              rt.liveCandleAssets.add(assetDef.name);
              void evaluateAndExecuteAsset(session, rt, assetDef, getBrokerNowMs(session), true);
            }
          })
          .finally(() => {
            rt.fetchingCandleAssets.delete(assetDef.name);
          });
      }
      return;
    }

    let candles = rt.assetCandles.get(assetDef.name);
    if (!candles) {
      candles = [];
      rt.assetCandles.set(assetDef.name, candles);
    }
    const prevLastFrom = candles.length > 0 ? candles[candles.length - 1].from : 0;
    upsertLiveCandle(candles, candle);
    const isNewCandleOpened = candle.from > prevLastFrom;

    if (isGuanyBlitzAuthorized(rt.timeframe, rt.expiry)) {
      // GUANY BLITZ – 10 SECONDS: evaluate immediately on live S5 intra-candle tick
      if (candles.length >= 8) {
        void evaluateAndExecuteAsset(session, rt, assetDef, brokerNowMs, true);
      }
    } else if (getCompatibleInternalStrategies(rt.timeframe, rt.expiry).includes('SUPPORT_RESISTANCE')) {
      // SUPPORT & RESISTANCE: NEVER enter mid-candle!
      // Trigger ONLY when a new candle opens (to prepare from just-closed candle and/or dispatch prepared order with this real opening tick).
      if (rt.pendingSrOrders.has(assetDef.name) || isNewCandleOpened) {
        void evaluateAndExecuteAsset(session, rt, assetDef, brokerNowMs, true);
      }
    }
  };

  ws.on('message', listener);
  rt.wsCandleListener = listener;
  rt.wsRef = ws;
}

function detachLiveCandleListener(rt: StrategyRuntime): void {
  if (rt.wsRef && rt.wsCandleListener) {
    try {
      rt.wsRef.off('message', rt.wsCandleListener);
    } catch {
      // ignore
    }
  }
  rt.wsCandleListener = null;
  rt.wsRef = null;
}

function createEmptyRuntime(
  sessionToken: string,
  timeframe: SupportedTimeframe = 'M1',
  expiry = '1 min',
  entryAmount = 50,
  limits: ExecutionLimits = {
    profitGoal: 500,
    stopLoss: 200,
    maxOps: 20,
    maxLosses: 3,
    marketHours: 'UTC',
  },
  brokerNowMs = Date.now()
): StrategyRuntime {
  const assetCandles = new Map<string, Candle[]>();
  const stepSec = getTimeframeSec(timeframe);

  for (const asset of DEFAULT_SCANNED_ASSETS) {
    assetCandles.set(
      asset.name,
      generateSeedCandles(asset.basePrice, 80, stepSec, asset.isOtc, 0, brokerNowMs)
    );
  }

  return {
    sessionToken,
    status: 'INATIVA',
    currentlyAnalyzingAsset: DEFAULT_SCANNED_ASSETS[0].name,
    marketType: DEFAULT_SCANNED_ASSETS[0].isOtc ? 'OTC' : 'OPEN',
    analyzedAssetsCount: 0,
    availableAssets: DEFAULT_SCANNED_ASSETS.map((a) => a.name),
    assetIndex: 0,
    timeframe,
    expiry,
    entryAmount,
    limits,
    scanInterval: null,
    assetCandles,
    liveCandleAssets: new Set(),
    fetchingCandleAssets: new Set(),
    subscribedAssets: new Set(),
    liveQuotes: new Map(),
    pendingSrOrders: new Map(),
    srExecutionAudit: [],
    brokerAssetMeta: new Map(),
    lastCandleFetchByAsset: new Map(),
    lastTradeTimeByAsset: new Map(),
    lastSignalCandleByAsset: new Map(),
    executionLock: createIdleExecutionLock(),
    signalsSeenWhileLocked: new Set(),
    blockedSignalsWhileBusy: 0,
    discardedStaleSignalsOnClose: 0,
    currentSendingCount: 0,
    maxSimultaneousSendingOrders: 0,
    maxSimultaneousOpenTrades: 0,
    blitzMovementStates: new Map(),
    wsCandleListener: null,
    wsRef: null,
    executedTrades: [],
    sessionResult: 0,
    tradesCount: 0,
    winsCount: 0,
    consecutiveLosses: 0,
    autoStoppedReason: null,
    error: null,
  };
}

function createIdleExecutionLock(): ActiveExecutionLock {
  return {
    phase: 'IDLE',
    asset: null,
    orderId: null,
    direction: null,
    startedAtMs: null,
    openedCandleFrom: null,
    expiresAtSec: null,
  };
}

function stepAssetCandle(
  candles: Candle[],
  stepSec: number,
  isOtc: boolean,
  basePrice = 1.085,
  brokerNowMs = Date.now()
): void {
  const nowSec = Math.floor(brokerNowMs / 1000);
  const alignedFrom = Math.floor(nowSec / stepSec) * stepSec;
  const last = candles[candles.length - 1];
  const refPrice = last?.close && last.close > 0 ? last.close : basePrice;
  const unit = Math.max(refPrice * (stepSec <= 5 ? 0.00014 : 0.00032), 1e-6);

  if (!last || nowSec >= last.to) {
    const from = last && alignedFrom <= last.to ? last.to : alignedFrom;
    const to = from + stepSec;
    const open = last ? last.close : refPrice;
    const delta = (Math.random() - 0.5) * unit * (isOtc ? 1.3 : 1.05);
    const close = Math.max(refPrice * 0.5, open + delta);
    const wick = Math.random() * unit * 0.16;
    candles.push({
      from,
      to,
      open,
      high: Math.max(open, close) + wick,
      low: Math.min(open, close) - wick,
      close,
      volume: 45,
    });
    if (candles.length > 120) {
      candles.shift();
    }
  } else {
    const tick = (Math.random() - 0.5) * unit * 0.45;
    last.close = Math.max(refPrice * 0.5, last.close + tick);
    last.high = Math.max(last.high, last.close);
    last.low = Math.min(last.low, last.close);
    last.volume += 1;
  }
}

function checkRuntimeLimitsAndStop(rt: StrategyRuntime): boolean {
  if (rt.tradesCount >= rt.limits.maxOps) {
    rt.status = 'INATIVA';
    rt.autoStoppedReason = `Meta de operações atingida (${rt.tradesCount}/${rt.limits.maxOps}).`;
    if (rt.scanInterval) {
      clearInterval(rt.scanInterval);
      rt.scanInterval = null;
    }
    return true;
  }
  if (rt.sessionResult >= rt.limits.profitGoal) {
    rt.status = 'INATIVA';
    rt.autoStoppedReason = `Meta de lucro alcançada (+${rt.sessionResult.toFixed(2)}).`;
    if (rt.scanInterval) {
      clearInterval(rt.scanInterval);
      rt.scanInterval = null;
    }
    return true;
  }
  if (rt.sessionResult <= -rt.limits.stopLoss) {
    rt.status = 'INATIVA';
    rt.autoStoppedReason = `Stop Loss acionado (-${Math.abs(rt.sessionResult).toFixed(2)}).`;
    if (rt.scanInterval) {
      clearInterval(rt.scanInterval);
      rt.scanInterval = null;
    }
    return true;
  }
  if (rt.consecutiveLosses >= rt.limits.maxLosses) {
    rt.status = 'INATIVA';
    rt.autoStoppedReason = `Limite de perdas seguidas atingido (${rt.consecutiveLosses}).`;
    if (rt.scanInterval) {
      clearInterval(rt.scanInterval);
      rt.scanInterval = null;
    }
    return true;
  }
  return false;
}

async function evaluateFreshOpportunitiesAfterClose(
  session: InternalBrokerSession,
  rt: StrategyRuntime,
  previouslyBlockedAssets: string[]
): Promise<void> {
  if (rt.status !== 'ANALISANDO' || rt.executionLock.phase !== 'IDLE') return;
  const brokerNowMs = getBrokerNowMs(session);
  const byName = new Map(DEFAULT_SCANNED_ASSETS.map((a) => [a.name, a]));
  const blitzMode = isGuanyBlitzAuthorized(rt.timeframe, rt.expiry);

  const orderedNames = [
    ...previouslyBlockedAssets,
    ...DEFAULT_SCANNED_ASSETS.map((a) => a.name).filter((n) => !previouslyBlockedAssets.includes(n)),
  ];

  const blockedSet = new Set(previouslyBlockedAssets);
  for (const name of orderedNames) {
    if (rt.status !== 'ANALISANDO') break;
    if (rt.executionLock.phase !== 'IDLE') break;

    const assetDef = byName.get(name);
    if (!assetDef) {
      if (blockedSet.has(name)) rt.discardedStaleSignalsOnClose++;
      continue;
    }
    const meta = rt.brokerAssetMeta.get(name);
    if (meta && !meta.enabled) {
      if (blockedSet.has(name)) rt.discardedStaleSignalsOnClose++;
      continue;
    }
    if (blitzMode && meta && (!meta.blitzAvailable || meta.optionTypeId !== 12)) {
      if (blockedSet.has(name)) rt.discardedStaleSignalsOnClose++;
      continue;
    }
    if (session.ws && session.ws.readyState === 1 && !rt.liveCandleAssets.has(name)) {
      if (blockedSet.has(name)) rt.discardedStaleSignalsOnClose++;
      continue;
    }

    // Re-evaluate purely against the LIVE current market state (zero queued/carried-over pre-close signals)
    const didOpen = await evaluateAndExecuteAsset(session, rt, assetDef, brokerNowMs, true);
    if (didOpen) {
      break;
    }
    if (blockedSet.has(name) && rt.executionLock.phase === 'IDLE') {
      rt.discardedStaleSignalsOnClose++;
    }
  }
}

function recordSrAudit(rt: StrategyRuntime, entry: SrExecutionAuditEntry): void {
  rt.srExecutionAudit.unshift(entry);
  if (rt.srExecutionAudit.length > 50) {
    rt.srExecutionAudit.length = 50;
  }
}

function getSrOpenWindowSec(timeframe: SupportedTimeframe): number {
  return timeframe === 'M1' ? 5 : 8;
}

/**
 * SUPPORT & RESISTANCE Stage B:
 * Executes a prepared order EXCLUSIVELY at the opening of the next candle
 * using a real, fresh broker quote that still respects the zone and slippage limit.
 */
async function tryDispatchPendingSrOrder(
  session: InternalBrokerSession,
  rt: StrategyRuntime,
  assetDef: ScannedAssetDefinition,
  brokerNowMs: number
): Promise<boolean> {
  const pending = rt.pendingSrOrders.get(assetDef.name);
  if (!pending) return false;

  const cancelPending = (reason: string) => {
    rt.pendingSrOrders.delete(assetDef.name);
    rt.lastSignalCandleByAsset.set(assetDef.name, pending.confirmationCandleFrom);
    recordSrAudit(rt, {
      asset: pending.asset,
      direction: pending.direction,
      entryMode: pending.entryMode,
      status: 'CANCELLED',
      cancelReason: reason,
      zoneLevel: pending.zoneLevel,
      signalPrice: pending.signalPrice,
      executionPrice: null,
      confirmationCandleFrom: pending.confirmationCandleFrom,
      expectedOpenCandleFrom: pending.expectedOpenCandleFrom,
      signalAtBrokerIso: pending.preparedAtBrokerIso,
      executedAtBrokerIso: null,
      orderId: null,
    });
  };

  if (rt.status !== 'ANALISANDO') {
    cancelPending('Robô não está em análise ativa.');
    return false;
  }

  // Never queue behind another open operation
  const hasOpenTrade = rt.executedTrades.some((t) => t.status === 'OPEN');
  if (rt.executionLock.phase !== 'IDLE' || hasOpenTrade) {
    rt.blockedSignalsWhileBusy++;
    cancelPending('Operação já em execução — entrada não colocada em fila.');
    return false;
  }

  const nowSec = brokerNowMs / 1000;
  const maxOpenWindowSec = getSrOpenWindowSec(rt.timeframe);

  // 1. Wait if next candle has not opened yet (NEVER send early!)
  if (nowSec < pending.expectedOpenCandleFrom) {
    return false;
  }

  // 2. Cancel if opening window already passed (NEVER enter mid-candle / late!)
  if (nowSec > pending.expectedOpenCandleFrom + maxOpenWindowSec) {
    cancelPending('Janela de abertura da vela seguinte ultrapassada — entrada atrasada cancelada.');
    return false;
  }

  // 3. Require REAL, fresh broker quote from the NEW candle (NEVER use stale stored close price!)
  const liveQuote = rt.liveQuotes.get(assetDef.name);
  const quoteFromNewCandle = liveQuote && liveQuote.candleFrom >= pending.expectedOpenCandleFrom;
  const quoteIsFresh = liveQuote && Math.abs(brokerNowMs - liveQuote.updatedAtMs) <= 4000;

  if (!liveQuote || !quoteFromNewCandle || !quoteIsFresh) {
    // Still inside the opening window: wait for the first real broker opening tick
    return false;
  }

  // 4. Verify live quote favorability against signalPrice & S/R zone (cancel unfavorable slippage/gap!)
  const execPrice = liveQuote.price;
  if (pending.direction === 'CALL') {
    if (execPrice > pending.signalPrice + pending.maxAcceptableSlippage) {
      cancelPending(
        `Cotação desfavorável na abertura (${execPrice} > ${pending.signalPrice} + tol): preço já afastou para cima.`
      );
      return false;
    }
    if (execPrice < pending.zoneLower - pending.zoneTolerance * 0.9) {
      cancelPending(
        `Gap abaixo da zona de suporte na abertura (${execPrice} < ${pending.zoneLower}): entrada cancelada.`
      );
      return false;
    }
  } else {
    if (execPrice < pending.signalPrice - pending.maxAcceptableSlippage) {
      cancelPending(
        `Cotação desfavorável na abertura (${execPrice} < ${pending.signalPrice} - tol): preço já afastou para baixo.`
      );
      return false;
    }
    if (execPrice > pending.zoneUpper + pending.zoneTolerance * 0.9) {
      cancelPending(
        `Gap acima da zona de resistência na abertura (${execPrice} > ${pending.zoneUpper}): entrada cancelada.`
      );
      return false;
    }
  }

  if (checkRuntimeLimitsAndStop(rt)) {
    cancelPending('Limites operacionais atingidos.');
    return false;
  }

  // 5. All checks passed -> consume pending order and lock atomically BEFORE sending
  rt.pendingSrOrders.delete(assetDef.name);
  rt.lastSignalCandleByAsset.set(assetDef.name, pending.confirmationCandleFrom);
  rt.executionLock = {
    phase: 'SENDING',
    asset: assetDef.name,
    orderId: null,
    direction: pending.direction,
    startedAtMs: brokerNowMs,
    openedCandleFrom: pending.expectedOpenCandleFrom,
    expiresAtSec: null,
  };
  rt.currentSendingCount++;
  if (rt.currentSendingCount > rt.maxSimultaneousSendingOrders) {
    rt.maxSimultaneousSendingOrders = rt.currentSendingCount;
  }
  rt.currentlyAnalyzingAsset = assetDef.name;
  rt.marketType = assetDef.isOtc ? 'OTC' : 'OPEN';

  const meta = rt.brokerAssetMeta.get(assetDef.name);
  const orderReq: OrderExecutionRequest = {
    asset: assetDef.name,
    resolvedSymbol: assetDef.symbol,
    activeId: assetDef.activeId,
    optionTypeId: meta?.optionTypeId,
    deadtimeSec: meta?.deadtimeSec ?? undefined,
    profitPercent: meta?.profitPercent ?? undefined,
    profitPercentUpdatedAtMs: meta?.updatedAtMs,
    direction: pending.direction,
    entryAmount: rt.entryAmount,
    expiry: rt.expiry,
    latestPrice: execPrice,
  };

  let transitionedToOpen = false;
  try {
    const placement = await executeBrokerOrder(session, orderReq, brokerNowMs);
    if (!placement.accepted) {
      rt.error = placement.error;
      recordSrAudit(rt, {
        asset: pending.asset,
        direction: pending.direction,
        entryMode: pending.entryMode,
        status: 'REJECTED',
        cancelReason: placement.error,
        zoneLevel: pending.zoneLevel,
        signalPrice: pending.signalPrice,
        executionPrice: execPrice,
        confirmationCandleFrom: pending.confirmationCandleFrom,
        expectedOpenCandleFrom: pending.expectedOpenCandleFrom,
        signalAtBrokerIso: pending.preparedAtBrokerIso,
        executedAtBrokerIso: formatIsoSeconds(brokerNowMs),
        orderId: null,
      });
      rt.executedTrades.unshift({
        id: `rej-${crypto.randomUUID().slice(0, 8)}`,
        orderId: null,
        signalKey: `${assetDef.name}-${pending.direction}-${pending.expectedOpenCandleFrom}-rejected`,
        time: new Date(brokerNowMs).toISOString().slice(11, 19),
        timeframe: rt.timeframe,
        asset: assetDef.name,
        resolvedSymbol: assetDef.symbol,
        direction: pending.direction,
        entryPrice: execPrice,
        amount: rt.entryAmount,
        expiry: rt.expiry,
        signals: [pending.reason],
        primarySignal: pending.direction,
        status: 'REJECTED',
        pnl: 0,
        error: placement.error,
        openedAtBrokerMs: brokerNowMs,
        openedAtBrokerIso: formatIsoSeconds(brokerNowMs),
        expiresAtSec: null,
        expiresAtBrokerIso: null,
        expiresAtTime: null,
        closedAtBrokerIso: formatIsoSeconds(brokerNowMs),
      });
      return false;
    }

    rt.error = null;
    rt.lastTradeTimeByAsset.set(assetDef.name, Date.now());
    recordSrAudit(rt, {
      asset: pending.asset,
      direction: pending.direction,
      entryMode: pending.entryMode,
      status: 'EXECUTED',
      cancelReason: null,
      zoneLevel: pending.zoneLevel,
      signalPrice: pending.signalPrice,
      executionPrice: placement.entryPrice,
      confirmationCandleFrom: pending.confirmationCandleFrom,
      expectedOpenCandleFrom: pending.expectedOpenCandleFrom,
      signalAtBrokerIso: pending.preparedAtBrokerIso,
      executedAtBrokerIso: placement.openedAtBrokerIso,
      orderId: placement.orderId,
    });

    const tradeRecord: ExecutedTradeRecord = {
      id: `trade-${placement.orderId || crypto.randomUUID().slice(0, 8)}`,
      orderId: placement.orderId,
      signalKey: `${assetDef.name}-${pending.direction}-${placement.openedAtBrokerMs}`,
      time: new Date(placement.openedAtBrokerMs).toISOString().slice(11, 19),
      timeframe: rt.timeframe,
      asset: assetDef.name,
      resolvedSymbol: assetDef.symbol,
      direction: pending.direction,
      entryPrice: placement.entryPrice,
      amount: rt.entryAmount,
      expiry: rt.expiry,
      signals: [pending.reason],
      primarySignal: pending.direction,
      status: 'OPEN',
      pnl: 0,
      error: null,
      openedAtBrokerMs: placement.openedAtBrokerMs,
      openedAtBrokerIso: placement.openedAtBrokerIso,
      expiresAtSec: placement.expiresAtSec,
      expiresAtBrokerIso: placement.expiresAtBrokerIso,
      expiresAtTime: new Date(placement.expiresAtSec * 1000).toISOString().slice(11, 19),
      closedAtBrokerIso: null,
    };

    rt.executedTrades.unshift(tradeRecord);
    const openCount = rt.executedTrades.filter((t) => t.status === 'OPEN').length;
    if (openCount > rt.maxSimultaneousOpenTrades) {
      rt.maxSimultaneousOpenTrades = openCount;
    }

    const lockedOrderId = placement.orderId;
    transitionedToOpen = true;
    rt.executionLock = {
      phase: 'OPEN',
      asset: assetDef.name,
      orderId: lockedOrderId,
      direction: pending.direction,
      startedAtMs: placement.openedAtBrokerMs,
      openedCandleFrom: pending.expectedOpenCandleFrom,
      expiresAtSec: placement.expiresAtSec,
    };

    const releaseAfterClose = (isStopTriggered: boolean) => {
      const previouslyBlockedAssets = Array.from(rt.signalsSeenWhileLocked);
      rt.signalsSeenWhileLocked.clear();
      rt.blitzMovementStates.clear();
      if (rt.executionLock.orderId === lockedOrderId || rt.executionLock.phase !== 'IDLE') {
        rt.executionLock = createIdleExecutionLock();
      }
      if (!isStopTriggered && rt.status === 'ANALISANDO') {
        void evaluateFreshOpportunitiesAfterClose(session, rt, previouslyBlockedAssets);
      }
    };

    placement.settlementPromise
      .then((outcome) => {
        tradeRecord.status = outcome.result;
        tradeRecord.pnl = outcome.pnl;
        tradeRecord.closedAtBrokerIso = outcome.closedAtBrokerIso;
        rt.tradesCount++;
        rt.sessionResult += outcome.pnl;
        if (outcome.result === 'WIN') {
          rt.winsCount++;
          rt.consecutiveLosses = 0;
        } else if (outcome.result === 'LOSS') {
          rt.consecutiveLosses++;
        }
        const stopped = checkRuntimeLimitsAndStop(rt);
        releaseAfterClose(stopped);
      })
      .catch((err) => {
        tradeRecord.status = 'REJECTED';
        tradeRecord.error = err instanceof Error ? err.message : 'Falha ao confirmar encerramento da operação.';
        tradeRecord.closedAtBrokerIso = formatIsoSeconds(getBrokerNowMs(session));
        rt.error = tradeRecord.error;
        releaseAfterClose(false);
      });

    return true;
  } catch (err) {
    rt.error = err instanceof Error ? err.message : 'Falha ao processar ordem.';
    return false;
  } finally {
    rt.currentSendingCount = Math.max(0, rt.currentSendingCount - 1);
    if (!transitionedToOpen && rt.executionLock.phase === 'SENDING') {
      rt.signalsSeenWhileLocked.clear();
      rt.executionLock = createIdleExecutionLock();
    }
  }
}

async function evaluateAndExecuteAsset(
  session: InternalBrokerSession,
  rt: StrategyRuntime,
  assetDef: ScannedAssetDefinition,
  brokerNowMs: number,
  skipCandleRefresh = false
): Promise<boolean> {
  if (rt.status !== 'ANALISANDO') return false;

  const meta = rt.brokerAssetMeta.get(assetDef.name);
  const blitzMode = isGuanyBlitzAuthorized(rt.timeframe, rt.expiry);
  const srMode = !blitzMode && getCompatibleInternalStrategies(rt.timeframe, rt.expiry).includes('SUPPORT_RESISTANCE');
  if (meta && !meta.enabled) {
    return false;
  }
  if (blitzMode && meta && (!meta.blitzAvailable || meta.optionTypeId !== 12)) {
    return false;
  }

  const stepSec = getTimeframeSec(rt.timeframe);
  let candles = rt.assetCandles.get(assetDef.name);
  if (!candles || candles.length < 10) {
    candles = generateSeedCandles(assetDef.basePrice, 80, stepSec, assetDef.isOtc, 0, brokerNowMs);
    rt.assetCandles.set(assetDef.name, candles);
  }

  // Prefer real broker S5/M1/M5/M15 candles whenever WebSocket is connected
  if (!skipCandleRefresh && session.ws && session.ws.readyState === 1 /* WebSocket.OPEN */) {
    const aid = Number(assetDef.activeId);
    if (Number.isFinite(aid)) {
      subscribeQuadcodeCandleStream(session, rt, aid, stepSec);
      const lastFetch = rt.lastCandleFetchByAsset.get(assetDef.name) ?? 0;
      if (!rt.liveCandleAssets.has(assetDef.name) || Date.now() - lastFetch >= 10_000) {
        rt.lastCandleFetchByAsset.set(assetDef.name, Date.now());
        const liveCandles = await fetchQuadcodeCandles(session, aid, stepSec, 80, brokerNowMs);
        if (liveCandles && liveCandles.length >= 8) {
          candles = liveCandles;
          rt.assetCandles.set(assetDef.name, candles);
          rt.liveCandleAssets.add(assetDef.name);
          const newest = liveCandles[liveCandles.length - 1];
          const existingQuote = rt.liveQuotes.get(assetDef.name);
          if (!existingQuote || newest.from > existingQuote.candleFrom || newest.to > existingQuote.candleTo) {
            rt.liveQuotes.set(assetDef.name, {
              price: newest.close,
              candleFrom: newest.from,
              candleTo: newest.to,
              updatedAtMs: brokerNowMs,
              source: 'BROKER_CANDLES',
            });
          }
        }
      }
    }
  }

  if (!rt.liveCandleAssets.has(assetDef.name) && !skipCandleRefresh) {
    stepAssetCandle(candles, stepSec, assetDef.isOtc, assetDef.basePrice, brokerNowMs);
  }

  // SUPPORT & RESISTANCE: STRICT TWO-STAGE EXECUTION (closed candle confirmation -> next candle open with live quote!)
  if (srMode) {
    // Stage B first: if an order was already prepared on the closed candle, check if next candle opened!
    if (rt.pendingSrOrders.has(assetDef.name)) {
      return tryDispatchPendingSrOrder(session, rt, assetDef, brokerNowMs);
    }

    // Stage A: evaluate ONLY closed candles (NEVER a forming open candle!)
    const brokerNowSec = Math.floor(brokerNowMs / 1000);
    const lastBar = candles[candles.length - 1];
    const closedCandles = brokerNowSec >= lastBar.to ? candles : candles.slice(0, -1);
    if (closedCandles.length < 30) {
      return false;
    }
    const justClosed = closedCandles[closedCandles.length - 1];
    const expectedOpenFrom = justClosed.to;
    const maxOpenWindowSec = getSrOpenWindowSec(rt.timeframe);

    // Ignore old closed candles whose next-candle opening window already passed
    if (brokerNowSec > expectedOpenFrom + maxOpenWindowSec) {
      return false;
    }
    if (rt.lastSignalCandleByAsset.get(assetDef.name) === justClosed.from) {
      return false;
    }

    const srSignal = evaluateInternalStrategy(closedCandles, assetDef.isOtc);
    if (
      !srSignal.valid ||
      (srSignal.direction !== 'CALL' && srSignal.direction !== 'PUT') ||
      (srSignal.entryMode !== 'REVERSAL' && srSignal.entryMode !== 'PULLBACK')
    ) {
      return false;
    }

    // Respect central single-operation lock (do NOT queue while SENDING/OPEN!)
    const hasOpenTrade = rt.executedTrades.some((t) => t.status === 'OPEN');
    if (rt.executionLock.phase !== 'IDLE' || hasOpenTrade) {
      rt.blockedSignalsWhileBusy++;
      rt.signalsSeenWhileLocked.add(assetDef.name);
      return false;
    }

    const zoneLevel = srSignal.zoneLevel ?? justClosed.close;
    const zoneTol = srSignal.zoneTolerance ?? Math.max(zoneLevel * 0.00018, 1e-6);
    const signalPrice = srSignal.signalPrice ?? justClosed.close;
    const pending: PendingSrOrder = {
      asset: assetDef.name,
      direction: srSignal.direction,
      entryMode: srSignal.entryMode,
      confirmationCandleFrom: justClosed.from,
      confirmationCandleTo: justClosed.to,
      expectedOpenCandleFrom: expectedOpenFrom,
      signalPrice,
      zoneLevel,
      zoneLower: srSignal.zoneLower ?? zoneLevel - zoneTol * 0.25,
      zoneUpper: srSignal.zoneUpper ?? zoneLevel + zoneTol * 0.25,
      zoneTolerance: zoneTol,
      reason: srSignal.reason,
      preparedAtBrokerMs: brokerNowMs,
      preparedAtBrokerIso: formatIsoSeconds(brokerNowMs),
      maxAcceptableSlippage: Math.max(zoneTol * 0.55, signalPrice * 0.00018),
    };
    rt.pendingSrOrders.set(assetDef.name, pending);

    // Dispatch immediately ONLY if next candle is already open with a fresh real broker quote!
    return tryDispatchPendingSrOrder(session, rt, assetDef, brokerNowMs);
  }

  // Continue analyzing charts/assets even when another operation is OPEN (never interrupt monitoring)
  const prevBlitzPending = rt.blitzMovementStates.get(assetDef.name) ?? null;
  const evaluation = evaluateStrategyForSelection(
    candles,
    assetDef.isOtc,
    rt.timeframe,
    rt.expiry,
    prevBlitzPending
  );
  if (evaluation.selectedStrategy === 'GUANY_BLITZ_10S') {
    if (evaluation.blitzPendingMovement) {
      rt.blitzMovementStates.set(assetDef.name, evaluation.blitzPendingMovement);
    } else {
      rt.blitzMovementStates.delete(assetDef.name);
    }
  }

  const { signal } = evaluation;
  if (!signal.valid || signal.direction === 'NEUTRO') {
    return false;
  }

  // Strict pre-order BLITZ market verification (never convert to Digital/Turbo/Binary)
  if (evaluation.selectedStrategy === 'GUANY_BLITZ_10S' && meta && (!meta.blitzAvailable || meta.optionTypeId !== 12)) {
    return false;
  }

  if (checkRuntimeLimitsAndStop(rt)) {
    return false;
  }

  // Prevent duplicate execution on the same candle & respect timeframe-appropriate cooldown
  const currCandleFrom = candles[candles.length - 1].from;
  const lastSignalFrom = rt.lastSignalCandleByAsset.get(assetDef.name);
  if (lastSignalFrom === currCandleFrom) {
    return false;
  }

  const now = Date.now();
  const minCooldownMs = evaluation.selectedStrategy === 'GUANY_BLITZ_10S' ? 10_000 : 45_000;
  const lastTime = rt.lastTradeTimeByAsset.get(assetDef.name) ?? 0;
  if (now - lastTime < minCooldownMs) {
    return false;
  }

  // MANDATORY CENTRAL SINGLE-OPERATION CONTROLLER:
  // Checked synchronously immediately before acquiring SENDING lock (zero awaits in between).
  // While SENDING or OPEN, NO new order may be sent, duplicated, or queued.
  const hasOpenTrade = rt.executedTrades.some((t) => t.status === 'OPEN');
  if (rt.executionLock.phase !== 'IDLE' || hasOpenTrade) {
    rt.blockedSignalsWhileBusy++;
    rt.signalsSeenWhileLocked.add(assetDef.name);
    return false;
  }

  // Acquire exclusive SENDING lock atomically before awaiting broker response
  rt.executionLock = {
    phase: 'SENDING',
    asset: assetDef.name,
    orderId: null,
    direction: signal.direction,
    startedAtMs: brokerNowMs,
    openedCandleFrom: currCandleFrom,
    expiresAtSec: null,
  };
  rt.currentSendingCount++;
  if (rt.currentSendingCount > rt.maxSimultaneousSendingOrders) {
    rt.maxSimultaneousSendingOrders = rt.currentSendingCount;
  }

  rt.lastSignalCandleByAsset.set(assetDef.name, currCandleFrom);
  rt.currentlyAnalyzingAsset = assetDef.name;
  rt.marketType = assetDef.isOtc ? 'OTC' : 'OPEN';

  const latestPrice = candles[candles.length - 1].close;
  const isBlitzOrder = evaluation.selectedStrategy === 'GUANY_BLITZ_10S';
  const orderReq: OrderExecutionRequest = {
    asset: assetDef.name,
    resolvedSymbol: assetDef.symbol,
    activeId: assetDef.activeId,
    optionTypeId: isBlitzOrder ? 12 : meta?.optionTypeId,
    requiredMarketType: isBlitzOrder ? 'BLITZ' : undefined,
    deadtimeSec: meta?.deadtimeSec ?? undefined,
    profitPercent: meta?.profitPercent ?? undefined,
    profitPercentUpdatedAtMs: meta?.updatedAtMs,
    direction: signal.direction,
    entryAmount: rt.entryAmount,
    expiry: rt.expiry,
    latestPrice,
  };

  let transitionedToOpen = false;
  try {
    const placement = await executeBrokerOrder(session, orderReq, brokerNowMs);
    if (!placement.accepted) {
      rt.error = placement.error;
      // Record broker rejection explicitly instead of silently swallowing it
      rt.executedTrades.unshift({
        id: `rej-${crypto.randomUUID().slice(0, 8)}`,
        orderId: null,
        signalKey: `${assetDef.name}-${signal.direction}-${currCandleFrom}-rejected`,
        time: new Date(brokerNowMs).toISOString().slice(11, 19),
        timeframe: rt.timeframe,
        asset: assetDef.name,
        resolvedSymbol: assetDef.symbol,
        direction: signal.direction,
        entryPrice: latestPrice,
        amount: rt.entryAmount,
        expiry: rt.expiry,
        signals: [signal.reason],
        primarySignal: signal.direction,
        status: 'REJECTED',
        pnl: 0,
        error: placement.error,
        openedAtBrokerMs: brokerNowMs,
        openedAtBrokerIso: formatIsoSeconds(brokerNowMs),
        expiresAtSec: null,
        expiresAtBrokerIso: null,
        expiresAtTime: null,
        closedAtBrokerIso: formatIsoSeconds(brokerNowMs),
      });
      return false;
    }

    rt.error = null;
    rt.lastTradeTimeByAsset.set(assetDef.name, now);
    // Signal consumed — never reuse it for future entries
    rt.blitzMovementStates.delete(assetDef.name);

    const tradeId = `trade-${placement.orderId || crypto.randomUUID().slice(0, 8)}`;
    const tradeRecord: ExecutedTradeRecord = {
      id: tradeId,
      orderId: placement.orderId,
      signalKey: `${assetDef.name}-${signal.direction}-${placement.openedAtBrokerMs}`,
      time: new Date(placement.openedAtBrokerMs).toISOString().slice(11, 19),
      timeframe: rt.timeframe,
      asset: assetDef.name,
      resolvedSymbol: assetDef.symbol,
      direction: signal.direction,
      entryPrice: placement.entryPrice,
      amount: rt.entryAmount,
      expiry: rt.expiry,
      signals: [signal.reason],
      primarySignal: signal.direction,
      status: 'OPEN',
      pnl: 0,
      error: null,
      openedAtBrokerMs: placement.openedAtBrokerMs,
      openedAtBrokerIso: placement.openedAtBrokerIso,
      expiresAtSec: placement.expiresAtSec,
      expiresAtBrokerIso: placement.expiresAtBrokerIso,
      expiresAtTime: new Date(placement.expiresAtSec * 1000).toISOString().slice(11, 19),
      closedAtBrokerIso: null,
    };

    rt.executedTrades.unshift(tradeRecord);
    const openCount = rt.executedTrades.filter((t) => t.status === 'OPEN').length;
    if (openCount > rt.maxSimultaneousOpenTrades) {
      rt.maxSimultaneousOpenTrades = openCount;
    }

    // Hold central execution lock in OPEN phase until broker confirms final settlement
    const lockedOrderId = placement.orderId;
    transitionedToOpen = true;
    rt.executionLock = {
      phase: 'OPEN',
      asset: assetDef.name,
      orderId: lockedOrderId,
      direction: signal.direction,
      startedAtMs: placement.openedAtBrokerMs,
      openedCandleFrom: currCandleFrom,
      expiresAtSec: placement.expiresAtSec,
    };

    const releaseAndReevaluateAfterClose = (isStopTriggered: boolean) => {
      const previouslyBlockedAssets = Array.from(rt.signalsSeenWhileLocked);
      rt.signalsSeenWhileLocked.clear();
      // Purge all pre-close pending movements so stale signals from while the trade was open are never reused
      rt.blitzMovementStates.clear();

      if (rt.executionLock.orderId === lockedOrderId || rt.executionLock.phase !== 'IDLE') {
        rt.executionLock = createIdleExecutionLock();
      }

      if (!isStopTriggered && rt.status === 'ANALISANDO') {
        void evaluateFreshOpportunitiesAfterClose(session, rt, previouslyBlockedAssets);
      }
    };

    // Track settlement asynchronously until broker confirms WIN / LOSS / EMPATE
    placement.settlementPromise
      .then((outcome) => {
        tradeRecord.status = outcome.result;
        tradeRecord.pnl = outcome.pnl;
        tradeRecord.closedAtBrokerIso = outcome.closedAtBrokerIso;

        rt.tradesCount++;
        rt.sessionResult += outcome.pnl;

        if (outcome.result === 'WIN') {
          rt.winsCount++;
          rt.consecutiveLosses = 0;
        } else if (outcome.result === 'LOSS') {
          rt.consecutiveLosses++;
        }

        const stopped = checkRuntimeLimitsAndStop(rt);
        releaseAndReevaluateAfterClose(stopped);
      })
      .catch((err) => {
        // Ensure the central lock can never remain permanently deadlocked on unexpected settlement errors
        tradeRecord.status = 'REJECTED';
        tradeRecord.error = err instanceof Error ? err.message : 'Falha ao confirmar encerramento da operação.';
        tradeRecord.closedAtBrokerIso = formatIsoSeconds(getBrokerNowMs(session));
        rt.error = tradeRecord.error;
        releaseAndReevaluateAfterClose(false);
      });

    return true;
  } catch (err) {
    rt.error = err instanceof Error ? err.message : 'Falha ao processar ordem.';
    return false;
  } finally {
    rt.currentSendingCount = Math.max(0, rt.currentSendingCount - 1);
    // Release lock immediately ONLY if order was rejected/errored and never transitioned to OPEN
    if (!transitionedToOpen && rt.executionLock.phase === 'SENDING') {
      rt.signalsSeenWhileLocked.clear();
      rt.executionLock = createIdleExecutionLock();
    }
  }
}

export async function runScanCycle(
  session: InternalBrokerSession,
  rt: StrategyRuntime
): Promise<void> {
  if (rt.status !== 'ANALISANDO') return;

  const brokerNowMs = getBrokerNowMs(session);
  const byName = new Map(DEFAULT_SCANNED_ASSETS.map((a) => [a.name, a]));

  // 1. PRIORITY: Never abandon assets with an active pending movement or prepared next-candle SR order
  const pendingNames = Array.from(
    new Set([
      ...rt.blitzMovementStates.keys(),
      ...rt.pendingSrOrders.keys(),
    ])
  );
  for (const name of pendingNames) {
    if (rt.status !== 'ANALISANDO') return;
    const pendingDef = byName.get(name);
    if (!pendingDef) continue;
    await evaluateAndExecuteAsset(session, rt, pendingDef, brokerNowMs);
  }

  // 2. Advance round-robin display asset so scanning continues across all available assets
  const batchSize = isGuanyBlitzAuthorized(rt.timeframe, rt.expiry) ? 3 : 2;
  for (let s = 0; s < batchSize; s++) {
    if (rt.status !== 'ANALISANDO') return;
    rt.assetIndex = (rt.assetIndex + 1) % DEFAULT_SCANNED_ASSETS.length;
    const assetDef = DEFAULT_SCANNED_ASSETS[rt.assetIndex];
    rt.currentlyAnalyzingAsset = assetDef.name;
    rt.marketType = assetDef.isOtc ? 'OTC' : 'OPEN';
    rt.analyzedAssetsCount++;

    if (pendingNames.includes(assetDef.name)) continue;
    await evaluateAndExecuteAsset(session, rt, assetDef, brokerNowMs);
  }
}

export async function runStrategyScanCycleForTest(
  session: InternalBrokerSession
): Promise<void> {
  const rt = runtimes.get(session.token);
  if (!rt) return;
  await runScanCycle(session, rt);
}

export function getStrategyExecutionDiagnosticsForTest(
  session: InternalBrokerSession
): {
  phase: ExecutionLockPhase;
  activeAsset: string | null;
  activeOrderId: string | null;
  blockedSignalsWhileBusy: number;
  discardedStaleSignalsOnClose: number;
  maxSimultaneousOpenTrades: number;
  maxSimultaneousSendingOrders: number;
} | null {
  const rt = runtimes.get(session.token);
  if (!rt) return null;
  return {
    phase: rt.executionLock.phase,
    activeAsset: rt.executionLock.asset,
    activeOrderId: rt.executionLock.orderId,
    blockedSignalsWhileBusy: rt.blockedSignalsWhileBusy,
    discardedStaleSignalsOnClose: rt.discardedStaleSignalsOnClose,
    maxSimultaneousOpenTrades: rt.maxSimultaneousOpenTrades,
    maxSimultaneousSendingOrders: rt.maxSimultaneousSendingOrders,
  };
}

export function getSrExecutionAuditForTest(
  session: InternalBrokerSession
): {
  pendingAssets: string[];
  audit: SrExecutionAuditEntry[];
} | null {
  const rt = runtimes.get(session.token);
  if (!rt) return null;
  return {
    pendingAssets: Array.from(rt.pendingSrOrders.keys()),
    audit: [...rt.srExecutionAudit],
  };
}

export function startStrategy(
  session: InternalBrokerSession,
  params: {
    asset: string;
    timeframe: SupportedTimeframe;
    expiry: string;
    entryAmount: number;
    profitGoal?: number;
    stopLoss?: number;
    maxOps?: number;
    maxLosses?: number;
    marketHours?: MarketHoursMode;
  }
): PublicStrategyState {
  const limits: ExecutionLimits = {
    profitGoal: params.profitGoal && params.profitGoal > 0 ? params.profitGoal : 500,
    stopLoss: params.stopLoss && params.stopLoss > 0 ? params.stopLoss : 200,
    maxOps: params.maxOps && params.maxOps >= 1 ? Math.floor(params.maxOps) : 20,
    maxLosses: params.maxLosses && params.maxLosses >= 1 ? Math.floor(params.maxLosses) : 3,
    marketHours: params.marketHours ?? 'UTC',
  };

  // Stop any existing runtime
  stopStrategy(session.token);

  const rt = createEmptyRuntime(
    session.token,
    params.timeframe,
    params.expiry,
    params.entryAmount,
    limits,
    getBrokerNowMs(session)
  );
  rt.status = 'ANALISANDO';
  runtimes.set(session.token, rt);

  attachLiveCandleListener(session, rt);
  if (session.ws && session.ws.readyState === 1 /* WebSocket.OPEN */) {
    const stepSec = getTimeframeSec(rt.timeframe);
    void hydrateQuadcodeActiveMeta(session, rt).then(() => {
      if (rt.status !== 'ANALISANDO') return;
      for (const assetDef of DEFAULT_SCANNED_ASSETS) {
        const meta = rt.brokerAssetMeta.get(assetDef.name);
        if (meta && !meta.enabled) continue;
        const aid = Number(assetDef.activeId);
        if (!Number.isFinite(aid)) continue;
        subscribeQuadcodeCandleStream(session, rt, aid, stepSec);
        if (
          isGuanyBlitzAuthorized(rt.timeframe, rt.expiry) &&
          !rt.liveCandleAssets.has(assetDef.name) &&
          !rt.fetchingCandleAssets.has(assetDef.name)
        ) {
          rt.fetchingCandleAssets.add(assetDef.name);
          void fetchQuadcodeCandles(session, aid, stepSec, 60, getBrokerNowMs(session))
            .then((hist) => {
              if (hist && hist.length >= 8) {
                rt.assetCandles.set(assetDef.name, hist);
                rt.liveCandleAssets.add(assetDef.name);
                rt.lastCandleFetchByAsset.set(assetDef.name, Date.now());
              }
            })
            .finally(() => {
              rt.fetchingCandleAssets.delete(assetDef.name);
            });
        }
      }
    });
  }

  // Start continuous asset scanning loop (1.0s on S5 + 10s, 0.5s on SR to sync precisely with next-candle open)
  const scanIntervalMs = isGuanyBlitzAuthorized(rt.timeframe, rt.expiry) ? 1000 : 500;
  rt.scanInterval = setInterval(() => {
    void runScanCycle(session, rt);
  }, scanIntervalMs);

  // Run the first scan immediately
  void runScanCycle(session, rt);

  session.onCleanup = () => {
    destroyStrategySession(session.token);
  };

  return getStrategyPublicState(session);
}

export function pauseStrategy(session: InternalBrokerSession): PublicStrategyState {
  const rt = runtimes.get(session.token);
  if (!rt) {
    return getStrategyPublicState(session);
  }
  if (rt.status === 'PAUSADA') {
    rt.status = 'ANALISANDO';
    attachLiveCandleListener(session, rt);
    if (!rt.scanInterval) {
      const scanIntervalMs = isGuanyBlitzAuthorized(rt.timeframe, rt.expiry) ? 1000 : 500;
      rt.scanInterval = setInterval(() => {
        void runScanCycle(session, rt);
      }, scanIntervalMs);
    }
  } else if (rt.status !== 'INATIVA') {
    rt.status = 'PAUSADA';
    if (rt.scanInterval) {
      clearInterval(rt.scanInterval);
      rt.scanInterval = null;
    }
  }
  return getStrategyPublicState(session);
}

export function stopStrategy(sessionToken: string): void {
  const rt = runtimes.get(sessionToken);
  if (!rt) return;
  rt.status = 'INATIVA';
  rt.executionLock = createIdleExecutionLock();
  rt.signalsSeenWhileLocked.clear();
  rt.blitzMovementStates.clear();
  rt.pendingSrOrders.clear();
  rt.liveQuotes.clear();
  detachLiveCandleListener(rt);
  if (rt.scanInterval) {
    clearInterval(rt.scanInterval);
    rt.scanInterval = null;
  }
}

export function destroyStrategySession(sessionToken: string): void {
  stopStrategy(sessionToken);
  runtimes.delete(sessionToken);
}

export function getStrategyPublicState(session: InternalBrokerSession): PublicStrategyState {
  const rt = runtimes.get(session.token);
  const brokerTimeMs = getBrokerNowMs(session);
  const timeframe: SupportedTimeframe = rt?.timeframe ?? 'M1';
  const candlePeriodSec = getTimeframeSec(timeframe);
  const periodMs = candlePeriodSec * 1000;

  let candleStartMs = Math.floor(brokerTimeMs / periodMs) * periodMs;
  let candleEndMs = candleStartMs + periodMs;

  if (rt) {
    const activeCandles = rt.assetCandles.get(rt.currentlyAnalyzingAsset);
    const activeCandle = activeCandles?.[activeCandles.length - 1];
    if (activeCandle && activeCandle.to * 1000 > brokerTimeMs && activeCandle.from * 1000 <= brokerTimeMs) {
      candleStartMs = activeCandle.from * 1000;
      candleEndMs = activeCandle.to * 1000;
    }
  }

  return {
    status: rt?.status ?? 'INATIVA',
    currentlyAnalyzingAsset: rt?.currentlyAnalyzingAsset ?? DEFAULT_SCANNED_ASSETS[0].name,
    marketType: rt?.marketType ?? (DEFAULT_SCANNED_ASSETS[0].isOtc ? 'OTC' : 'OPEN'),
    analyzedAssetsCount: rt?.analyzedAssetsCount ?? 0,
    availableAssets: rt?.availableAssets ?? DEFAULT_SCANNED_ASSETS.map((a) => a.name),
    timeframe,
    expiry: rt?.expiry ?? '1 min',
    entryAmount: rt?.entryAmount ?? 50,
    brokerTimeMs,
    brokerTimeIso: formatIsoSeconds(brokerTimeMs),
    candlePeriodSec,
    candleStartMs,
    candleEndMs,
    executedTrades: rt?.executedTrades ?? [],
    sessionResult: rt?.sessionResult ?? 0,
    tradesCount: rt?.tradesCount ?? 0,
    winsCount: rt?.winsCount ?? 0,
    consecutiveLosses: rt?.consecutiveLosses ?? 0,
    autoStoppedReason: rt?.autoStoppedReason ?? null,
    balances: { ...session.balances },
    error: rt?.error ?? null,
  };
}

export function createTestStrategyRuntime(
  session: InternalBrokerSession,
  params: {
    asset?: string;
    timeframe: SupportedTimeframe;
    expiry?: string;
    entryAmount: number;
    limits?: Partial<ExecutionLimits>;
  }
): StrategyRuntime {
  stopStrategy(session.token);
  const rt = createEmptyRuntime(
    session.token,
    params.timeframe,
    params.expiry ?? '1 min',
    params.entryAmount,
    {
      profitGoal: params.limits?.profitGoal ?? 500,
      stopLoss: params.limits?.stopLoss ?? 200,
      maxOps: params.limits?.maxOps ?? 20,
      maxLosses: params.limits?.maxLosses ?? 3,
      marketHours: params.limits?.marketHours ?? 'UTC',
    }
  );
  rt.status = 'ANALISANDO';
  runtimes.set(session.token, rt);
  return rt;
}
