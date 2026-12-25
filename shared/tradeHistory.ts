export type HistoryTradeStatus = 'OPEN' | 'WIN' | 'LOSS' | 'EMPATE';

export interface HistoryTradeSource {
  id: string;
  orderId: string | null;
  time: string;
  timeframe: string;
  asset: string;
  resolvedSymbol: string;
  direction: 'CALL' | 'PUT';
  amount: number;
  expiry: string;
  status: HistoryTradeStatus | 'REJECTED';
  pnl: number;
  expiresAtSec: number | null;
  expiresAtTime: string | null;
}

export interface TradeHistoryItem {
  id: string;
  orderId: string | null;
  time: string;
  timeframe: string;
  asset: string;
  direction: string;
  entry: number;
  expiry: string;
  expiresAtSec: number | null;
  expiresAtTime: string | null;
  status: HistoryTradeStatus;
  amount: number;
}

export function computeRemainingSeconds(
  expiresAtSec: number | null,
  estimatedBrokerNowMs: number
): number {
  if (expiresAtSec === null || !Number.isFinite(expiresAtSec) || expiresAtSec <= 0) {
    return 0;
  }
  const diffMs = expiresAtSec * 1000 - estimatedBrokerNowMs;
  if (diffMs <= 0) return 0;
  return Math.ceil(diffMs / 1000);
}

export function formatCountdown(remainingSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(remainingSec) ? remainingSec : 0));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function syncExecutedTradesToHistory(
  executedTrades: HistoryTradeSource[]
): TradeHistoryItem[] {
  const seenKeys = new Set<string>();
  const mapped: TradeHistoryItem[] = [];

  for (const t of executedTrades) {
    if (
      t.status !== 'OPEN' &&
      t.status !== 'WIN' &&
      t.status !== 'LOSS' &&
      t.status !== 'EMPATE'
    ) {
      continue;
    }

    const dedupKey = t.orderId ? `order:${t.orderId}` : `id:${t.id}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    mapped.push({
      id: t.orderId ? `order-${t.orderId}` : t.id,
      orderId: t.orderId,
      time: t.time,
      timeframe: t.timeframe,
      asset: t.resolvedSymbol || t.asset,
      direction: t.direction,
      entry: t.amount,
      expiry: t.expiry,
      expiresAtSec: t.expiresAtSec ?? null,
      expiresAtTime: t.expiresAtTime ?? null,
      status: t.status,
      amount: t.status === 'EMPATE' ? 0 : Math.abs(t.pnl),
    });
  }

  return mapped;
}
