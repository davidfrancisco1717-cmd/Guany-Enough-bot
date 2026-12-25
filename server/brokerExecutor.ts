import crypto from 'node:crypto';
import WebSocket from 'ws';
import {
  getBrokerNowMs,
  refreshDerivBalances,
  refreshQuadcodeBalances,
  type InternalBrokerSession,
} from './brokerAuth.ts';

export interface OrderExecutionRequest {
  asset: string;
  resolvedSymbol: string;
  activeId: number | string;
  optionTypeId?: 1 | 3 | 12;
  requiredMarketType?: 'BLITZ';
  deadtimeSec?: number;
  profitPercent?: number | null;
  profitPercentUpdatedAtMs?: number;
  direction: 'CALL' | 'PUT';
  entryAmount: number;
  expiry: string;
  latestPrice: number | null;
  onUpdate?: (patch: { entryPrice?: number; expiresAtSec?: number }) => void;
}

export function extractProfitPercentFromActive(active: Record<string, unknown>): number | null {
  const optionMeta =
    active.option && typeof active.option === 'object'
      ? (active.option as Record<string, unknown>)
      : null;
  const profitObj =
    optionMeta?.profit && typeof optionMeta.profit === 'object'
      ? (optionMeta.profit as Record<string, unknown>)
      : active.profit && typeof active.profit === 'object'
        ? (active.profit as Record<string, unknown>)
        : null;

  const rawCommission =
    profitObj?.commission ?? optionMeta?.commission ?? active.commission ?? null;

  if (rawCommission === null || rawCommission === undefined || rawCommission === '') {
    return null;
  }

  const commission = Number(rawCommission);
  if (!Number.isFinite(commission) || commission < 0 || commission >= 100) {
    return null;
  }

  return Math.round(100 - commission);
}

export async function fetchQuadcodeActiveOptionMeta(
  ws: WebSocket,
  activeId: number,
  preferredOptionTypeId: 1 | 3 | 12,
  blitzOnly = false
): Promise<{
  profitPercent: number | null;
  deadtimeSec: number | null;
  optionTypeId: 1 | 3 | 12;
  marketAvailable: boolean;
}> {
  const strictBlitz = blitzOnly || preferredOptionTypeId === 12;
  return new Promise((resolve) => {
    const reqId = `meta-init-${activeId}-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const timer = setTimeout(() => {
      cleanup();
      resolve({
        profitPercent: null,
        deadtimeSec: null,
        optionTypeId: strictBlitz ? 12 : preferredOptionTypeId,
        marketAvailable: false,
      });
    }, 3500);

    const onCloseOrError = () => {
      cleanup();
      resolve({
        profitPercent: null,
        deadtimeSec: null,
        optionTypeId: strictBlitz ? 12 : preferredOptionTypeId,
        marketAvailable: false,
      });
    };

    const onMsg = (raw: WebSocket.RawData) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      if (parsed.request_id !== reqId && parsed.name !== 'initialization-data') return;
      cleanup();

      const rawMsg =
        parsed.msg && typeof parsed.msg === 'object' ? (parsed.msg as Record<string, unknown>) : null;
      const root =
        rawMsg?.result && typeof rawMsg.result === 'object'
          ? (rawMsg.result as Record<string, unknown>)
          : rawMsg;

      if (!root) {
        resolve({
          profitPercent: null,
          deadtimeSec: null,
          optionTypeId: strictBlitz ? 12 : preferredOptionTypeId,
          marketAvailable: false,
        });
        return;
      }

      // STRICT BLITZ MODE: inspect ONLY root.blitz; NEVER fall back to Turbo, Binary, or Digital
      const orderedGroups: Array<{ grp: unknown; typeId: 1 | 3 | 12 }> = strictBlitz
        ? [{ grp: root.blitz, typeId: 12 }]
        : preferredOptionTypeId === 3
          ? [
              { grp: root.turbo, typeId: 3 },
              { grp: root.binary, typeId: 1 },
            ]
          : [
              { grp: root.binary, typeId: 1 },
              { grp: root.turbo, typeId: 3 },
            ];

      for (const { grp, typeId } of orderedGroups) {
        if (!grp || typeof grp !== 'object') continue;
        const actives = (grp as Record<string, unknown>).actives as
          | Record<string, Record<string, unknown>>
          | undefined;
        if (!actives || typeof actives !== 'object') continue;

        const direct = actives[String(activeId)];
        const matched =
          direct ??
          Object.values(actives).find((item) => item && Number(item.id) === activeId);

        if (!matched || typeof matched !== 'object') continue;
        if (matched.enabled === false || matched.is_suspended === true) continue;

        const profitPercent = extractProfitPercentFromActive(matched);
        const opt =
          matched.option && typeof matched.option === 'object'
            ? (matched.option as Record<string, unknown>)
            : null;
        const deadtime = Number(opt?.deadtime);

        if (profitPercent !== null) {
          resolve({
            profitPercent,
            deadtimeSec: Number.isFinite(deadtime) ? deadtime : null,
            optionTypeId: typeId,
            marketAvailable: true,
          });
          return;
        }
      }

      resolve({
        profitPercent: null,
        deadtimeSec: null,
        optionTypeId: strictBlitz ? 12 : preferredOptionTypeId,
        marketAvailable: false,
      });
    };

    const cleanup = () => {
      clearTimeout(timer);
      ws.off('message', onMsg);
      ws.off('close', onCloseOrError);
      ws.off('error', onCloseOrError);
    };

    ws.on('message', onMsg);
    ws.on('close', onCloseOrError);
    ws.on('error', onCloseOrError);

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
      cleanup();
      resolve({
        profitPercent: null,
        deadtimeSec: null,
        optionTypeId: strictBlitz ? 12 : preferredOptionTypeId,
        marketAvailable: false,
      });
    }
  });
}

export interface OrderSettlementOutcome {
  result: 'WIN' | 'LOSS' | 'EMPATE';
  pnl: number;
  closedAtBrokerIso: string;
}

export type OrderPlacementResult =
  | {
      accepted: true;
      orderId: string;
      entryPrice: number;
      expiresAtSec: number;
      expiresAtBrokerIso: string;
      openedAtBrokerMs: number;
      openedAtBrokerIso: string;
      settlementPromise: Promise<OrderSettlementOutcome>;
      cancelTracking: () => void;
    }
  | {
      accepted: false;
      error: string;
    };

export function parseExpirySeconds(expiry: string): number {
  const normalized = expiry.trim().toLowerCase();
  const match = normalized.match(/(\d+(?:[.,]\d+)?)/);
  if (!match) return 60;
  const rawVal = Number(match[1].replace(',', '.'));
  if (!Number.isFinite(rawVal) || rawVal <= 0) return 60;

  const isSeconds = /\b(seg|segundo|segundos|sec|secs|second|seconds|s)\b/.test(normalized) || /^\d+s$/.test(normalized);
  if (isSeconds) {
    return Math.min(3600, Math.max(1, Math.round(rawVal)));
  }

  return Math.min(3600, Math.max(60, Math.round(rawVal * 60)));
}

export function parseExpiryMinutes(expiry: string): number {
  const seconds = parseExpirySeconds(expiry);
  if (seconds < 60) return 1;
  return Math.min(60, Math.max(1, Math.round(seconds / 60)));
}

export function computeQuadcodeExpirationSec(
  brokerNowMs: number,
  expiryMinutes: number,
  deadtimeSec = 30
): number {
  const nowSec = Math.floor(brokerNowMs / 1000);
  const periodSec = Math.max(60, expiryMinutes * 60);
  let expired = (Math.floor(nowSec / periodSec) + 1) * periodSec;
  while (expired - nowSec <= deadtimeSec) {
    expired += 60;
  }
  return expired;
}

async function placeQuadcodeOrder(
  session: InternalBrokerSession,
  req: OrderExecutionRequest,
  brokerNowMs: number
): Promise<OrderPlacementResult> {
  const ws = session.ws;
  if (!ws || ws.readyState !== WebSocket.OPEN) {
    return {
      accepted: false,
      error: `Ligação WebSocket com ${session.broker} fechada para envio da ordem.`,
    };
  }

  let balanceId = session.balanceIds[session.accountType];
  if (balanceId === undefined || balanceId === null) {
    await refreshQuadcodeBalances(session);
    balanceId = session.balanceIds[session.accountType];
  }
  if (balanceId === undefined || balanceId === null) {
    return {
      accepted: false,
      error: `ID do saldo ${session.accountType} indisponível na ${session.broker}.`,
    };
  }

  const numericActiveId = Number(req.activeId);
  if (!Number.isFinite(numericActiveId)) {
    return {
      accepted: false,
      error: `ID do ativo inválido para ${req.asset} na ${session.broker}.`,
    };
  }

  const expirySeconds = parseExpirySeconds(req.expiry);
  const expiryMinutes = parseExpiryMinutes(req.expiry);
  const blitzOnly = req.requiredMarketType === 'BLITZ' || req.optionTypeId === 12;

  if (blitzOnly && req.optionTypeId !== undefined && req.optionTypeId !== 12) {
    return {
      accepted: false,
      error: `Ordem bloqueada: o ativo ${req.resolvedSymbol} não pertence ao mercado BLITZ (option_type_id=${req.optionTypeId}).`,
    };
  }

  let optionTypeId: 1 | 3 | 12 = blitzOnly
    ? 12
    : (req.optionTypeId ?? (expiryMinutes <= 5 ? 3 : 1));
  let deadtimeSec = req.deadtimeSec ?? (blitzOnly ? 0 : 30);
  let profitPercent =
    req.profitPercent !== undefined &&
    req.profitPercent !== null &&
    Number.isFinite(req.profitPercent)
      ? Math.round(req.profitPercent)
      : null;

  const isStaleProfit =
    !req.profitPercentUpdatedAtMs || Date.now() - req.profitPercentUpdatedAtMs > 30_000;

  if (profitPercent === null || isStaleProfit) {
    const liveMeta = await fetchQuadcodeActiveOptionMeta(ws, numericActiveId, optionTypeId, blitzOnly);
    if (blitzOnly && (!liveMeta.marketAvailable || liveMeta.optionTypeId !== 12)) {
      return {
        accepted: false,
        error: `Mercado BLITZ indisponível para ${req.resolvedSymbol} (${req.asset}) na corretora ${session.broker}.`,
      };
    }
    if (liveMeta.profitPercent !== null) {
      profitPercent = liveMeta.profitPercent;
      optionTypeId = blitzOnly ? 12 : liveMeta.optionTypeId;
    }
    if (liveMeta.deadtimeSec !== null) {
      deadtimeSec = liveMeta.deadtimeSec;
    }
  }

  if (blitzOnly && optionTypeId !== 12) {
    return {
      accepted: false,
      error: `Ordem bloqueada: conversão fora do mercado BLITZ não permitida para ${req.resolvedSymbol}.`,
    };
  }

  if (profitPercent === null || !Number.isFinite(profitPercent) || profitPercent <= 0) {
    return {
      accepted: false,
      error: blitzOnly
        ? `A corretora (${session.broker}) não forneceu profit_percent válido no mercado BLITZ para ${req.resolvedSymbol} (${req.asset}).`
        : `A corretora (${session.broker}) não forneceu profit_percent válido para ${req.resolvedSymbol} (${req.asset}).`,
    };
  }

  const latestBrokerNowMs = getBrokerNowMs(session) || brokerNowMs;
  const expired =
    blitzOnly || expirySeconds < 60
      ? Math.floor(latestBrokerNowMs / 1000) + expirySeconds
      : computeQuadcodeExpirationSec(latestBrokerNowMs, expiryMinutes, deadtimeSec);
  const reqId = `open-opt-${crypto.randomUUID()}`;

  const placement = await new Promise<
    | { ok: true; orderId: string; entryPrice: number; openedAtBrokerMs: number; expiredSec: number }
    | { ok: false; error: string }
  >((resolve) => {
    let done = false;

    const finishPlacement = (
      outcome:
        | { ok: true; orderId: string; entryPrice: number; openedAtBrokerMs: number; expiredSec: number }
        | { ok: false; error: string }
    ) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      ws.off('message', onMsg);
      ws.off('close', onWsClose);
      ws.off('error', onWsError);
      resolve(outcome);
    };

    const timer = setTimeout(() => {
      finishPlacement({
        ok: false,
        error: `Tempo limite excedido ao aguardar confirmação da ordem na ${session.broker}.`,
      });
    }, 8000);

    const onWsClose = () => {
      finishPlacement({
        ok: false,
        error: `Ligação WebSocket com ${session.broker} encerrada ao aguardar confirmação da ordem.`,
      });
    };

    const onWsError = () => {
      finishPlacement({
        ok: false,
        error: `Erro WebSocket na ${session.broker} ao enviar a ordem.`,
      });
    };

    function onMsg(raw: WebSocket.RawData) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      if (parsed.request_id !== reqId) return;

      const status = parsed.status !== undefined ? Number(parsed.status) : 2000;
      const msg = (parsed.msg && typeof parsed.msg === 'object' ? parsed.msg : {}) as Record<
        string,
        unknown
      >;

      const hasFailureFlag =
        status !== 2000 ||
        parsed.msg === false ||
        msg.isSuccessful === false ||
        msg.success === false ||
        msg.is_successful === false ||
        typeof msg.error === 'string';

      if (hasFailureFlag) {
        const errMsg =
          (typeof msg.message === 'string' && msg.message) ||
          (typeof msg.reason === 'string' && msg.reason) ||
          (typeof msg.error === 'string' && msg.error) ||
          (typeof parsed.msg === 'string' && parsed.msg) ||
          `Ordem rejeitada pela corretora (${session.broker}, status ${status}).`;
        finishPlacement({ ok: false, error: errMsg });
        return;
      }

      const rawId = msg.id ?? msg.option_id;
      if (rawId === undefined || rawId === null) {
        finishPlacement({
          ok: false,
          error: `Resposta da ${session.broker} sem identificador de ordem confirmada.`,
        });
        return;
      }

      const entryPrice = Number(msg.value ?? msg.open_price ?? req.latestPrice ?? 0);
      const rawCreated = Number(msg.created ?? msg.open_time ?? 0);
      const openedAtBrokerMs =
        Number.isFinite(rawCreated) && rawCreated > 0
          ? rawCreated > 1e12
            ? rawCreated
            : rawCreated * 1000
          : getBrokerNowMs(session) || latestBrokerNowMs;
      const rawExpiredSec = Number(msg.expired ?? expired);

      finishPlacement({
        ok: true,
        orderId: String(rawId),
        entryPrice: Number.isFinite(entryPrice) ? entryPrice : 0,
        openedAtBrokerMs,
        expiredSec: Number.isFinite(rawExpiredSec) && rawExpiredSec > 0 ? rawExpiredSec : expired,
      });
    }

    ws.on('message', onMsg);
    ws.on('close', onWsClose);
    ws.on('error', onWsError);

    try {
      const requestBody: Record<string, unknown> = {
        user_balance_id: Number.isFinite(Number(balanceId)) ? Number(balanceId) : balanceId,
        active_id: numericActiveId,
        option_type_id: optionTypeId,
        direction: req.direction.toLowerCase(),
        expired,
        price: req.entryAmount,
        profit_percent: profitPercent,
      };
      if (optionTypeId === 12) {
        requestBody.expiration_size = expirySeconds;
      }
      ws.send(
        JSON.stringify({
          name: 'sendMessage',
          request_id: reqId,
          msg: {
            name: 'binary-options.open-option',
            version: '2.0',
            body: requestBody,
          },
        })
      );
    } catch (err) {
      finishPlacement({
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : `Falha ao transmitir pedido OpenOptionRequestV2 para ${session.broker}.`,
      });
    }
  });

  if (!placement.ok) {
    return { accepted: false, error: placement.error };
  }

  const confirmedOrderId = placement.orderId;
  const confirmedEntryPrice = placement.entryPrice;
  const confirmedOpenedAtMs = placement.openedAtBrokerMs;
  const confirmedExpiredSec = placement.expiredSec;

  // Update cached balance optimistically while awaiting broker's balance-changed / refresh
  const currentBal = session.balances[session.accountType] ?? 0;
  if (Number.isFinite(currentBal)) {
    session.balances[session.accountType] = Math.max(0, currentBal - req.entryAmount);
  }

  let cleanupTracker = () => {};
  const waitMs = Math.max(15000, (confirmedExpiredSec - Math.floor(brokerNowMs / 1000) + 25) * 1000);

  const settlementPromise = new Promise<OrderSettlementOutcome>((resolve) => {
    let settled = false;

    const finish = (outcome: OrderSettlementOutcome) => {
      if (settled) return;
      settled = true;
      cleanupTracker();
      void refreshQuadcodeBalances(session);
      resolve(outcome);
    };

    const timer = setTimeout(() => {
      // Fallback: if no socket-option-closed received well past expiry, stop waiting
      finish({
        result: 'LOSS',
        pnl: -req.entryAmount,
        closedAtBrokerIso: new Date(getBrokerNowMs(session)).toISOString(),
      });
    }, waitMs);

    function onSettlementMsg(raw: WebSocket.RawData) {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      if (
        (parsed.name !== 'socket-option-closed' && parsed.name !== 'option-closed') ||
        !parsed.msg ||
        typeof parsed.msg !== 'object'
      ) {
        return;
      }

      const m = parsed.msg as Record<string, unknown>;
      if (parsed.name === 'option-closed' && m.win === undefined) return;
      const closedId = m.id ?? m.option_id;
      if (String(closedId) !== confirmedOrderId) return;

      const winFlag = String(m.win ?? '').toLowerCase();
      const stake = Number(m.price ?? req.entryAmount);
      const winAmount = Number(m.win_amount ?? 0);
      const explicitProfit = Number(m.profit_amount);

      let pnl = -stake;
      let result: 'WIN' | 'LOSS' | 'EMPATE' = 'LOSS';

      if (winFlag === 'win') {
        result = 'WIN';
        if (Number.isFinite(winAmount) && winAmount > stake) {
          pnl = Number((winAmount - stake).toFixed(2));
        } else if (Number.isFinite(explicitProfit) && explicitProfit > 0) {
          pnl = Number(explicitProfit.toFixed(2));
        } else {
          pnl = Number((stake * 0.85).toFixed(2));
        }
      } else if (winFlag === 'equal' || winFlag === 'tie' || winFlag === 'draw') {
        result = 'EMPATE';
        pnl = 0;
      } else {
        result = 'LOSS';
        pnl = -Number(stake.toFixed(2));
      }

      finish({
        result,
        pnl,
        closedAtBrokerIso: new Date(getBrokerNowMs(session)).toISOString(),
      });
    }

    ws.on('message', onSettlementMsg);
    cleanupTracker = () => {
      clearTimeout(timer);
      ws.off('message', onSettlementMsg);
    };
  });

  return {
    accepted: true,
    orderId: confirmedOrderId,
    entryPrice: confirmedEntryPrice,
    expiresAtSec: confirmedExpiredSec,
    expiresAtBrokerIso: new Date(confirmedExpiredSec * 1000).toISOString(),
    openedAtBrokerMs: confirmedOpenedAtMs,
    openedAtBrokerIso: new Date(confirmedOpenedAtMs).toISOString(),
    settlementPromise,
    cancelTracking: cleanupTracker,
  };
}

async function fetchDerivAuthenticatedWsUrl(session: InternalBrokerSession): Promise<string> {
  if (!session.derivToken) {
    throw new Error('Token de acesso da Deriv não disponível na sessão atual.');
  }
  const accountId = session.balanceIds[session.accountType] ?? session.accountSelected;
  if (!accountId) {
    throw new Error(`Conta ${session.accountType} não encontrada na Deriv.`);
  }

  const res = await fetch(
    `https://api.derivws.com/trading/v1/options/accounts/${encodeURIComponent(String(accountId))}/otp`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.derivToken}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    }
  );

  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const data = (body.data && typeof body.data === 'object' ? body.data : body) as Record<
    string,
    unknown
  >;
  const wsUrl =
    (typeof data.websocket_url === 'string' && data.websocket_url) ||
    (typeof body.websocket_url === 'string' && body.websocket_url) ||
    '';

  if (!res.ok || !wsUrl) {
    const msg =
      typeof body.message === 'string' && body.message
        ? body.message
        : `Não foi possível obter canal autenticado OTP da Deriv (${res.status}).`;
    throw new Error(msg);
  }

  return wsUrl;
}

async function placeDerivOrder(
  session: InternalBrokerSession,
  req: OrderExecutionRequest,
  brokerNowMs: number
): Promise<OrderPlacementResult> {
  let wsUrl: string;
  try {
    wsUrl = await fetchDerivAuthenticatedWsUrl(session);
  } catch (err) {
    return {
      accepted: false,
      error: err instanceof Error ? err.message : 'Falha ao autenticar canal de ordens da Deriv.',
    };
  }

  const expiryMinutes = parseExpiryMinutes(req.expiry);
  const ws = new WebSocket(wsUrl);

  const placement = await new Promise<
    | { ok: true; contractId: string; entryPrice: number; openedAtBrokerMs: number; expiresAtSec: number }
    | { ok: false; error: string }
  >((resolve) => {
    let settled = false;
    let askPrice = req.entryAmount;
    let proposalDateExpirySec: number | null = null;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          ws.close();
        } catch {
          // ignore
        }
        resolve({ ok: false, error: 'Tempo limite excedido ao enviar ordem para a Deriv.' });
      }
    }, 10000);

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // ignore
      }
      resolve({ ok: false, error: message });
    };

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          proposal: 1,
          amount: req.entryAmount,
          basis: 'stake',
          contract_type: req.direction,
          currency: session.currency || 'USD',
          duration: parseExpirySeconds(req.expiry) < 60 ? parseExpirySeconds(req.expiry) : expiryMinutes,
          duration_unit: parseExpirySeconds(req.expiry) < 60 ? 's' : 'm',
          underlying_symbol: req.resolvedSymbol,
        })
      );
    });

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.error && typeof msg.error === 'object') {
        const e = msg.error as Record<string, unknown>;
        fail(typeof e.message === 'string' ? e.message : 'Ordem rejeitada pela Deriv.');
        return;
      }

      if (msg.msg_type === 'proposal' && msg.proposal && typeof msg.proposal === 'object') {
        const prop = msg.proposal as Record<string, unknown>;
        const proposalId = String(prop.id ?? '');
        askPrice = Number(prop.ask_price ?? req.entryAmount);
        const propExpiry = Number(prop.date_expiry);
        if (Number.isFinite(propExpiry) && propExpiry > 0) {
          proposalDateExpirySec = propExpiry;
        }
        if (!proposalId) {
          fail('Proposta da Deriv sem identificador válido.');
          return;
        }
        ws.send(JSON.stringify({ buy: proposalId, price: askPrice }));
        return;
      }

      if (msg.msg_type === 'buy' && msg.buy && typeof msg.buy === 'object') {
        const buy = msg.buy as Record<string, unknown>;
        const contractId = String(buy.contract_id ?? '');
        if (!contractId) {
          fail('Compra na Deriv sem contract_id confirmado.');
          return;
        }
        if (buy.balance_after !== undefined && Number.isFinite(Number(buy.balance_after))) {
          session.balances[session.accountType] = Number(buy.balance_after);
        }
        const startTimeSec = Number(buy.start_time ?? buy.purchase_time);
        const openedAtBrokerMs =
          Number.isFinite(startTimeSec) && startTimeSec > 0 ? startTimeSec * 1000 : brokerNowMs;
        const buyDateExpiry = Number(buy.date_expiry);
        const expiresAtSec =
          Number.isFinite(buyDateExpiry) && buyDateExpiry > 0
            ? buyDateExpiry
            : proposalDateExpirySec ?? Math.floor(openedAtBrokerMs / 1000) + parseExpirySeconds(req.expiry);
        settled = true;
        clearTimeout(timer);
        resolve({
          ok: true,
          contractId,
          entryPrice: Number(req.latestPrice ?? 0),
          openedAtBrokerMs,
          expiresAtSec,
        });
      }
    });

    ws.on('error', () => {
      fail('Erro na ligação WebSocket de execução com a Deriv.');
    });
  });

  if (!placement.ok) {
    return { accepted: false, error: placement.error };
  }

  const waitMs = Math.max(20000, (parseExpirySeconds(req.expiry) + 25) * 1000);

  let cleanupTracker = () => {};
  const settlementPromise = new Promise<OrderSettlementOutcome>((resolve) => {
    let settled = false;

    const finish = (outcome: OrderSettlementOutcome) => {
      if (settled) return;
      settled = true;
      cleanupTracker();
      void refreshDerivBalances(session);
      resolve(outcome);
    };

    const timer = setTimeout(() => {
      finish({
        result: 'LOSS',
        pnl: -req.entryAmount,
        closedAtBrokerIso: new Date(getBrokerNowMs(session)).toISOString(),
      });
    }, waitMs);

    const onMessage = (raw: WebSocket.RawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      if (
        msg.msg_type === 'proposal_open_contract' &&
        msg.proposal_open_contract &&
        typeof msg.proposal_open_contract === 'object'
      ) {
        const poc = msg.proposal_open_contract as Record<string, unknown>;
        if (String(poc.contract_id) !== placement.contractId) return;

        const entrySpot = Number(poc.entry_spot);
        const pocExpiry = Number(poc.date_expiry);
        const updatePatch: { entryPrice?: number; expiresAtSec?: number } = {};
        if (Number.isFinite(entrySpot) && entrySpot > 0 && placement.entryPrice === 0) {
          placement.entryPrice = entrySpot;
          updatePatch.entryPrice = entrySpot;
        }
        if (Number.isFinite(pocExpiry) && pocExpiry > 0 && pocExpiry !== placement.expiresAtSec) {
          placement.expiresAtSec = pocExpiry;
          updatePatch.expiresAtSec = pocExpiry;
        }
        if (req.onUpdate && (updatePatch.entryPrice !== undefined || updatePatch.expiresAtSec !== undefined)) {
          req.onUpdate(updatePatch);
        }

        const statusStr = String(poc.status ?? '').toLowerCase();
        const isSold =
          poc.is_sold === 1 ||
          poc.is_sold === true ||
          statusStr === 'won' ||
          statusStr === 'lost' ||
          statusStr === 'tie';
        if (!isSold) return;

        const profit = Number(poc.profit ?? 0);
        let result: 'WIN' | 'LOSS' | 'EMPATE' = 'LOSS';
        if (
          statusStr === 'tie' ||
          (Math.abs(profit) < 1e-8 && statusStr !== 'won' && statusStr !== 'lost')
        ) {
          result = 'EMPATE';
        } else if (statusStr === 'won' || profit > 0) {
          result = 'WIN';
        } else {
          result = 'LOSS';
        }

        finish({
          result,
          pnl: result === 'EMPATE' ? 0 : Number(profit.toFixed(2)),
          closedAtBrokerIso: new Date(getBrokerNowMs(session)).toISOString(),
        });
      }
    };

    ws.on('message', onMessage);
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          proposal_open_contract: 1,
          contract_id: Number.isFinite(Number(placement.contractId))
            ? Number(placement.contractId)
            : placement.contractId,
          subscribe: 1,
        })
      );
    }

    cleanupTracker = () => {
      clearTimeout(timer);
      ws.off('message', onMessage);
      try {
        if (ws.readyState === WebSocket.OPEN) {
          ws.close();
        }
      } catch {
        // ignore
      }
    };
  });

  return {
    accepted: true,
    orderId: placement.contractId,
    entryPrice: placement.entryPrice,
    expiresAtSec: placement.expiresAtSec,
    expiresAtBrokerIso: new Date(placement.expiresAtSec * 1000).toISOString(),
    openedAtBrokerMs: placement.openedAtBrokerMs,
    openedAtBrokerIso: new Date(placement.openedAtBrokerMs).toISOString(),
    settlementPromise,
    cancelTracking: cleanupTracker,
  };
}

export async function executeBrokerOrder(
  session: InternalBrokerSession,
  req: OrderExecutionRequest,
  brokerNowMs: number
): Promise<OrderPlacementResult> {
  if (!session.sessionActive) {
    return { accepted: false, error: 'Sessão da corretora não está ativa.' };
  }

  const available = session.balances[session.accountType] ?? 0;
  if (!Number.isFinite(available) || available < req.entryAmount) {
    return {
      accepted: false,
      error: `Saldo insuficiente na conta ${session.accountType} (${available.toFixed(2)} < ${req.entryAmount.toFixed(2)}).`,
    };
  }

  if (session.broker === 'Deriv') {
    if (req.requiredMarketType === 'BLITZ' || req.optionTypeId === 12) {
      return {
        accepted: false,
        error: 'O mercado BLITZ não está disponível na corretora Deriv.',
      };
    }
    return placeDerivOrder(session, req, brokerNowMs);
  }

  if (session.ws) {
    return placeQuadcodeOrder(session, req, brokerNowMs);
  }

  return {
    accepted: false,
    error: `A corretora ${session.broker} não suporta execução automática direta nesta sessão.`,
  };
}
