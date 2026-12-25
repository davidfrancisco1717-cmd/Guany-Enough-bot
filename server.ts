import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import 'dotenv/config';
import {
  connectToBroker,
  disconnectSessionByToken,
  getPublicSessionState,
  getSessionByToken,
  refreshQuadcodeBalances,
} from './server/brokerAuth.ts';
import type { AccountType } from './server/brokerAuth.ts';
import {
  getStrategyPublicState,
  pauseStrategy,
  startStrategy,
  stopStrategy,
  type MarketHoursMode,
  type SupportedTimeframe,
} from './server/strategyEngine.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

app.disable('x-powered-by');
app.use(express.json({ limit: '16kb' }));

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length >= 32 ? token : null;
}

function requireBrokerSession(req: Request, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ ok: false, message: 'Sessão da corretora não autenticada.' });
    return;
  }
  const session = getSessionByToken(token);
  if (!session) {
    res.status(401).json({ ok: false, message: 'Sessão da corretora expirada ou terminada.' });
    return;
  }
  res.locals.sessionToken = token;
  res.locals.brokerSession = session;
  next();
}

app.post('/api/broker/connect', async (req: Request, res: Response) => {
  try {
    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ ok: false, message: 'Corpo do pedido inválido.' });
      return;
    }

    const broker = typeof body.broker === 'string' ? body.broker.trim() : '';
    const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const accountType = typeof body.accountType === 'string' ? body.accountType : 'DEMO';
    const verificationCode =
      typeof body.verificationCode === 'string' ? body.verificationCode.trim() : undefined;
    const verificationToken =
      typeof body.verificationToken === 'string' ? body.verificationToken.trim() : undefined;

    if (!broker || broker.length > 60) {
      res.status(400).json({ ok: false, message: 'Selecione uma corretora válida.' });
      return;
    }
    if (!identifier || identifier.length > 256) {
      res.status(400).json({ ok: false, message: 'Introduza o e-mail ou ID da sua conta na corretora.' });
      return;
    }
    if (!password || password.length < 4 || password.length > 256) {
      res.status(400).json({ ok: false, message: 'Introduza a palavra-passe da corretora.' });
      return;
    }

    const result = await connectToBroker({
      broker,
      identifier,
      password,
      accountType,
      verificationCode,
      verificationToken,
    });

    if (result.kind === '2fa_required') {
      res.status(200).json({
        ok: false,
        requires2fa: true,
        method: result.method,
        verificationToken: result.verificationToken,
        message: result.message,
      });
      return;
    }

    if (result.kind === 'error') {
      res.status(result.status).json({
        ok: false,
        message: result.message,
      });
      return;
    }

    res.status(200).json({
      ok: true,
      sessionToken: result.sessionToken,
      session: result.session,
    });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Erro interno ao estabelecer ligação com a corretora.';
    res.status(502).json({ ok: false, message });
  }
});

app.get('/api/broker/session', requireBrokerSession, async (_req: Request, res: Response) => {
  const session = res.locals.brokerSession as NonNullable<ReturnType<typeof getSessionByToken>>;
  await refreshQuadcodeBalances(session);
  res.json({ ok: true, session: getPublicSessionState(session) });
});

app.post('/api/broker/account', requireBrokerSession, async (req: Request, res: Response) => {
  const session = res.locals.brokerSession as NonNullable<ReturnType<typeof getSessionByToken>>;
  const body = req.body as Record<string, unknown> | undefined;
  const accountType = body?.accountType;

  if (accountType !== 'DEMO' && accountType !== 'REAL' && accountType !== 'TOURNAMENT') {
    res.status(400).json({ ok: false, message: 'Tipo de conta inválido.' });
    return;
  }

  session.accountType = accountType as AccountType;
  await refreshQuadcodeBalances(session);
  res.json({ ok: true, session: getPublicSessionState(session) });
});

app.post('/api/broker/disconnect', requireBrokerSession, (req: Request, res: Response) => {
  const token = res.locals.sessionToken as string;
  stopStrategy(token);
  disconnectSessionByToken(token);
  res.json({ ok: true });
});

const ALLOWED_TIMEFRAMES = new Set<SupportedTimeframe>(['S5', 'M1', 'M5', 'M15']);
const ALLOWED_MARKET_HOURS = new Set<MarketHoursMode>(['UTC', 'OPEN', 'BOTH']);

app.post('/api/strategy/start', requireBrokerSession, async (req: Request, res: Response) => {
  try {
    const session = res.locals.brokerSession as NonNullable<ReturnType<typeof getSessionByToken>>;
    if (!session.sessionActive) {
      res.status(401).json({ ok: false, message: 'A sessão com a corretora não está ativa.' });
      return;
    }

    const body = req.body as Record<string, unknown> | undefined;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ ok: false, message: 'Parâmetros do robô inválidos.' });
      return;
    }

    const asset = typeof body.asset === 'string' && body.asset.trim().length > 0 ? body.asset.trim() : 'EUR/USD';
    const timeframe = typeof body.timeframe === 'string' ? body.timeframe.trim() : '';
    const expiry = typeof body.expiry === 'string' ? body.expiry.trim() : '1 min';
    const entryAmount = Number(body.entryAmount);
    const profitGoal = body.profitGoal !== undefined ? Number(body.profitGoal) : 500;
    const stopLoss = body.stopLoss !== undefined ? Number(body.stopLoss) : 200;
    const maxOps = body.maxOps !== undefined ? Number(body.maxOps) : 20;
    const maxLosses = body.maxLosses !== undefined ? Number(body.maxLosses) : 3;
    const marketHours =
      typeof body.marketHours === 'string' && ALLOWED_MARKET_HOURS.has(body.marketHours as MarketHoursMode)
        ? (body.marketHours as MarketHoursMode)
        : 'UTC';

    if (asset.length > 40) {
      res.status(400).json({ ok: false, message: 'Ativo inválido para operação do robô.' });
      return;
    }
    if (!ALLOWED_TIMEFRAMES.has(timeframe as SupportedTimeframe)) {
      res.status(400).json({ ok: false, message: 'Timeframe inválido. Selecione S5, M1, M5 ou M15.' });
      return;
    }
    if (!expiry || expiry.length > 20) {
      res.status(400).json({ ok: false, message: 'Expiração inválida.' });
      return;
    }
    if (!Number.isFinite(entryAmount) || entryAmount <= 0 || entryAmount > 1_000_000) {
      res.status(400).json({ ok: false, message: 'Valor de entrada inválido.' });
      return;
    }
    if (!Number.isFinite(profitGoal) || profitGoal <= 0 || profitGoal > 10_000_000) {
      res.status(400).json({ ok: false, message: 'Meta de lucro inválida.' });
      return;
    }
    if (!Number.isFinite(stopLoss) || stopLoss <= 0 || stopLoss > 10_000_000) {
      res.status(400).json({ ok: false, message: 'Stop Loss inválido.' });
      return;
    }
    if (!Number.isFinite(maxOps) || maxOps < 1 || maxOps > 1000) {
      res.status(400).json({ ok: false, message: 'Máximo de operações inválido.' });
      return;
    }
    if (!Number.isFinite(maxLosses) || maxLosses < 1 || maxLosses > 100) {
      res.status(400).json({ ok: false, message: 'Máximo de perdas seguidas inválido.' });
      return;
    }

    const strategy = await startStrategy(session, {
      asset,
      timeframe: timeframe as SupportedTimeframe,
      expiry,
      entryAmount,
      profitGoal,
      stopLoss,
      maxOps: Math.floor(maxOps),
      maxLosses: Math.floor(maxLosses),
      marketHours,
    });

    res.json({ ok: true, strategy });
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Erro ao iniciar a sessão do robô.';
    res.status(502).json({ ok: false, message });
  }
});

app.post('/api/strategy/pause', requireBrokerSession, (_req: Request, res: Response) => {
  const session = res.locals.brokerSession as NonNullable<ReturnType<typeof getSessionByToken>>;
  const strategy = pauseStrategy(session);
  res.json({ ok: true, strategy });
});

app.post('/api/strategy/stop', requireBrokerSession, (_req: Request, res: Response) => {
  const session = res.locals.brokerSession as NonNullable<ReturnType<typeof getSessionByToken>>;
  const token = res.locals.sessionToken as string;
  stopStrategy(token);
  res.json({ ok: true, strategy: getStrategyPublicState(session) });
});

app.get('/api/strategy/state', requireBrokerSession, (_req: Request, res: Response) => {
  const session = res.locals.brokerSession as NonNullable<ReturnType<typeof getSessionByToken>>;
  res.json({ ok: true, strategy: getStrategyPublicState(session) });
});

async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GUANY IQ BOT server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
