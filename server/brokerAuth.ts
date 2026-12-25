import crypto from 'node:crypto';
import WebSocket from 'ws';

export type AccountType = 'DEMO' | 'REAL' | 'TOURNAMENT';

export interface PublicBrokerSession {
  sessionActive: boolean;
  platformOpen: boolean;
  broker: string;
  platformUrl: string;
  accountSelected: string;
  accountId: string | number | null;
  accountType: AccountType;
  currency: string;
  balances: Record<AccountType, number>;
  balanceIds: Partial<Record<AccountType, string | number>>;
  availableBalance: number;
  connectedAt: string;
  lastVerifiedAt: string;
}

export interface InternalBrokerSession {
  token: string;
  broker: string;
  platformUrl: string;
  accountSelected: string;
  accountType: AccountType;
  currency: string;
  balances: Record<AccountType, number>;
  balanceIds: Partial<Record<AccountType, string | number>>;
  ws: WebSocket | null;
  derivToken?: string;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
  brokerTimeMs: number;
  brokerTimeOffsetMs: number;
  sessionActive: boolean;
  platformOpen: boolean;
  connectedAt: string;
  lastVerifiedAt: string;
  onCleanup?: () => void;
}

interface QuadcodeBrokerConfig {
  kind: 'quadcode';
  authUrl: string;
  verify2faUrl: string;
  wsUrl: string;
  origin: string;
  platformUrl: string;
}

interface DerivBrokerConfig {
  kind: 'deriv';
  accountsUrl: string;
  platformUrl: string;
}

interface BinomoBrokerConfig {
  kind: 'binomo';
  authUrl: string;
  balancesUrl: string;
  platformUrl: string;
}

interface BrowserChallengeBrokerConfig {
  kind: 'browser_challenge';
  platformUrl: string;
  reason: string;
}

type BrokerConfig =
  | QuadcodeBrokerConfig
  | DerivBrokerConfig
  | BinomoBrokerConfig
  | BrowserChallengeBrokerConfig;

const BROKER_REGISTRY: Record<string, BrokerConfig> = {
  Zafirion: {
    kind: 'quadcode',
    authUrl: 'https://auth.trade.safirion.com/api/v2/login',
    verify2faUrl: 'https://auth.trade.safirion.com/api/v2/verify/2fa',
    wsUrl: 'wss://ws.trade.safirion.com/echo/websocket',
    origin: 'https://trade.safirion.com',
    platformUrl: 'https://trade.safirion.com/traderoom',
  },
  AVALON: {
    kind: 'quadcode',
    authUrl: 'https://auth.trade.avalonbroker.com/api/v2/login',
    verify2faUrl: 'https://auth.trade.avalonbroker.com/api/v2/verify/2fa',
    wsUrl: 'wss://ws.trade.avalonbroker.com/echo/websocket',
    origin: 'https://trade.avalonbroker.com',
    platformUrl: 'https://trade.avalonbroker.com/traderoom',
  },
  Bullex: {
    kind: 'quadcode',
    authUrl: 'https://auth.trade.bull-ex.com/api/v2/login',
    verify2faUrl: 'https://auth.trade.bull-ex.com/api/v2/verify/2fa',
    wsUrl: 'wss://ws.trade.bull-ex.com/echo/websocket',
    origin: 'https://trade.bull-ex.com',
    platformUrl: 'https://trade.bull-ex.com/traderoom',
  },
  Polarium: {
    kind: 'quadcode',
    authUrl: 'https://auth.trade.polariumbroker.com/api/v2/login',
    verify2faUrl: 'https://auth.trade.polariumbroker.com/api/v2/verify/2fa',
    wsUrl: 'wss://ws.trade.polariumbroker.com/echo/websocket',
    origin: 'https://trade.polariumbroker.com',
    platformUrl: 'https://trade.polariumbroker.com/traderoom',
  },
  Exnova: {
    kind: 'quadcode',
    authUrl: 'https://auth.trade.exnova.com/api/v2/login',
    verify2faUrl: 'https://auth.trade.exnova.com/api/v2/verify/2fa',
    wsUrl: 'wss://ws.trade.exnova.com/echo/websocket',
    origin: 'https://trade.exnova.com',
    platformUrl: 'https://trade.exnova.com/traderoom',
  },
  'IQ Option': {
    kind: 'quadcode',
    authUrl: 'https://auth.iqoption.com/api/v2/login',
    verify2faUrl: 'https://auth.iqoption.com/api/v2/verify/2fa',
    wsUrl: 'wss://ws.iqoption.com/echo/websocket',
    origin: 'https://iqoption.com',
    platformUrl: 'https://iqoption.com/traderoom',
  },
  Deriv: {
    kind: 'deriv',
    accountsUrl: 'https://api.derivws.com/trading/v1/options/accounts',
    platformUrl: 'https://app.deriv.com',
  },
  Binomo: {
    kind: 'binomo',
    authUrl: 'https://api.binomo.com/passport/v2/sign_in?locale=en',
    balancesUrl: 'https://api.binomo.com/bank/v1/read?locale=en',
    platformUrl: 'https://binomo.com/trading',
  },
  Quotex: {
    kind: 'browser_challenge',
    platformUrl: 'https://qxbroker.com/en/sign-in',
    reason:
      'A Quotex bloqueia pedidos diretos do servidor com proteção Cloudflare/CAPTCHA (HTTP 403) e não disponibiliza API pública de login por palavra-passe.',
  },
  'Pocket Option': {
    kind: 'browser_challenge',
    platformUrl: 'https://pocketoption.com/en/login',
    reason:
      'A Pocket Option exige verificação anti-bot/CAPTCHA no navegador e não disponibiliza endpoint público de autenticação por palavra-passe.',
  },
  'Olymp Trade': {
    kind: 'browser_challenge',
    platformUrl: 'https://olymptrade.com',
    reason:
      'A Olymp Trade exige desafio anti-bot e sessão de navegador (não disponibiliza login direto por palavra-passe sem verificação interativa).',
  },
};

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const sessions = new Map<string, InternalBrokerSession>();

function isValidAccountType(val: unknown): val is AccountType {
  return val === 'DEMO' || val === 'REAL' || val === 'TOURNAMENT';
}

function mapQuadcodeBalanceType(typeNum: number): AccountType | null {
  if (typeNum === 4) return 'DEMO';
  if (typeNum === 1) return 'REAL';
  if (typeNum === 2) return 'TOURNAMENT';
  return null;
}

function extractSsidFromSetCookie(headers: Headers): string | null {
  const getSetCookie = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const cookies = typeof getSetCookie === 'function' ? getSetCookie.call(headers) : [];
  const rawList = cookies.length > 0 ? cookies : [headers.get('set-cookie') || ''];
  for (const raw of rawList) {
    const match = raw.match(/(?:^|;\s*|,\s*)ssid=([^;,\s]+)/i);
    if (match && match[1]) {
      return match[1];
    }
  }
  return null;
}

export function getPublicSessionState(session: InternalBrokerSession): PublicBrokerSession {
  const availableBalance = session.balances[session.accountType] ?? 0;
  const accountId = session.balanceIds[session.accountType] ?? null;
  return {
    sessionActive: session.sessionActive,
    platformOpen: session.platformOpen,
    broker: session.broker,
    platformUrl: session.platformUrl,
    accountSelected: session.accountSelected,
    accountId,
    accountType: session.accountType,
    currency: session.currency,
    balances: { ...session.balances },
    balanceIds: { ...session.balanceIds },
    availableBalance,
    connectedAt: session.connectedAt,
    lastVerifiedAt: session.lastVerifiedAt,
  };
}

export function getSessionByToken(token: string): InternalBrokerSession | null {
  return sessions.get(token) ?? null;
}

export function getBrokerNowMs(session: InternalBrokerSession): number {
  return Date.now() + (session.brokerTimeOffsetMs || 0);
}

export function disconnectSessionByToken(token: string): boolean {
  const existing = sessions.get(token);
  if (!existing) return false;
  if (existing.onCleanup) {
    try {
      existing.onCleanup();
    } catch {
      // ignore cleanup errors
    }
  }
  if (existing.heartbeatTimer) {
    clearInterval(existing.heartbeatTimer);
    existing.heartbeatTimer = null;
  }
  existing.sessionActive = false;
  existing.platformOpen = false;
  if (existing.ws) {
    try {
      existing.ws.close();
    } catch {
      // ignore close errors
    }
    existing.ws = null;
  }
  sessions.delete(token);
  return true;
}

function openQuadcodeWebSocket(
  brokerName: string,
  config: QuadcodeBrokerConfig,
  ssid: string,
  requestedAccountType: AccountType,
  fallbackIdentifier: string
): Promise<InternalBrokerSession> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(config.wsUrl, {
      headers: {
        Origin: config.origin,
        Cookie: `ssid=${ssid}`,
        'User-Agent': USER_AGENT,
      },
    });

    let settled = false;
    let profileResolved = false;
    let balancesResolved = false;

    const balances: Record<AccountType, number> = {
      DEMO: 0,
      REAL: 0,
      TOURNAMENT: 0,
    };
    const balanceIds: Partial<Record<AccountType, string | number>> = {};

    let accountSelected = fallbackIdentifier;
    let currency = 'USD';
    let latestBrokerTimeMs = Date.now();
    let latestOffsetMs = 0;

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        if (profileResolved) {
          finishSession();
        } else {
          try {
            ws.close();
          } catch {
            // ignore
          }
          reject(new Error(`Tempo limite excedido ao abrir a plataforma ${brokerName}.`));
        }
      }
    }, 12000);

    function finishSession() {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);

      const token = crypto.randomBytes(32).toString('hex');
      const nowIso = new Date().toISOString();

      const session: InternalBrokerSession = {
        token,
        broker: brokerName,
        platformUrl: config.platformUrl,
        accountSelected,
        accountType: requestedAccountType,
        currency,
        balances,
        balanceIds,
        ws,
        heartbeatTimer: null,
        brokerTimeMs: latestBrokerTimeMs,
        brokerTimeOffsetMs: latestOffsetMs,
        sessionActive: true,
        platformOpen: ws.readyState === WebSocket.OPEN,
        connectedAt: nowIso,
        lastVerifiedAt: nowIso,
      };

      session.heartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(JSON.stringify({ name: 'heartbeat', msg: Date.now() }));
            session.lastVerifiedAt = new Date().toISOString();
          } catch {
            // ignore heartbeat error
          }
        }
      }, 25000);

      sessions.set(token, session);
      resolve(session);
    }

    function applyBalancesList(list: unknown) {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const mapped = mapQuadcodeBalanceType(Number(rec.type));
        if (!mapped) continue;
        const amt = Number(rec.amount ?? rec.balance ?? 0);
        if (Number.isFinite(amt)) {
          balances[mapped] = amt;
        }
        if (rec.id !== undefined && rec.id !== null) {
          balanceIds[mapped] = typeof rec.id === 'number' || typeof rec.id === 'string' ? rec.id : String(rec.id);
        }
        if (mapped === requestedAccountType && typeof rec.currency === 'string' && rec.currency) {
          currency = rec.currency;
        }
      }
    }

    ws.on('open', () => {
      ws.send(JSON.stringify({ name: 'ssid', msg: ssid }));
    });

    ws.on('message', (raw) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
      } catch {
        return;
      }

      const name = parsed.name;
      const msg = parsed.msg;

      if (name === 'timeSync' && typeof msg === 'number' && Number.isFinite(msg)) {
        latestBrokerTimeMs = msg;
        latestOffsetMs = msg - Date.now();
        for (const s of sessions.values()) {
          if (s.ws === ws) {
            s.brokerTimeMs = latestBrokerTimeMs;
            s.brokerTimeOffsetMs = latestOffsetMs;
          }
        }
        return;
      }

      if (name === 'profile') {
        if (msg === false || !msg || typeof msg !== 'object') {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            try {
              ws.close();
            } catch {
              // ignore
            }
            reject(new Error('Sessão rejeitada pela plataforma da corretora.'));
          }
          return;
        }

        const profile = msg as Record<string, unknown>;
        profileResolved = true;

        if (typeof profile.email === 'string' && profile.email) {
          accountSelected = profile.email;
        } else if (profile.user_id !== undefined) {
          accountSelected = String(profile.user_id);
        }

        if (typeof profile.currency === 'string' && profile.currency) {
          currency = profile.currency;
        }

        const pType = mapQuadcodeBalanceType(Number(profile.balance_type));
        if (pType) {
          const balVal = Number(profile.balance ?? 0);
          if (Number.isFinite(balVal)) balances[pType] = balVal;
          if (profile.balance_id !== undefined && profile.balance_id !== null) {
            balanceIds[pType] =
              typeof profile.balance_id === 'number' || typeof profile.balance_id === 'string'
                ? profile.balance_id
                : String(profile.balance_id);
          }
        }

        if (Array.isArray(profile.balances)) {
          applyBalancesList(profile.balances);
        }

        ws.send(
          JSON.stringify({
            name: 'sendMessage',
            request_id: 'init-balances',
            msg: {
              name: 'get-balances',
              version: '1.0',
              body: {
                types_ids: [1, 4, 2],
                tournaments_statuses_ids: [3, 2],
              },
            },
          })
        );

        // Fallback if balances message doesn't arrive quickly
        setTimeout(() => {
          if (!settled && profileResolved && !balancesResolved) {
            finishSession();
          }
        }, 2500);
      }

      if (name === 'balances' || parsed.request_id === 'init-balances') {
        applyBalancesList(msg);
        balancesResolved = true;

        // Live session update if already settled
        for (const s of sessions.values()) {
          if (s.ws === ws) {
            s.balances = { ...balances };
            s.balanceIds = { ...balanceIds };
            s.lastVerifiedAt = new Date().toISOString();
          }
        }

        if (profileResolved && !settled) {
          finishSession();
        }
      }

      if (name === 'balance-changed' && msg && typeof msg === 'object') {
        const change = msg as Record<string, unknown>;
        const currentBal = (change.current_balance ?? change) as Record<string, unknown>;
        const mapped = mapQuadcodeBalanceType(Number(currentBal.type));
        if (mapped && Number.isFinite(Number(currentBal.amount))) {
          for (const s of sessions.values()) {
            if (s.ws === ws) {
              s.balances[mapped] = Number(currentBal.amount);
              s.lastVerifiedAt = new Date().toISOString();
            }
          }
        }
      }
    });

    ws.on('close', () => {
      for (const s of sessions.values()) {
        if (s.ws === ws) {
          s.platformOpen = false;
          s.sessionActive = false;
          if (s.heartbeatTimer) {
            clearInterval(s.heartbeatTimer);
            s.heartbeatTimer = null;
          }
        }
      }
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error(`A ligação WebSocket com ${brokerName} foi encerrada durante a autenticação.`));
      }
    });

    ws.on('error', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timeout);
        reject(new Error(`Falha na ligação à plataforma WebSocket de ${brokerName}.`));
      }
    });
  });
}

export async function refreshQuadcodeBalances(session: InternalBrokerSession): Promise<void> {
  if (!session.ws || session.ws.readyState !== WebSocket.OPEN) return;
  const reqId = `refresh-${Date.now()}`;
  await new Promise<void>((resolve) => {
    const ws = session.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      resolve();
      return;
    }

    const done = setTimeout(() => {
      ws.off('message', onMsg);
      resolve();
    }, 2000);

    function onMsg(raw: WebSocket.RawData) {
      try {
        const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (parsed.request_id === reqId || parsed.name === 'balances') {
          clearTimeout(done);
          ws?.off('message', onMsg);
          if (Array.isArray(parsed.msg)) {
            for (const item of parsed.msg) {
              if (!item || typeof item !== 'object') continue;
              const rec = item as Record<string, unknown>;
              const mapped = mapQuadcodeBalanceType(Number(rec.type));
              if (!mapped) continue;
              const amt = Number(rec.amount ?? rec.balance ?? 0);
              if (Number.isFinite(amt)) session.balances[mapped] = amt;
              if (rec.id !== undefined && rec.id !== null) {
                session.balanceIds[mapped] =
                  typeof rec.id === 'number' || typeof rec.id === 'string' ? rec.id : String(rec.id);
              }
            }
            session.lastVerifiedAt = new Date().toISOString();
          }
          resolve();
        }
      } catch {
        // ignore parse errors
      }
    }

    ws.on('message', onMsg);
    ws.send(
      JSON.stringify({
        name: 'sendMessage',
        request_id: reqId,
        msg: {
          name: 'get-balances',
          version: '1.0',
          body: { types_ids: [1, 4, 2], tournaments_statuses_ids: [3, 2] },
        },
      })
    );
  });
}

async function connectQuadcode(
  brokerName: string,
  config: QuadcodeBrokerConfig,
  identifier: string,
  password: string,
  accountType: AccountType,
  verificationCode?: string,
  verificationToken?: string
): Promise<
  | { kind: 'connected'; sessionToken: string; session: PublicBrokerSession }
  | { kind: '2fa_required'; method: string; verificationToken: string; message: string }
  | { kind: 'error'; status: number; message: string }
> {
  let tokenForLogin = verificationToken;

  if (verificationCode && verificationToken) {
    const verifyRes = await fetch(config.verify2faUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Origin: config.origin,
        Referer: `${config.origin}/`,
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify({ code: verificationCode.trim(), token: verificationToken }),
    });
    const verifyBody = (await verifyRes.json().catch(() => ({}))) as Record<string, unknown>;
    if (!verifyRes.ok) {
      return {
        kind: 'error',
        status: 401,
        message:
          typeof verifyBody.message === 'string'
            ? verifyBody.message
            : 'Código de verificação 2FA inválido ou expirado.',
      };
    }
    if (typeof verifyBody.token === 'string') {
      tokenForLogin = verifyBody.token;
    }
  }

  const loginPayload: Record<string, string> = { identifier, password };
  if (tokenForLogin) {
    loginPayload.token = tokenForLogin;
  }

  const authRes = await fetch(config.authUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Origin: config.origin,
      Referer: `${config.origin}/`,
      'User-Agent': USER_AGENT,
    },
    body: JSON.stringify(loginPayload),
  });

  const authData = (await authRes.json().catch(() => ({}))) as Record<string, unknown>;

  if (authData.code === 'verify' && typeof authData.token === 'string') {
    const method = typeof authData.method === 'string' ? authData.method : '2FA';
    return {
      kind: '2fa_required',
      method,
      verificationToken: authData.token,
      message: `A corretora ${brokerName} pediu confirmação de segurança (${method}). Introduza o código de verificação.`,
    };
  }

  const ssid =
    (typeof authData.ssid === 'string' && authData.ssid) || extractSsidFromSetCookie(authRes.headers);

  if (!authRes.ok || !ssid) {
    let msg =
      typeof authData.message === 'string' && authData.message
        ? authData.message
        : `Falha na autenticação em ${brokerName}.`;
    if (authData.code === 'invalid_credentials') {
      msg = `Credenciais inválidas em ${brokerName}. Verifique o e-mail/ID e a palavra-passe.`;
    } else if (authData.code === 'requests_limit_exceeded') {
      msg = `Muitas tentativas de login em ${brokerName}. Aguarde alguns minutos antes de tentar novamente.`;
    }
    return { kind: 'error', status: authRes.status >= 400 ? authRes.status : 401, message: msg };
  }

  const session = await openQuadcodeWebSocket(brokerName, config, ssid, accountType, identifier);
  return {
    kind: 'connected',
    sessionToken: session.token,
    session: getPublicSessionState(session),
  };
}

async function connectDeriv(
  config: DerivBrokerConfig,
  identifier: string,
  password: string,
  accountType: AccountType
): Promise<
  | { kind: 'connected'; sessionToken: string; session: PublicBrokerSession }
  | { kind: 'error'; status: number; message: string }
> {
  // Deriv API uses Bearer API tokens rather than email+password.
  const candidateToken = identifier.includes('@') ? password.trim() : identifier.trim() || password.trim();
  if (!candidateToken || candidateToken.length < 8) {
    return {
      kind: 'error',
      status: 400,
      message:
        'A Deriv exige um API Token válido (gerado nas definições da conta Deriv) no campo de palavra-passe ou identificador.',
    };
  }

  const res = await fetch(config.accountsUrl, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${candidateToken}`,
      Accept: 'application/json',
      'User-Agent': USER_AGENT,
    },
  });

  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    return {
      kind: 'error',
      status: res.status === 401 ? 401 : 502,
      message:
        res.status === 401
          ? 'A Deriv exige um API Token válido no campo de palavra-passe (e-mail/senha diretos não são aceites pela API da Deriv).'
          : typeof body.message === 'string'
            ? body.message
            : 'Não foi possível autenticar na Deriv.',
    };
  }

  const rawAccounts = Array.isArray(body.data)
    ? body.data
    : Array.isArray(body.accounts)
      ? body.accounts
      : [];

  const balances: Record<AccountType, number> = { DEMO: 0, REAL: 0, TOURNAMENT: 0 };
  const balanceIds: Partial<Record<AccountType, string | number>> = {};
  let currency = 'USD';

  for (const acc of rawAccounts) {
    if (!acc || typeof acc !== 'object') continue;
    const rec = acc as Record<string, unknown>;
    const accId = String(rec.account_id ?? rec.loginid ?? rec.id ?? '');
    const isDemo = Boolean(rec.is_virtual) || accId.startsWith('VRTC') || rec.account_type === 'demo';
    const targetType: AccountType = isDemo ? 'DEMO' : 'REAL';
    const bal = Number(rec.balance ?? 0);
    if (Number.isFinite(bal)) balances[targetType] = bal;
    if (accId) balanceIds[targetType] = accId;
    if (targetType === accountType && typeof rec.currency === 'string' && rec.currency) {
      currency = rec.currency;
    }
  }

  const token = crypto.randomBytes(32).toString('hex');
  const nowIso = new Date().toISOString();
  const session: InternalBrokerSession = {
    token,
    broker: 'Deriv',
    platformUrl: config.platformUrl,
    accountSelected: String(balanceIds[accountType] ?? identifier),
    accountType,
    currency,
    balances,
    balanceIds,
    ws: null,
    derivToken: candidateToken,
    heartbeatTimer: null,
    brokerTimeMs: Date.now(),
    brokerTimeOffsetMs: 0,
    sessionActive: true,
    platformOpen: true,
    connectedAt: nowIso,
    lastVerifiedAt: nowIso,
  };
  sessions.set(token, session);
  return { kind: 'connected', sessionToken: token, session: getPublicSessionState(session) };
}

export async function refreshDerivBalances(session: InternalBrokerSession): Promise<void> {
  if (session.broker !== 'Deriv' || !session.derivToken) return;
  try {
    const res = await fetch('https://api.derivws.com/trading/v1/options/accounts', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${session.derivToken}`,
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
    });
    if (!res.ok) return;
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const rawAccounts = Array.isArray(body.data)
      ? body.data
      : Array.isArray(body.accounts)
        ? body.accounts
        : [];
    for (const acc of rawAccounts) {
      if (!acc || typeof acc !== 'object') continue;
      const rec = acc as Record<string, unknown>;
      const accId = String(rec.account_id ?? rec.loginid ?? rec.id ?? '');
      const isDemo = Boolean(rec.is_virtual) || accId.startsWith('VRTC') || rec.account_type === 'demo';
      const targetType: AccountType = isDemo ? 'DEMO' : 'REAL';
      const bal = Number(rec.balance);
      if (Number.isFinite(bal)) session.balances[targetType] = bal;
      if (accId) session.balanceIds[targetType] = accId;
    }
    session.lastVerifiedAt = new Date().toISOString();
  } catch {
    // ignore transient balance refresh errors
  }
}

async function connectBinomo(
  config: BinomoBrokerConfig,
  identifier: string,
  password: string,
  accountType: AccountType
): Promise<
  | { kind: 'connected'; sessionToken: string; session: PublicBrokerSession }
  | { kind: 'error'; status: number; message: string }
> {
  const res = await fetch(config.authUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Device-Type': 'web',
      'User-Agent': USER_AGENT,
    },
    body: JSON.stringify({ email: identifier, password }),
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  const inner = (data.data && typeof data.data === 'object' ? data.data : data) as Record<string, unknown>;
  const authtoken = typeof inner.authtoken === 'string' ? inner.authtoken : '';

  if (!res.ok || !authtoken) {
    const errors = Array.isArray(data.errors) ? data.errors : [];
    const firstMsg =
      errors[0] && typeof errors[0] === 'object'
        ? ((errors[0] as Record<string, unknown>).context as Record<string, unknown> | undefined)?.message
        : undefined;
    return {
      kind: 'error',
      status: res.status >= 400 ? res.status : 401,
      message:
        typeof firstMsg === 'string' && firstMsg.toLowerCase().includes('bot')
          ? 'A Binomo bloqueou o login direto com verificação anti-bot/CAPTCHA ("Please prove you are not a bot").'
          : typeof firstMsg === 'string'
            ? firstMsg
            : 'Falha ao autenticar na Binomo.',
    };
  }

  const balRes = await fetch(config.balancesUrl, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'Authorization-Token': authtoken,
      'Device-Type': 'web',
      'User-Agent': USER_AGENT,
    },
  });
  const balData = (await balRes.json().catch(() => ({}))) as Record<string, unknown>;
  const balInner = (balData.data && typeof balData.data === 'object' ? balData.data : balData) as Record<
    string,
    unknown
  >;

  const balances: Record<AccountType, number> = {
    DEMO: Number(balInner.demo_balance ?? 0) / 100 || Number(balInner.demo ?? 0),
    REAL: Number(balInner.real_balance ?? 0) / 100 || Number(balInner.real ?? 0),
    TOURNAMENT: 0,
  };

  const token = crypto.randomBytes(32).toString('hex');
  const nowIso = new Date().toISOString();
  const session: InternalBrokerSession = {
    token,
    broker: 'Binomo',
    platformUrl: config.platformUrl,
    accountSelected: identifier,
    accountType,
    currency: typeof balInner.currency === 'string' ? balInner.currency : 'USD',
    balances,
    balanceIds: {},
    ws: null,
    heartbeatTimer: null,
    brokerTimeMs: Date.now(),
    brokerTimeOffsetMs: 0,
    sessionActive: true,
    platformOpen: true,
    connectedAt: nowIso,
    lastVerifiedAt: nowIso,
  };
  sessions.set(token, session);
  return { kind: 'connected', sessionToken: token, session: getPublicSessionState(session) };
}

export async function connectToBroker(params: {
  broker: string;
  identifier: string;
  password: string;
  accountType?: unknown;
  verificationCode?: string;
  verificationToken?: string;
}) {
  const brokerConfig = BROKER_REGISTRY[params.broker];
  if (!brokerConfig) {
    return {
      kind: 'error' as const,
      status: 400,
      message: `Corretora não suportada: ${params.broker}`,
    };
  }

  const accountType: AccountType = isValidAccountType(params.accountType) ? params.accountType : 'DEMO';

  if (brokerConfig.kind === 'quadcode') {
    return connectQuadcode(
      params.broker,
      brokerConfig,
      params.identifier,
      params.password,
      accountType,
      params.verificationCode,
      params.verificationToken
    );
  }

  if (brokerConfig.kind === 'deriv') {
    return connectDeriv(brokerConfig, params.identifier, params.password, accountType);
  }

  if (brokerConfig.kind === 'binomo') {
    return connectBinomo(brokerConfig, params.identifier, params.password, accountType);
  }

  return {
    kind: 'error' as const,
    status: 422,
    message: brokerConfig.reason,
  };
}
