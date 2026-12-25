import React, { useEffect, useRef, useState } from 'react';
import {
  computeRemainingSeconds,
  formatCountdown,
  syncExecutedTradesToHistory,
  type TradeHistoryItem,
} from '../shared/tradeHistory';

type SignalDirection = 'CALL' | 'PUT' | 'NEUTRO';
type SignalCode = string;
type View = 'sales' | 'login' | 'broker' | 'robot';
type BrokerAccountType = 'DEMO' | 'REAL';
type AccountType = 'DEMO' | 'REAL' | 'TOURNAMENT';
type RobotStatus = 'stopped' | 'running' | 'paused';
type MarketHours = 'UTC' | 'OPEN' | 'BOTH';
type ToastType = 'info' | 'error' | 'success';
type StrategyRunStatus =
  | 'INATIVA'
  | 'EM_ESPERA'
  | 'ANALISANDO'
  | 'OPERANDO'
  | 'PAUSADA'
  | 'ERRO';

interface ExecutedTradeRecord {
  id: string;
  orderId: string | null;
  signalKey: string;
  time: string;
  timeframe: string;
  asset: string;
  resolvedSymbol: string;
  direction: 'CALL' | 'PUT';
  entryPrice: number;
  amount: number;
  expiry: string;
  signals: SignalCode[];
  primarySignal: SignalCode;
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

interface TradeOpportunity {
  id: string;
  strategy: string;
  broker: string;
  accountType: AccountType;
  asset: string;
  resolvedSymbol: string;
  activeId: number | string;
  timeframe: string;
  expiry: string;
  entryAmount: number;
  direction: 'CALL' | 'PUT';
  signals: SignalCode[];
  primarySignal: SignalCode;
  entryCondition: string;
  candleATime: string;
  candleBTime: string;
  detectedAtBrokerMs: number;
  detectedAtBrokerIso: string;
  status: 'PENDING_EXECUTOR' | 'EXECUTED' | 'REJECTED';
  orderId?: string | null;
  executionError?: string | null;
}

interface PublicStrategyState {
  status: StrategyRunStatus;
  currentlyAnalyzingAsset?: string;
  marketType?: 'OPEN' | 'OTC';
  analyzedAssetsCount?: number;
  availableAssets?: string[];
  timeframe: string;
  expiry: string;
  entryAmount: number;
  brokerTimeMs: number;
  brokerTimeIso: string;
  candlePeriodSec?: number;
  candleStartMs?: number;
  candleEndMs?: number;
  executedTrades: ExecutedTradeRecord[];
  sessionResult: number;
  tradesCount: number;
  winsCount: number;
  consecutiveLosses: number;
  autoStoppedReason: string | null;
  balances?: Record<AccountType, number>;
  error: string | null;
}

interface BrokerSessionState {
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

interface TradeInput {
  asset: string;
  direction: 'CALL' | 'PUT' | string;
  timeframe: string;
  entry: number;
  result: 'WIN' | string;
  amount: number;
}

type TradeItem = TradeHistoryItem;

interface ToastItem {
  id: number;
  message: string;
  type: ToastType;
  fading: boolean;
}

declare global {
  interface Window {
    GUANY?: {
      addTrade: (trade: TradeInput) => void;
    };
  }
}

function formatBRL(v: number, currency = 'BRL'): string {
  try {
    return v.toLocaleString('pt-BR', { style: 'currency', currency: currency || 'BRL' });
  } catch {
    return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }
}


export default function App() {
  const [view, setView] = useState<View>('sales');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Estado global
  const [plan, setPlan] = useState('Plano Pro');
  const [broker, setBroker] = useState('Zafirion');
  const [brokerAccountType, setBrokerAccountType] = useState<BrokerAccountType>('DEMO');
  const [guanyEmail, setGuanyEmail] = useState('');

  // Sessão real da corretora (token mantido apenas em memória)
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [brokerSession, setBrokerSession] = useState<BrokerSessionState | null>(null);
  const [currency, setCurrency] = useState('BRL');

  const [balances, setBalances] = useState<Record<AccountType, number>>({
    DEMO: 10000.0,
    REAL: 1254.8,
    TOURNAMENT: 5000.0,
  });

  const [config, setConfig] = useState<{
    account: AccountType;
    maxOps: number;
    maxLosses: number;
    marketHours: MarketHours;
  }>({
    account: 'DEMO',
    maxOps: 20,
    maxLosses: 3,
    marketHours: 'UTC',
  });

  // Login GUANY
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [loginLoading, setLoginLoading] = useState(false);
  const [loginBtnText, setLoginBtnText] = useState('Entrar e continuar');
  const emailInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);

  // Login Corretora
  const [brokerEmail, setBrokerEmail] = useState('');
  const [brokerPassword, setBrokerPassword] = useState('');
  const [showBrokerPass, setShowBrokerPass] = useState(false);
  const [brokerLoading, setBrokerLoading] = useState(false);
  const [brokerBtnText, setBrokerBtnText] = useState('Conectar Conta e Aceder ao Robô');
  const [requires2fa, setRequires2fa] = useState(false);
  const [verificationToken, setVerificationToken] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const brokerEmailRef = useRef<HTMLInputElement>(null);
  const brokerPasswordRef = useRef<HTMLInputElement>(null);
  const verificationCodeRef = useRef<HTMLInputElement>(null);

  // Parâmetros do Robô
  const [pEntry, setPEntry] = useState('50');
  const [pGoal, setPGoal] = useState('500');
  const [pStop, setPStop] = useState('200');
  const [pAsset, setPAsset] = useState('EUR/USD');
  const [pTimeframe, setPTimeframe] = useState('M1');
  const [pExpiry, setPExpiry] = useState('1 min');

  // Estado do Robô
  const [robotState, setRobotState] = useState<{
    status: RobotStatus;
    result: number;
    trades: number;
    wins: number;
    consecutiveLosses: number;
    goal: number;
  }>({
    status: 'stopped',
    result: 0,
    trades: 0,
    wins: 0,
    consecutiveLosses: 0,
    goal: 500,
  });

  const [history, setHistory] = useState<TradeItem[]>([]);
  const [strategyState, setStrategyState] = useState<PublicStrategyState | null>(null);
  const [strategyLoading, setStrategyLoading] = useState(false);
  const [brokerClockOffsetMs, setBrokerClockOffsetMs] = useState(0);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());

  // Modal de Configurações
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [modalTempAccount, setModalTempAccount] = useState<AccountType>('DEMO');
  const [cfgMaxOps, setCfgMaxOps] = useState('20');
  const [cfgMaxLosses, setCfgMaxLosses] = useState('3');
  const [cfgMarketHours, setCfgMarketHours] = useState<MarketHours>('UTC');

  // Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(0);
  const tradeIdRef = useRef(0);
  const timersRef = useRef<number[]>([]);
  const seenTradeEventsRef = useRef<Set<string>>(new Set());
  const seenAutoStopRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      timersRef.current.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  // Sincronização periódica do estado real da sessão com o servidor
  useEffect(() => {
    if (!sessionToken || view !== 'robot') return;
    let active = true;

    const syncSession = async () => {
      try {
        const res = await fetch('/api/broker/session', {
          headers: { Authorization: `Bearer ${sessionToken}` },
        });
        if (!active) return;
        if (!res.ok) {
          setBrokerSession((prev) =>
            prev ? { ...prev, sessionActive: false, platformOpen: false } : null
          );
          return;
        }
        const data = (await res.json()) as { ok: boolean; session?: BrokerSessionState };
        if (data.ok && data.session) {
          setBrokerSession(data.session);
          setBalances(data.session.balances);
          setCurrency(data.session.currency || 'USD');
          setConfig((prev) => ({ ...prev, account: data.session!.accountType }));
        }
      } catch {
        // Ignora erro transitório de rede
      }
    };

    const interval = window.setInterval(syncSession, 15000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [sessionToken, view]);

  const hasOpenTrades = history.some((item) => item.status === 'OPEN');

  // Atualização contínua do relógio para operações em andamento e barra de progresso temporal do candle
  useEffect(() => {
    if (view !== 'robot') return;
    setNowTickMs(Date.now());
    const timer = window.setInterval(() => {
      setNowTickMs(Date.now());
    }, 200);
    return () => {
      window.clearInterval(timer);
    };
  }, [view]);

  // Sincronização contínua da análise de ativos e execução automática
  useEffect(() => {
    if (!sessionToken || view !== 'robot' || (robotState.status === 'stopped' && !hasOpenTrades)) {
      return;
    }
    let active = true;

    const fetchStrategyState = async () => {
      try {
        const reqStartedAt = Date.now();
        const res = await fetch('/api/strategy/state', {
          headers: { Authorization: `Bearer ${sessionToken}` },
        });
        const reqFinishedAt = Date.now();
        if (!active || !res.ok) return;
        const data = (await res.json()) as { ok?: boolean; strategy?: PublicStrategyState };
        if (!data.ok || !data.strategy) return;

        const st = data.strategy;
        setStrategyState(st);

        if (Number.isFinite(st.brokerTimeMs) && st.brokerTimeMs > 0) {
          const localMidMs = Math.round((reqStartedAt + reqFinishedAt) / 2);
          setBrokerClockOffsetMs(st.brokerTimeMs - localMidMs);
        }

        if (st.balances) {
          setBalances(st.balances);
        }

        if (Array.isArray(st.executedTrades)) {
          for (const t of st.executedTrades) {
            const eventKey = `${t.id}:${t.status}`;
            if (!seenTradeEventsRef.current.has(eventKey)) {
              seenTradeEventsRef.current.add(eventKey);
              if (t.status === 'OPEN') {
                showToast(
                  `⚡ Ordem ${t.direction} aceite em ${t.resolvedSymbol} (${t.primarySignal}) • ID ${t.orderId ?? '—'}`,
                  'info'
                );
              } else if (t.status === 'WIN') {
                showToast(
                  `✅ WIN em ${t.resolvedSymbol} (${t.direction}) • +${formatBRL(Math.abs(t.pnl), currency)}`,
                  'success'
                );
              } else if (t.status === 'LOSS') {
                showToast(
                  `❌ LOSS em ${t.resolvedSymbol} (${t.direction}) • -${formatBRL(Math.abs(t.pnl), currency)}`,
                  'error'
                );
              } else if (t.status === 'EMPATE') {
                showToast(
                  `⚖️ EMPATE em ${t.resolvedSymbol} (${t.direction}) • ${formatBRL(0, currency)}`,
                  'info'
                );
              } else if (t.status === 'REJECTED') {
                showToast(
                  `⚠️ Ordem rejeitada pela corretora: ${t.error || t.resolvedSymbol}`,
                  'error'
                );
              }
            }
          }

          const syncedHistory = syncExecutedTradesToHistory(st.executedTrades);
          if (syncedHistory.length > 0 || st.tradesCount > 0) {
            setHistory(syncedHistory);
            setRobotState((prev) => ({
              ...prev,
              result: st.sessionResult,
              trades: st.tradesCount,
              wins: st.winsCount,
              consecutiveLosses: st.consecutiveLosses,
            }));
          }
        }

        if (st.autoStoppedReason && seenAutoStopRef.current !== st.autoStoppedReason) {
          seenAutoStopRef.current = st.autoStoppedReason;
          setRobotState((prev) => ({ ...prev, status: 'stopped' }));
          showToast(st.autoStoppedReason, st.sessionResult >= 0 ? 'success' : 'error');
        }
      } catch {
        // Ignora erro transitório de rede
      }
    };

    void fetchStrategyState();
    const timer = window.setInterval(fetchStrategyState, 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [sessionToken, view, robotState.status, hasOpenTrades, currency]);

  function showToast(message: string, type: ToastType = 'info') {
    const id = ++toastIdRef.current;
    setToasts((prev) => [...prev, { id, message, type, fading: false }]);

    const t1 = window.setTimeout(() => {
      setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, fading: true } : t)));
      const t2 = window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 320);
      timersRef.current.push(t2);
    }, 2800);
    timersRef.current.push(t1);
  }

  function scrollToTopSmooth() {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openLogin(planName = 'Plano Selecionado') {
    setPlan(planName);
    setView('login');
    setMobileMenuOpen(false);
    scrollToTopSmooth();
  }

  function showSalesPage() {
    setView('sales');
    setMobileMenuOpen(false);
    scrollToTopSmooth();
  }

  function openBrokerPage() {
    setView('broker');
    setMobileMenuOpen(false);
    scrollToTopSmooth();
  }

  function openRobotPage(selectedAccountType?: AccountType) {
    const accType = selectedAccountType ?? brokerAccountType;
    setConfig((prev) => ({ ...prev, account: accType }));
    setView('robot');
    setMobileMenuOpen(false);
    scrollToTopSmooth();
  }

  function preselectBroker(name: string) {
    setBroker(name);
    setRequires2fa(false);
    setVerificationToken('');
    setVerificationCode('');
    showToast(`Corretora ${name} selecionada.`, 'info');
    openLogin(plan);
  }

  // Handlers Login GUANY
  function handleForgotClick(e: React.MouseEvent<HTMLAnchorElement>) {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      showToast('Introduza o seu e-mail para recuperar a palavra-passe.', 'error');
      emailInputRef.current?.focus();
      return;
    }
    showToast(`Instruções de recuperação enviadas para ${trimmed}.`, 'success');
  }

  function handleLoginSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmedEmail = email.trim();
    const trimmedPass = password.trim();

    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      showToast('Introduza um e-mail válido.', 'error');
      emailInputRef.current?.focus();
      return;
    }
    if (trimmedPass.length < 4) {
      showToast('Introduza a sua palavra-passe.', 'error');
      passwordInputRef.current?.focus();
      return;
    }

    setGuanyEmail(trimmedEmail);
    setLoginLoading(true);
    setLoginBtnText('A validar credenciais...');

    const t1 = window.setTimeout(() => {
      setLoginBtnText('Acesso autorizado ✓');
      showToast('Login GUANY concluído. Agora ligue a sua corretora.', 'success');

      const t2 = window.setTimeout(() => {
        setLoginLoading(false);
        setLoginBtnText('Entrar e continuar');
        openBrokerPage();
      }, 700);
      timersRef.current.push(t2);
    }, 900);
    timersRef.current.push(t1);
  }

  // Handlers Login Corretora (Autenticação Real)
  async function handleBrokerSubmit(e: React.FormEvent) {
    e.preventDefault();
    const acc = brokerEmail.trim();
    const pass = brokerPassword.trim();

    if (!acc) {
      showToast('Introduza o e-mail ou ID da sua conta na corretora.', 'error');
      brokerEmailRef.current?.focus();
      return;
    }
    if (pass.length < 4) {
      showToast('Introduza a palavra-passe da corretora.', 'error');
      brokerPasswordRef.current?.focus();
      return;
    }
    if (requires2fa && !verificationCode.trim()) {
      showToast('Introduza o código de verificação enviado pela corretora.', 'error');
      verificationCodeRef.current?.focus();
      return;
    }

    // Desconecta sessão anterior, se houver, antes de autenticar nova conta/corretora
    if (sessionToken) {
      try {
        await fetch('/api/broker/disconnect', {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionToken}` },
        });
      } catch {
        // ignore cleanup errors
      }
      setSessionToken(null);
      setBrokerSession(null);
    }

    setBrokerLoading(true);
    setBrokerBtnText(`A abrir plataforma ${broker} e autenticar...`);

    try {
      const response = await fetch('/api/broker/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          broker,
          identifier: acc,
          password: brokerPassword,
          accountType: brokerAccountType,
          ...(requires2fa && verificationToken
            ? { verificationCode: verificationCode.trim(), verificationToken }
            : {}),
        }),
      });

      const data = (await response.json().catch(() => ({}))) as {
        ok?: boolean;
        requires2fa?: boolean;
        verificationToken?: string;
        message?: string;
        sessionToken?: string;
        session?: BrokerSessionState;
      };

      if (data.requires2fa && data.verificationToken) {
        setRequires2fa(true);
        setVerificationToken(data.verificationToken);
        setBrokerLoading(false);
        setBrokerBtnText('Confirmar código e Conectar');
        showToast(data.message || 'Introduza o código 2FA da corretora.', 'info');
        window.setTimeout(() => verificationCodeRef.current?.focus(), 50);
        return;
      }

      if (!response.ok || !data.ok || !data.sessionToken || !data.session) {
        setBrokerLoading(false);
        setBrokerBtnText('Conectar Conta e Aceder ao Robô');
        showToast(
          data.message || `Não foi possível autenticar na corretora ${broker}.`,
          'error'
        );
        return;
      }

      // Sessão real iniciada e confirmada pela plataforma da corretora
      setRequires2fa(false);
      setVerificationToken('');
      setVerificationCode('');
      setSessionToken(data.sessionToken);
      setBrokerSession(data.session);
      setBalances(data.session.balances);
      setCurrency(data.session.currency || 'USD');
      setBrokerBtnText('Sessão autenticada ✓');

      showToast(
        `Conta ${data.session.accountType} autenticada na ${data.session.broker}. Saldo disponível: ${formatBRL(data.session.availableBalance, data.session.currency)}.`,
        'success'
      );

      const t = window.setTimeout(() => {
        setBrokerLoading(false);
        setBrokerBtnText('Conectar Conta e Aceder ao Robô');
        openRobotPage(data.session!.accountType);
      }, 650);
      timersRef.current.push(t);
    } catch {
      setBrokerLoading(false);
      setBrokerBtnText('Conectar Conta e Aceder ao Robô');
      showToast(`Erro de rede ao contactar a plataforma ${broker}.`, 'error');
    }
  }

  // Troca de conta autenticada na corretora
  async function applyAccountSwitch(acc: AccountType): Promise<boolean> {
    if (!sessionToken) {
      setConfig((prev) => ({ ...prev, account: acc }));
      return true;
    }

    try {
      const res = await fetch('/api/broker/account', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({ accountType: acc }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        session?: BrokerSessionState;
      };
      if (!res.ok || !data.ok || !data.session) {
        showToast(data.message || 'Sessão expirada. Volte a conectar a corretora.', 'error');
        return false;
      }
      setBrokerSession(data.session);
      setBalances(data.session.balances);
      setCurrency(data.session.currency || 'USD');
      setConfig((prev) => ({ ...prev, account: data.session!.accountType }));
      return true;
    } catch {
      showToast('Erro ao atualizar a conta selecionada na corretora.', 'error');
      return false;
    }
  }

  // Handlers Painel do Robô
  async function handleSelectAccountTab(acc: AccountType) {
    if (robotState.status === 'running') {
      showToast('Pare o robô antes de trocar de conta.', 'error');
      return;
    }
    const ok = await applyAccountSwitch(acc);
    if (ok) {
      showToast(`Conta ativa alterada para ${acc}.`, 'info');
    }
  }

  async function startRobot() {
    if (!sessionToken || !brokerSession?.sessionActive) {
      showToast('Autentique primeiro uma sessão real na corretora antes de iniciar.', 'error');
      return;
    }

    const goalVal = Number(pGoal) || 500;
    const stopVal = Number(pStop) || 200;
    const entryVal = Number(pEntry) || 50;
    seenTradeEventsRef.current.clear();
    seenAutoStopRef.current = null;
    setStrategyLoading(true);

    try {
      const reqStartedAt = Date.now();
      const res = await fetch('/api/strategy/start', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionToken}`,
        },
        body: JSON.stringify({
          asset: pAsset,
          timeframe: pTimeframe,
          expiry: pExpiry,
          entryAmount: entryVal,
          profitGoal: goalVal,
          stopLoss: stopVal,
          maxOps: config.maxOps,
          maxLosses: config.maxLosses,
          marketHours: config.marketHours,
        }),
      });
      const reqFinishedAt = Date.now();

      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        strategy?: PublicStrategyState;
      };

      if (!res.ok || !data.ok || !data.strategy) {
        showToast(data.message || 'Não foi possível iniciar a análise na corretora.', 'error');
        setStrategyLoading(false);
        return;
      }

      setStrategyState(data.strategy);
      if (Number.isFinite(data.strategy.brokerTimeMs) && data.strategy.brokerTimeMs > 0) {
        const localMidMs = Math.round((reqStartedAt + reqFinishedAt) / 2);
        setBrokerClockOffsetMs(data.strategy.brokerTimeMs - localMidMs);
      }
      if (data.strategy.status === 'ERRO') {
        showToast(data.strategy.error || 'Erro ao ligar o feed de velas da corretora.', 'error');
        setStrategyLoading(false);
        return;
      }

      setRobotState({
        status: 'running',
        result: 0,
        trades: 0,
        wins: 0,
        consecutiveLosses: 0,
        goal: goalVal,
      });
      setHistory([]);

      showToast(
        `🤖 Robô iniciado • ${activeBrokerName} • ${pAsset} (${pTimeframe})`,
        'success'
      );
    } catch {
      showToast('Erro de rede ao iniciar o robô.', 'error');
    } finally {
      setStrategyLoading(false);
    }
  }

  async function pauseRobot() {
    if (!sessionToken) return;

    try {
      const res = await fetch('/api/strategy/pause', {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionToken}` },
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        strategy?: PublicStrategyState;
      };
      if (res.ok && data.ok && data.strategy) {
        setStrategyState(data.strategy);
      }
    } catch {
      // ignore transient error
    }

    if (robotState.status === 'running') {
      setRobotState((prev) => ({ ...prev, status: 'paused' }));
      showToast('⏸ Operações em pausa.', 'info');
    } else if (robotState.status === 'paused') {
      setRobotState((prev) => ({ ...prev, status: 'running' }));
      showToast('▶ Operações retomadas.', 'success');
    }
  }

  function stopRobot(reason?: string) {
    if (sessionToken) {
      void fetch('/api/strategy/stop', {
        method: 'POST',
        headers: { Authorization: `Bearer ${sessionToken}` },
      })
        .then((res) => res.json())
        .then((data: { ok?: boolean; strategy?: PublicStrategyState }) => {
          if (data.ok && data.strategy) setStrategyState(data.strategy);
        })
        .catch(() => {});
    }
    setRobotState((prev) => ({ ...prev, status: 'stopped' }));
    if (reason) showToast(reason, 'info');
  }

  async function handleStopClick() {
    if (sessionToken) {
      try {
        const res = await fetch('/api/strategy/stop', {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionToken}` },
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          strategy?: PublicStrategyState;
        };
        if (res.ok && data.ok && data.strategy) {
          setStrategyState(data.strategy);
        }
      } catch {
        // ignore network errors on stop
      }
    }

    setRobotState({
      status: 'stopped',
      result: 0,
      trades: 0,
      wins: 0,
      consecutiveLosses: 0,
      goal: Number(pGoal) || 500,
    });
    showToast('⏹ Robô parado. Análise dos ativos encerrada.', 'info');
  }

  async function logout() {
    if (sessionToken) {
      try {
        await fetch('/api/broker/disconnect', {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionToken}` },
        });
      } catch {
        // ignore network errors on disconnect
      }
    }
    setSessionToken(null);
    setBrokerSession(null);
    setStrategyState(null);
    setHistory([]);
    seenAutoStopRef.current = null;
    setBrokerPassword('');
    setRequires2fa(false);
    setVerificationToken('');
    setVerificationCode('');
    setRobotState((prev) => ({ ...prev, status: 'stopped' }));
    showToast('Ligação com a corretora terminada.', 'info');
    openBrokerPage();
  }

  // Modal de Configurações
  function openSettingsModal() {
    setModalTempAccount(config.account);
    setCfgMaxOps(String(config.maxOps));
    setCfgMaxLosses(String(config.maxLosses));
    setCfgMarketHours(config.marketHours);
    setSettingsOpen(true);
  }

  function closeSettingsModal() {
    setSettingsOpen(false);
  }

  async function saveSettings() {
    if (robotState.status === 'running' && modalTempAccount !== config.account) {
      showToast('Pare o robô antes de trocar de conta.', 'error');
      return;
    }

    if (modalTempAccount !== config.account) {
      const ok = await applyAccountSwitch(modalTempAccount);
      if (!ok) return;
    }

    const nextMaxOps = Number(cfgMaxOps) || 20;
    const nextMaxLosses = Number(cfgMaxLosses) || 3;
    const nextConfig = {
      account: modalTempAccount,
      maxOps: nextMaxOps,
      maxLosses: nextMaxLosses,
      marketHours: cfgMarketHours,
    };

    setConfig(nextConfig);
    setSettingsOpen(false);
    showToast(
      `Configurações guardadas • Conta ${nextConfig.account} • Máx. ${nextConfig.maxOps} ops • ${nextConfig.maxLosses} perdas • ${nextConfig.marketHours}`,
      'success'
    );
  }

  // API Pública window.GUANY
  const addTradeRef = useRef<(trade: TradeInput) => void>(() => {});
  addTradeRef.current = ({ asset, direction, timeframe, entry, result, amount }: TradeInput) => {
    const now = new Date().toTimeString().slice(0, 8);
    const isWin = result === 'WIN';

    const nextTrades = robotState.trades + 1;
    const nextWins = isWin ? robotState.wins + 1 : robotState.wins;
    const nextResult = isWin ? robotState.result + amount : robotState.result - amount;
    const nextConsecutiveLosses = isWin ? 0 : robotState.consecutiveLosses + 1;

    setBalances((prev) => ({
      ...prev,
      [config.account]: isWin ? prev[config.account] + amount : prev[config.account] - amount,
    }));

    setRobotState((prev) => ({
      ...prev,
      trades: nextTrades,
      wins: nextWins,
      result: nextResult,
      consecutiveLosses: nextConsecutiveLosses,
    }));

    const newItem: TradeItem = {
      id: `manual-${++tradeIdRef.current}`,
      orderId: null,
      time: now,
      timeframe,
      asset,
      direction,
      entry,
      expiry: pExpiry,
      expiresAtSec: null,
      expiresAtTime: null,
      status: result === 'EMPATE' ? 'EMPATE' : isWin ? 'WIN' : 'LOSS',
      amount: result === 'EMPATE' ? 0 : amount,
    };
    setHistory((prev) => [newItem, ...prev]);

    const stop = Number(pStop) || 200;
    if (nextResult >= robotState.goal) {
      showToast('🎯 Meta atingida! Sessão concluída com sucesso.', 'success');
      stopRobot();
    } else if (nextResult <= -Math.abs(stop)) {
      showToast('🛑 Stop Loss atingido. Sessão encerrada.', 'error');
      stopRobot();
    } else if (nextTrades >= config.maxOps) {
      showToast(`⏹ Limite de ${config.maxOps} operações atingido.`, 'info');
      stopRobot();
    } else if (nextConsecutiveLosses >= config.maxLosses) {
      showToast(`🛑 ${config.maxLosses} perdas seguidas. Sessão encerrada.`, 'error');
      stopRobot();
    }
  };

  useEffect(() => {
    window.GUANY = {
      addTrade: (trade: TradeInput) => addTradeRef.current(trade),
    };
    return () => {
      delete window.GUANY;
    };
  }, []);

  // Derivados de UI do robô (com estado real da ligação)
  const activeBalance = balances[config.account] ?? 0;
  const pct = Math.min(100, Math.max(0, (robotState.result / robotState.goal) * 100));
  const rateText =
    robotState.trades > 0 ? ((robotState.wins / robotState.trades) * 100).toFixed(0) + '%' : '—';
  const resultText =
    (robotState.result >= 0 ? '+ ' : '- ') + formatBRL(Math.abs(robotState.result), currency);
  const isDisabledParams = robotState.status === 'running' || robotState.status === 'paused';

  const activeBrokerName = brokerSession?.broker || broker;
  const selectedAccountLabel = brokerSession?.accountSelected || guanyEmail || brokerEmail || 'user@email.com';
  const selectedAccountIdSuffix =
    brokerSession?.accountId !== null && brokerSession?.accountId !== undefined
      ? ` • ID ${brokerSession.accountId}`
      : '';
  const isSessionConnected = Boolean(brokerSession?.sessionActive);
  const isPlatformOpen = Boolean(brokerSession?.platformOpen);

  const isRobotRunning =
    robotState.status === 'running' ||
    strategyState?.status === 'ANALISANDO' ||
    strategyState?.status === 'OPERANDO';
  const isRobotPaused = robotState.status === 'paused' || strategyState?.status === 'PAUSADA';

  const displayedAnalyzingAsset =
    isRobotRunning && strategyState?.currentlyAnalyzingAsset
      ? strategyState.currentlyAnalyzingAsset
      : strategyState?.currentlyAnalyzingAsset || (pAsset === 'Todos os Ativos' ? 'EUR/USD' : pAsset);

  const isOtcMarket =
    displayedAnalyzingAsset.includes('(OTC)') || strategyState?.marketType === 'OTC';

  const analyzingStatusText = isRobotRunning
    ? 'Analisando mercado...'
    : isRobotPaused
      ? 'Análise em pausa'
      : 'Robô inativo';

  // Sincronização temporal do candle com os timestamps reais dos candles da corretora
  const activeTimeframe = isRobotRunning && strategyState?.timeframe ? strategyState.timeframe : pTimeframe;
  const candlePeriodSec =
    isRobotRunning && strategyState?.candlePeriodSec
      ? strategyState.candlePeriodSec
      : activeTimeframe === 'S5'
        ? 5
        : activeTimeframe === 'M5'
          ? 300
          : activeTimeframe === 'M15'
            ? 900
            : 60;
  const candlePeriodMs = candlePeriodSec * 1000;
  const currentBrokerNowMs = nowTickMs + brokerClockOffsetMs;
  const hasRealCandleWindow =
    isRobotRunning &&
    Number.isFinite(strategyState?.candleStartMs) &&
    Number.isFinite(strategyState?.candleEndMs) &&
    (strategyState!.candleEndMs! - strategyState!.candleStartMs!) > 0 &&
    currentBrokerNowMs >= strategyState!.candleStartMs! &&
    currentBrokerNowMs < strategyState!.candleEndMs!;
  const candleElapsedMs = hasRealCandleWindow
    ? currentBrokerNowMs - strategyState!.candleStartMs!
    : ((currentBrokerNowMs % candlePeriodMs) + candlePeriodMs) % candlePeriodMs;
  const candleElapsedSec = Math.floor(candleElapsedMs / 1000);
  const candleRemainingSec = Math.max(0, Math.ceil((candlePeriodMs - candleElapsedMs) / 1000));
  const candleProgressPct = Math.min(100, Math.max(0, (candleElapsedMs / candlePeriodMs) * 100));

  return (
    <>
      <div className="bg-grid"></div>

      {/* ================= NAVBAR ================= */}
      <header className="navbar">
        <div className="nav-inner">
          <a className="brand" id="brandLink" onClick={showSalesPage}>
            <span className="brand-logo">
              <svg viewBox="0 0 36 28" width="32" height="24" fill="none">
                <defs>
                  <linearGradient id="g" x1="0" y1="0" x2="36" y2="28" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#38bdf8" />
                    <stop offset="55%" stopColor="#1d8cf8" />
                    <stop offset="100%" stopColor="#0051ff" />
                  </linearGradient>
                </defs>
                <path d="M2 25L10 4L18 17L26 4L34 25H27L25.5 20L18 26L10.5 20L9 25H2Z" fill="url(#g)" />
              </svg>
            </span>
            <span className="brand-text">
              GUANY <strong>IQ BOT</strong>
            </span>
          </a>

          <nav className={`desktop-nav${view !== 'sales' ? ' hidden' : ''}`} id="salesNav">
            <a href="#inicio">Início</a>
            <a href="#corretoras">Corretoras</a>
            <a href="#beneficios">O Robô</a>
            <a href="#planos">Planos</a>
            <a href="#faq">FAQ</a>
          </nav>

          <div className={`nav-actions${view !== 'sales' ? ' hidden' : ''}`} id="salesNavActions">
            <button className="btn-ghost" onClick={() => openLogin('Acesso')}>
              Entrar
            </button>
            <button className="btn-nav-cta" onClick={() => openLogin('Criar Conta')}>
              Criar conta
            </button>
            <button
              className="menu-btn"
              id="menuToggle"
              aria-label="Menu"
              onClick={() => setMobileMenuOpen((prev) => !prev)}
            >
              <span></span>
              <span></span>
              <span></span>
            </button>
          </div>

          <div className={`nav-actions${view !== 'login' ? ' hidden' : ''}`} id="loginNavActions">
            <button className="btn-ghost" onClick={showSalesPage}>
              ← Voltar
            </button>
          </div>

          <div className={`nav-actions${view !== 'broker' ? ' hidden' : ''}`} id="brokerNavActions">
            <button className="btn-ghost" onClick={() => openLogin(plan)}>
              ← Voltar ao Login
            </button>
          </div>

          <div className={`nav-actions${view !== 'robot' ? ' hidden' : ''}`} id="robotNavActions">
            <span className="user-chip" id="userChip">
              {selectedAccountLabel}
            </span>
            <button className="btn-logout" onClick={logout}>
              Desconectar
            </button>
          </div>
        </div>

        <div className={`mobile-menu${mobileMenuOpen ? ' open' : ''}`} id="mobileMenu">
          <a href="#inicio" onClick={() => setMobileMenuOpen(false)}>
            Início
          </a>
          <a href="#corretoras" onClick={() => setMobileMenuOpen(false)}>
            Corretoras
          </a>
          <a href="#beneficios" onClick={() => setMobileMenuOpen(false)}>
            O Robô
          </a>
          <a href="#planos" onClick={() => setMobileMenuOpen(false)}>
            Planos
          </a>
          <a href="#faq" onClick={() => setMobileMenuOpen(false)}>
            Perguntas frequentes
          </a>
          <div className="mobile-menu-actions">
            <button className="btn-ghost" onClick={() => openLogin('Acesso')}>
              Entrar
            </button>
            <button className="btn-nav-cta" onClick={() => openLogin('Criar Conta')}>
              Criar conta
            </button>
          </div>
        </div>
      </header>

      {/* =====================================================
           PASSO 1: PÁGINA DE VENDAS
      ====================================================== */}
      <main id="salesPage" className={view !== 'sales' ? 'hidden' : ''}>
        <section className="container section hero" id="inicio">
          <div className="badge">
            <span className="dot"></span>
            AUTOMAÇÃO INTELIGENTE PARA TRADING
          </div>

          <h1>
            Execute operações com <span>automação e inteligência artificial.</span>
          </h1>

          <p className="sub">
            O GUANY IQ BOT é um robô de operações que analisa continuamente o comportamento do preço, identifica oportunidades com alta precisão e automatiza a execução conforme os parâmetros definidos por você.
          </p>

          <p className="sub">
            Uma ferramenta tecnológica de apoio à operação — com controlo de sessão, gestão de risco e acompanhamento em tempo real.
          </p>

          <div className="hero-buttons">
            <button className="btn-primary" onClick={() => openLogin('Plano Selecionado')}>
              Começar agora <span className="arrow">→</span>
            </button>
            <a href="#corretoras" className="btn-secondary">
              Ver corretoras compatíveis
            </a>
          </div>

          <div className="trust-list">
            <div className="trust-item">
              <span className="trust-icon">🤖</span>
              <span>Execução automatizada 24h</span>
            </div>
            <div className="trust-item">
              <span className="trust-icon">🛡️</span>
              <span>Gestão de risco configurável</span>
            </div>
            <div className="trust-item">
              <span className="trust-icon">⚡</span>
              <span>Controlo total da sessão</span>
            </div>
          </div>
        </section>

        <section className="container section" id="corretoras">
          <div className="badge">
            <span className="dot"></span>
            INTEGRAÇÕES DISPONÍVEIS
          </div>

          <h2 className="section-title">
            Corretoras <span>compatíveis</span>
          </h2>

          <p className="sub">
            O robô foi concebido para operar através de integrações com corretoras suportadas, quando a ligação técnica estiver disponível. Clique numa corretora para a pré-selecionar.
          </p>

          <div className="brokers-grid">
            <div className="broker-card" onClick={() => preselectBroker('Zafirion')}>
              <span className="status">ONLINE</span>
              <h3 className="broker-name cyan">Zafirion</h3>
              <span className="broker-tag">Integração ativa</span>
            </div>
            <div className="broker-card" onClick={() => preselectBroker('AVALON')}>
              <span className="status">ONLINE</span>
              <h3 className="broker-name">AVALON</h3>
              <span className="broker-tag">Integração ativa</span>
            </div>
            <div className="broker-card" onClick={() => preselectBroker('Bullex')}>
              <span className="status">ONLINE</span>
              <h3 className="broker-name">Bullex</h3>
              <span className="broker-tag">Integração ativa</span>
            </div>
            <div className="broker-card" onClick={() => preselectBroker('Polarium')}>
              <span className="status">ONLINE</span>
              <h3 className="broker-name">
                POLARIUM <small>BROKER</small>
              </h3>
              <span className="broker-tag">Integração ativa</span>
            </div>
            <div className="broker-card" onClick={() => preselectBroker('Exnova')}>
              <span className="status">ONLINE</span>
              <h3 className="broker-name">Exnova</h3>
              <span className="broker-tag">Integração ativa</span>
            </div>
            <div className="broker-card" onClick={() => preselectBroker('IQ Option')}>
              <span className="status">ONLINE</span>
              <h3 className="broker-name orange">iq option</h3>
              <span className="broker-tag">Integração ativa</span>
            </div>
            <div className="broker-card" onClick={() => preselectBroker('Quotex')}>
              <span className="status">ONLINE</span>
              <h3 className="broker-name red">QUOTEX</h3>
              <span className="broker-tag">Integração ativa</span>
            </div>
            <div className="broker-card" onClick={() => preselectBroker('Pocket Option')}>
              <span className="status">ONLINE</span>
              <h3 className="broker-name">Pocket Option</h3>
              <span className="broker-tag">Integração ativa</span>
            </div>
            <div className="broker-card" onClick={() => preselectBroker('Binomo')}>
              <span className="status">ONLINE</span>
              <h3 className="broker-name yellow">BINOMO</h3>
              <span className="broker-tag">Integração ativa</span>
            </div>
            <div className="broker-card" onClick={() => preselectBroker('Deriv')}>
              <span className="status">ONLINE</span>
              <h3 className="broker-name crimson">deriv</h3>
              <span className="broker-tag">Integração ativa</span>
            </div>
            <div className="broker-card" onClick={() => preselectBroker('Olymp Trade')}>
              <span className="status">ONLINE</span>
              <h3 className="broker-name green">OLYMP TRADE</h3>
              <span className="broker-tag">Integração ativa</span>
            </div>
            <div className="broker-card">
              <span className="status">ONLINE</span>
              <h3 className="broker-name">
                +10 <small>OUTRAS</small>
              </h3>
              <span className="broker-tag">Em expansão</span>
            </div>
          </div>

          <p className="sub" style={{ marginTop: '16px', fontSize: '0.82rem' }}>
            O GUANY IQ BOT é uma plataforma tecnológica independente e não substitui a corretora.
          </p>
        </section>

        <section className="container section">
          <div className="stats-card">
            <div className="stat-item">
              <span className="stat-icon">⚡</span>
              <strong>Operação 24h</strong>
              <small>Execução automática contínua</small>
            </div>
            <div className="stat-item">
              <span className="stat-icon">🛡️</span>
              <strong>Controlo Total</strong>
              <small>Iniciar, pausar ou parar</small>
            </div>
            <div className="stat-item">
              <span className="stat-icon">🌐</span>
              <strong>+15</strong>
              <small>Integrações previstas</small>
            </div>
            <div className="stat-item">
              <span className="stat-icon">🎧</span>
              <strong>24/7</strong>
              <small>Suporte em português</small>
            </div>
          </div>
        </section>

        <section className="container section" id="beneficios">
          <div className="badge">
            <span className="dot"></span>
            CONTROLO DA OPERAÇÃO
          </div>

          <h2 className="section-title">
            O robô trabalha, <span>você controla.</span>
          </h2>

          <p className="sub">
            Configure os parâmetros da sessão, escolha o ativo e o período gráfico, e deixe os motores de análise acompanharem o mercado. Você decide quando iniciar, pausar ou parar.
          </p>

          <ul className="check-list">
            <li>Parâmetros de entrada, meta e limite de perda</li>
            <li>Seleção de ativo, período e expiração</li>
            <li>Análise contínua de múltiplos ativos em tempo real</li>
            <li>Apoio de inteligência artificial na leitura do contexto</li>
            <li>Painel moderno com estado da sessão em tempo real</li>
          </ul>
        </section>

        <section className="container section cta-final">
          <div className="badge">
            <span className="dot"></span>
            TECNOLOGIA, ANÁLISE E AUTOMAÇÃO
          </div>

          <h2 className="section-title">
            Centralize a sua <span>operação automatizada.</span>
          </h2>

          <p className="strong-line">
            Um único painel para configurar, acompanhar e controlar a execução das suas operações.
          </p>

          <p className="sub">
            O GUANY IQ BOT organiza a análise e executa conforme as suas regras. Sem promessas — apenas tecnologia ao serviço da sua disciplina operacional.
          </p>

          <button className="btn-primary" onClick={() => openLogin('Criar Conta')}>
            Criar minha conta agora <span className="arrow">→</span>
          </button>
        </section>

        <section className="container section" id="planos">
          <div className="badge">
            <span className="dot"></span>
            MODALIDADES DE ACESSO
          </div>

          <h2 className="section-title center">
            Planos e <span>acesso</span>
          </h2>

          <p className="sub center">
            Escolha a modalidade adequada ao seu perfil para aceder às ferramentas de automação e análise do robô.
          </p>

          <div className="plans-grid">
            <div className="plan-card">
              <h3>Gratuito</h3>
              <div className="plan-price">
                R$ 0 <small>/mês</small>
              </div>
              <p className="plan-desc">
                Acesso inicial para conhecer o painel e as ferramentas básicas do robô.
              </p>
              <ul>
                <li>Acesso ao painel</li>
                <li>1 integração ativa</li>
                <li>Suporte padrão</li>
              </ul>
              <button className="btn-plan-outline" onClick={() => openLogin('Plano Gratuito')}>
                Começar grátis
              </button>
            </div>

            <div className="plan-card featured">
              <span className="plan-tag">MAIS POPULAR</span>
              <h3>Pro</h3>
              <div className="plan-price">
                R$ 97 <small>/mês</small>
              </div>
              <p className="plan-desc">
                Acesso ampliado às ferramentas de automação e aos motores de análise.
              </p>
              <ul>
                <li>Robô em execução automática</li>
                <li>Todas as corretoras compatíveis</li>
                <li>Gestão de risco configurável</li>
                <li>Suporte prioritário</li>
              </ul>
              <button className="btn-plan-primary" onClick={() => openLogin('Plano Pro')}>
                Escolher Pro
              </button>
            </div>

            <div className="plan-card">
              <h3>Premium</h3>
              <div className="plan-price">
                R$ 197 <small>/mês</small>
              </div>
              <p className="plan-desc">
                Funcionalidades avançadas e acesso total ao ecossistema inteligente.
              </p>
              <ul>
                <li>Tudo do Pro</li>
                <li>Múltiplas sessões simultâneas</li>
                <li>Ferramentas exclusivas de IA</li>
                <li>Suporte dedicado 24/7</li>
              </ul>
              <button className="btn-plan-outline" onClick={() => openLogin('Plano Premium')}>
                Escolher Premium
              </button>
            </div>
          </div>
        </section>

        <section className="container section" id="faq">
          <div className="badge">
            <span className="dot"></span>
            PERGUNTAS FREQUENTES
          </div>

          <h2 className="section-title center">
            Tire suas <span>dúvidas</span>
          </h2>

          <div className="faq-list">
            <details className="faq-item">
              <summary>
                <span>O que é o GUANY IQ BOT?</span>
                <span className="faq-icon">+</span>
              </summary>
              <p className="faq-answer">
                É um robô de operações com tecnologia de ponta que analisa continuamente o mercado e automatiza a execução conforme os parâmetros definidos pelo utilizador.
              </p>
            </details>

            <details className="faq-item">
              <summary>
                <span>O GUANY é uma corretora?</span>
                <span className="faq-icon">+</span>
              </summary>
              <p className="faq-answer">
                Não. O GUANY IQ BOT é uma plataforma tecnológica independente de automação e análise. Não gere depósitos nem saques e não substitui a corretora.
              </p>
            </details>

            <details className="faq-item">
              <summary>
                <span>Preciso entender de trading?</span>
                <span className="faq-icon">+</span>
              </summary>
              <p className="faq-answer">
                O robô automatiza a análise e a execução conforme as regras configuradas, mas recomenda-se compreender os riscos e os parâmetros utilizados.
              </p>
            </details>

            <details className="faq-item">
              <summary>
                <span>Funciona com conta DEMO?</span>
                <span className="faq-icon">+</span>
              </summary>
              <p className="faq-answer">
                Sim, quando a corretora integrada disponibilizar esse tipo de conta e a ligação técnica estiver ativa.
              </p>
            </details>

            <details className="faq-item">
              <summary>
                <span>Quais corretoras são compatíveis?</span>
                <span className="faq-icon">+</span>
              </summary>
              <p className="faq-answer">
                Quotex, IQ Option, Binomo, Pocket Option, Deriv, Exnova, Polarium, Bullex, Olymp Trade, Zafirion, Avalon e outras em expansão.
              </p>
            </details>

            <details className="faq-item">
              <summary>
                <span>Posso parar o robô quando quiser?</span>
                <span className="faq-icon">+</span>
              </summary>
              <p className="faq-answer">
                Sim. Pode iniciar, pausar ou parar a execução a qualquer momento pelo painel de controlo.
              </p>
            </details>

            <details className="faq-item">
              <summary>
                <span>O robô garante lucros?</span>
                <span className="faq-icon">+</span>
              </summary>
              <p className="faq-answer">
                Não. Nenhum sistema de análise ou automação garante resultados positivos. O trading envolve riscos e pode resultar em perdas financeiras.
              </p>
            </details>
          </div>
        </section>

        <section className="container section">
          <div className="warning-box">
            <h3>⚠️ Aviso de Risco</h3>
            <p>
              O GUANY IQ BOT é uma ferramenta tecnológica de análise e automação. Não constitui garantia de lucro, aconselhamento financeiro personalizado ou promessa de rentabilidade.
            </p>
            <p>
              O trading envolve riscos e pode resultar na perda parcial ou total do capital utilizado. Resultados anteriores não garantem resultados futuros.
            </p>
            <p>
              A disponibilidade de operações, ativos e funcionalidades depende das corretoras e dos serviços externos integrados.
            </p>
          </div>
        </section>
      </main>

      {/* =====================================================
           PASSO 2: LOGIN GUANY
      ====================================================== */}
      <main id="loginPage" className={view !== 'login' ? 'hidden' : ''}>
        <div className="container auth-wrapper">
          <div style={{ width: '100%' }}>
            <div className="steps-bar">
              <span className="step-chip done">✓ Plano</span>
              <span className="step-sep">→</span>
              <span className="step-chip active">2. Acesso GUANY</span>
              <span className="step-sep">→</span>
              <span className="step-chip">3. Corretora</span>
              <span className="step-sep">→</span>
              <span className="step-chip">4. Robô</span>
            </div>

            <div className="login-header">
              <div className="badge">
                <span className="dot green"></span>
                PAINEL DE ACESSO AO ROBÔ
              </div>

              <h1 className="section-title">
                Entrar no <span>GUANY IQ BOT</span>
              </h1>

              <p className="sub center" style={{ marginBottom: 0 }}>
                Introduza as suas credenciais para aceder ao painel de controlo do robô.
              </p>
            </div>

            <div className="login-card">
              <div className="selected-plan-note">
                <span>Modalidade escolhida:</span>
                <strong id="selectedPlanLabel">{plan}</strong>
              </div>

              <form id="loginForm" noValidate onSubmit={handleLoginSubmit}>
                <div className="form-group">
                  <label htmlFor="email">E-mail</label>
                  <div className="input-wrap">
                    <span className="input-icon">✉</span>
                    <input
                      ref={emailInputRef}
                      type="email"
                      id="email"
                      className="form-input"
                      placeholder="seu@email.com"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor="password">Palavra-passe</label>
                  <div className="input-wrap">
                    <span className="input-icon">🔒</span>
                    <input
                      ref={passwordInputRef}
                      type={showPass ? 'text' : 'password'}
                      id="password"
                      className="form-input"
                      placeholder="••••••••"
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="toggle-pass"
                      id="togglePass"
                      aria-label="Mostrar palavra-passe"
                      onClick={() => setShowPass((prev) => !prev)}
                    >
                      {showPass ? '🙈' : '👁'}
                    </button>
                  </div>
                </div>

                <div className="form-options">
                  <label className="remember">
                    <input
                      type="checkbox"
                      id="remember"
                      checked={remember}
                      onChange={(e) => setRemember(e.target.checked)}
                    />
                    Lembrar-me
                  </label>
                  <a href="#" className="forgot-link" id="forgotLink" onClick={handleForgotClick}>
                    Esqueceu-se da palavra-passe?
                  </a>
                </div>

                <button type="submit" className="btn-primary" id="submitBtn" disabled={loginLoading}>
                  <span id="submitText">{loginBtnText}</span>
                  <span className="arrow">→</span>
                </button>
              </form>

              <button type="button" className="back-link" onClick={showSalesPage}>
                ← Voltar à página de vendas
              </button>

              <div className="security-note">
                🔒 Ligação segura e criptografada. Os seus dados estão protegidos.
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* =====================================================
           PASSO 3: LOGIN CORRETORA
      ====================================================== */}
      <main id="brokerPage" className={view !== 'broker' ? 'hidden' : ''}>
        <div className="container auth-wrapper">
          <div style={{ width: '100%' }}>
            <div className="steps-bar">
              <span className="step-chip done">✓ Plano</span>
              <span className="step-sep">→</span>
              <span className="step-chip done">✓ GUANY</span>
              <span className="step-sep">→</span>
              <span className="step-chip active">3. Ligar Corretora</span>
              <span className="step-sep">→</span>
              <span className="step-chip">4. Robô</span>
            </div>

            <div className="login-header">
              <div className="badge">
                <span className="dot green"></span>
                CONEXÃO COM A CORRETORA
              </div>

              <h1 className="section-title">
                Ligue a sua <span>conta de operação</span>
              </h1>

              <p className="sub center" style={{ marginBottom: 0 }}>
                Escolha a corretora e introduza os dados da conta para o robô receber permissão de operação.
              </p>
            </div>

            <div className="login-card">
              <div className="selected-plan-note">
                <span>Sessão GUANY autenticada:</span>
                <strong id="loggedUserLabel">{guanyEmail || 'Sessão autenticada'}</strong>
              </div>

              <form id="brokerForm" noValidate onSubmit={handleBrokerSubmit}>
                <div className="form-group">
                  <label htmlFor="brokerSelect">Corretora escolhida</label>
                  <div className="input-wrap">
                    <span className="input-icon">🏦</span>
                    <select
                      id="brokerSelect"
                      className="form-select"
                      required
                      value={broker}
                      onChange={(e) => {
                        setBroker(e.target.value);
                        setRequires2fa(false);
                        setVerificationToken('');
                        setVerificationCode('');
                      }}
                    >
                      <option value="Zafirion">Zafirion</option>
                      <option value="AVALON">AVALON</option>
                      <option value="Bullex">Bullex</option>
                      <option value="Polarium">Polarium Broker</option>
                      <option value="Exnova">Exnova</option>
                      <option value="IQ Option">IQ Option</option>
                      <option value="Quotex">Quotex</option>
                      <option value="Pocket Option">Pocket Option</option>
                      <option value="Binomo">Binomo</option>
                      <option value="Deriv">Deriv</option>
                      <option value="Olymp Trade">Olymp Trade</option>
                    </select>
                  </div>
                </div>

                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label>Tipo de conta na corretora</label>
                </div>
                <div className="account-toggle" id="accountToggle">
                  <button
                    type="button"
                    className={`acc-btn${brokerAccountType === 'DEMO' ? ' active' : ''}`}
                    data-acc="DEMO"
                    onClick={() => setBrokerAccountType('DEMO')}
                  >
                    Conta DEMO
                  </button>
                  <button
                    type="button"
                    className={`acc-btn${brokerAccountType === 'REAL' ? ' active' : ''}`}
                    data-acc="REAL"
                    onClick={() => setBrokerAccountType('REAL')}
                  >
                    Conta REAL
                  </button>
                </div>

                <div className="form-group">
                  <label htmlFor="brokerEmail" id="brokerEmailLabel">
                    {brokerAccountType === 'DEMO'
                      ? 'E-mail / ID da conta DEMO'
                      : 'E-mail / ID da conta REAL'}
                  </label>
                  <div className="input-wrap">
                    <span className="input-icon">✉</span>
                    <input
                      ref={brokerEmailRef}
                      type="text"
                      id="brokerEmail"
                      className="form-input"
                      placeholder="email@corretora.com ou ID"
                      required
                      value={brokerEmail}
                      onChange={(e) => setBrokerEmail(e.target.value)}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor="brokerPassword">Palavra-passe da corretora</label>
                  <div className="input-wrap">
                    <span className="input-icon">🔑</span>
                    <input
                      ref={brokerPasswordRef}
                      type={showBrokerPass ? 'text' : 'password'}
                      id="brokerPassword"
                      className="form-input"
                      placeholder="••••••••"
                      required
                      value={brokerPassword}
                      onChange={(e) => setBrokerPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="toggle-pass"
                      id="toggleBrokerPass"
                      aria-label="Mostrar palavra-passe"
                      onClick={() => setShowBrokerPass((prev) => !prev)}
                    >
                      {showBrokerPass ? '🙈' : '👁'}
                    </button>
                  </div>
                </div>

                {requires2fa && (
                  <div className="form-group">
                    <label htmlFor="verificationCode">Código de verificação (2FA)</label>
                    <div className="input-wrap">
                      <span className="input-icon">🛡️</span>
                      <input
                        ref={verificationCodeRef}
                        type="text"
                        id="verificationCode"
                        className="form-input"
                        placeholder="Código 2FA recebido"
                        value={verificationCode}
                        onChange={(e) => setVerificationCode(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  className="btn-primary"
                  id="brokerSubmitBtn"
                  disabled={brokerLoading}
                >
                  <span id="brokerSubmitText">{brokerBtnText}</span>
                  <span className="arrow">→</span>
                </button>
              </form>

              <button type="button" className="back-link" onClick={() => openLogin(plan)}>
                ← Voltar ao login GUANY
              </button>

              <div className="security-note">
                🔒 As credenciais são usadas apenas para estabelecer a ligação de operação com a corretora selecionada.
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* =====================================================
           PASSO 4: PAINEL DO ROBÔ
      ====================================================== */}
      <main id="robotPage" className={view !== 'robot' ? 'hidden' : ''}>
        <div className="container">
          {/* ===== CABEÇALHO DO ROBÔ ===== */}
          <section
            className={`robot-header-card${
              robotState.status === 'running'
                ? ' running'
                : robotState.status === 'paused'
                  ? ' paused'
                  : isSessionConnected
                    ? ' running'
                    : ''
            }`}
            id="robotHeader"
          >
            <button
              className="settings-btn"
              id="openSettingsBtn"
              title="Configurações da conta e da sessão"
              aria-label="Configurações"
              onClick={openSettingsModal}
            >
              ⚙️
            </button>

            <div className="robot-avatar">
              <svg viewBox="0 0 64 64" width="50" height="50" fill="none">
                <defs>
                  <linearGradient id="rbGrad" x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stopColor="#38bdf8" />
                    <stop offset="100%" stopColor="#0051ff" />
                  </linearGradient>
                </defs>
                <line x1="32" y1="6" x2="32" y2="14" stroke="url(#rbGrad)" strokeWidth="3" strokeLinecap="round" />
                <circle cx="32" cy="6" r="3.5" fill="url(#rbGrad)" />
                <rect x="10" y="16" width="44" height="34" rx="10" fill="none" stroke="url(#rbGrad)" strokeWidth="3" />
                <circle cx="22" cy="32" r="4" fill="url(#rbGrad)" />
                <circle cx="42" cy="32" r="4" fill="url(#rbGrad)" />
                <path d="M22 42 Q32 48 42 42" stroke="url(#rbGrad)" strokeWidth="3" strokeLinecap="round" fill="none" />
                <rect x="3" y="27" width="6" height="12" rx="3" fill="url(#rbGrad)" />
                <rect x="55" y="27" width="6" height="12" rx="3" fill="url(#rbGrad)" />
              </svg>
            </div>

            <span
              className={`status-badge${
                robotState.status === 'running'
                  ? ' running'
                  : robotState.status === 'paused'
                    ? ' paused'
                    : isSessionConnected
                      ? ' running'
                      : ''
              }`}
              id="statusBadge"
            >
              {robotState.status === 'running'
                ? 'EM OPERAÇÃO'
                : robotState.status === 'paused'
                  ? 'PAUSADO'
                  : isSessionConnected
                    ? 'SESSÃO ATIVA'
                    : 'EM ESPERA'}
            </span>

            <h1 className="robot-title">
              GUANY <span>AI AGENT</span>
            </h1>
            <p className="robot-subtitle">
              {isSessionConnected
                ? isPlatformOpen
                  ? 'Sessão ativa • Plataforma de negociação aberta'
                  : 'Sessão ativa • Aguardando plataforma'
                : 'Robô de operações automáticas'}
            </p>

            <div className="broker-chip">
              <span>🔌</span>
              <span>
                {isSessionConnected ? 'Autenticado em ' : 'Ligado a '}
                <strong id="brokerLabel">{activeBrokerName}</strong>
                {isPlatformOpen ? ' • Plataforma aberta' : ''}
              </span>
            </div>
          </section>

          {/* ===== SALDO + CONTAS ===== */}
          <section className="balance-card">
            <div className="balance-top">
              <span className="balance-label">Saldo da Conta Ativa</span>
              <span className="balance-active-tag" id="activeAccountTag">
                {config.account}
              </span>
            </div>
            <div className="balance-value" id="balanceValue">
              {formatBRL(activeBalance, currency)}
            </div>
            <div className="balance-sub" id="balanceSub">
              Conta <strong id="accountTypeLabel">{config.account}</strong> •{' '}
              <span id="accountBrokerLabel">
                {activeBrokerName} • {selectedAccountLabel}
                {selectedAccountIdSuffix}
              </span>
            </div>

            <div className="account-tabs" id="accountTabs">
              <button
                className={`acc-tab${config.account === 'DEMO' ? ' active' : ''}`}
                data-acc="DEMO"
                onClick={() => handleSelectAccountTab('DEMO')}
              >
                <span className="acc-name">DEMO</span>
                <span className="acc-balance" data-balance="demo">
                  {formatBRL(balances.DEMO, currency)}
                </span>
              </button>
              <button
                className={`acc-tab real${config.account === 'REAL' ? ' active' : ''}`}
                data-acc="REAL"
                onClick={() => handleSelectAccountTab('REAL')}
              >
                <span className="acc-name">REAL</span>
                <span className="acc-balance" data-balance="real">
                  {formatBRL(balances.REAL, currency)}
                </span>
              </button>
              <button
                className={`acc-tab tournament${config.account === 'TOURNAMENT' ? ' active' : ''}`}
                data-acc="TOURNAMENT"
                onClick={() => handleSelectAccountTab('TOURNAMENT')}
              >
                <span className="acc-name">TORNEIO</span>
                <span className="acc-balance" data-balance="tournament">
                  {formatBRL(balances.TOURNAMENT, currency)}
                </span>
              </button>
            </div>
          </section>

          {/* ===== PROGRESSO DA META ===== */}
          <section
            className={`progress-card${robotState.status === 'stopped' ? ' hidden' : ''}`}
            id="progressCard"
          >
            <div className="progress-header">
              <span className="progress-label">Progresso da Meta</span>
              <span className="progress-value" id="progressValue">
                {`${formatBRL(robotState.result, currency)} / ${formatBRL(robotState.goal, currency)}`}
              </span>
            </div>
            <div className="progress-bar">
              <div className="progress-fill" id="progressFill" style={{ width: `${pct}%` }}></div>
            </div>
          </section>

          {/* ===== PARÂMETROS ===== */}
          <section className="panel-card">
            <h2 className="panel-title">
              <span className="icon">⚙️</span>
              Parâmetros da Sessão
            </h2>

            <div className="params-grid">
              <div className="form-group">
                <label htmlFor="pEntry">Valor de entrada (R$)</label>
                <div className="input-wrap">
                  <span className="input-icon">💰</span>
                  <input
                    type="number"
                    id="pEntry"
                    className="form-input"
                    value={pEntry}
                    min={1}
                    step={1}
                    disabled={isDisabledParams}
                    onChange={(e) => setPEntry(e.target.value)}
                  />
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="pGoal">Meta de lucro (R$)</label>
                <div className="input-wrap">
                  <span className="input-icon">🎯</span>
                  <input
                    type="number"
                    id="pGoal"
                    className="form-input"
                    value={pGoal}
                    min={10}
                    step={10}
                    disabled={isDisabledParams}
                    onChange={(e) => {
                      setPGoal(e.target.value);
                      setRobotState((prev) => ({
                        ...prev,
                        goal: Number(e.target.value) || 500,
                      }));
                    }}
                  />
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="pStop">Stop Loss (R$)</label>
                <div className="input-wrap">
                  <span className="input-icon">🛑</span>
                  <input
                    type="number"
                    id="pStop"
                    className="form-input"
                    value={pStop}
                    min={10}
                    step={10}
                    disabled={isDisabledParams}
                    onChange={(e) => setPStop(e.target.value)}
                  />
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="pAsset">Ativo</label>
                <div className="input-wrap">
                  <span className="input-icon">📈</span>
                  <select
                    id="pAsset"
                    className="form-select"
                    value={pAsset}
                    disabled={isDisabledParams}
                    onChange={(e) => setPAsset(e.target.value)}
                  >
                    <option value="Todos os Ativos">Todos os Ativos (Varredura Contínua)</option>
                    <option value="EUR/USD">EUR/USD</option>
                    <option value="GBP/USD">GBP/USD</option>
                    <option value="USD/JPY">USD/JPY</option>
                    <option value="EUR/USD (OTC)">EUR/USD (OTC)</option>
                    <option value="GBP/USD (OTC)">GBP/USD (OTC)</option>
                    <option value="USD/JPY (OTC)">USD/JPY (OTC)</option>
                    <option value="BTC/USD">BTC/USD</option>
                    <option value="ETH/USD">ETH/USD</option>
                    <option value="XAU/USD">XAU/USD (Ouro)</option>
                  </select>
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="pTimeframe">Timeframe</label>
                <div className="input-wrap">
                  <span className="input-icon">⏱️</span>
                  <select
                    id="pTimeframe"
                    className="form-select"
                    value={pTimeframe}
                    disabled={isDisabledParams}
                    onChange={(e) => {
                      const nextTf = e.target.value;
                      setPTimeframe(nextTf);
                      if (nextTf === 'S5') setPExpiry('10 seg');
                      else if (nextTf === 'M5') setPExpiry('5 min');
                      else if (nextTf === 'M1') setPExpiry('1 min');
                    }}
                  >
                    <option value="S5">S5 (5 seg)</option>
                    <option value="M1">M1 (1 min)</option>
                    <option value="M5">M5 (5 min)</option>
                    <option value="M15">M15 (15 min)</option>
                  </select>
                </div>
              </div>

              <div className="form-group">
                <label htmlFor="pExpiry">Expiração</label>
                <div className="input-wrap">
                  <span className="input-icon">⌛</span>
                  <select
                    id="pExpiry"
                    className="form-select"
                    value={pExpiry}
                    disabled={isDisabledParams}
                    onChange={(e) => setPExpiry(e.target.value)}
                  >
                    <option value="10 seg">10 segundos</option>
                    <option value="1 min">1 minuto</option>
                    <option value="2 min">2 minutos</option>
                    <option value="5 min">5 minutos</option>
                  </select>
                </div>
              </div>
            </div>
          </section>

          {/* ===== CONTROLES ===== */}
          <section className="panel-card">
            <button
              className="btn-start"
              id="btnStart"
              disabled={robotState.status !== 'stopped' || strategyLoading}
              onClick={startRobot}
            >
              <span className="icon">▶</span>
              <span id="btnStartText">
                {strategyLoading
                  ? 'A ligar ao feed real da corretora...'
                  : robotState.status === 'running'
                    ? 'Robô em Execução'
                    : 'Iniciar Robô'}
              </span>
            </button>

            <div className="control-row">
              <button
                className="btn-control pause"
                id="btnPause"
                disabled={robotState.status === 'stopped'}
                onClick={pauseRobot}
              >
                <span>⏸</span>
                <span id="btnPauseText">
                  {robotState.status === 'paused' ? 'Retomar' : 'Pausar'}
                </span>
              </button>
              <button
                className="btn-control stop"
                id="btnStop"
                disabled={robotState.status === 'stopped'}
                onClick={handleStopClick}
              >
                <span>⏹</span>
                <span>Parar</span>
              </button>
            </div>
          </section>

          {/* ===== MÉTRICAS ===== */}
          <section className="panel-card">
            <h2 className="panel-title">
              <span className="icon">📊</span>
              Resumo da Sessão
            </h2>

            <div className="metrics-grid">
              <div className="metric-item">
                <small>Resultado</small>
                <strong id="mResult" className={robotState.result >= 0 ? 'positive' : 'negative'}>
                  {resultText}
                </strong>
              </div>
              <div className="metric-item">
                <small>Operações</small>
                <strong id="mTrades">{robotState.trades}</strong>
              </div>
              <div className="metric-item">
                <small>Acertos</small>
                <strong id="mWins">{robotState.trades > 0 ? robotState.wins : '—'}</strong>
              </div>
              <div className="metric-item">
                <small>Taxa</small>
                <strong id="mRate">{rateText}</strong>
              </div>
            </div>
          </section>

          {/* ===== ATIVOS EM ANÁLISE ===== */}
          <section className="panel-card" id="analyzingAssetsCard">
            <h2 className="panel-title">
              <span className="icon">🔍</span>
              Ativos em Análise
            </h2>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '12px 14px',
                background: 'rgba(15, 23, 42, 0.45)',
                border: '1px solid var(--border)',
                borderRadius: '14px',
                marginBottom: '14px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div
                  style={{
                    position: 'relative',
                    width: '12px',
                    height: '12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      width: '100%',
                      height: '100%',
                      borderRadius: '50%',
                      background: isRobotRunning ? '#10b981' : '#64748b',
                      opacity: 0.75,
                      animation: isRobotRunning
                        ? 'analyzingPing 1.5s cubic-bezier(0, 0, 0.2, 1) infinite'
                        : 'none',
                    }}
                  />
                  <span
                    style={{
                      position: 'relative',
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      background: isRobotRunning ? '#10b981' : '#64748b',
                    }}
                  />
                </div>

                <div>
                  <div
                    style={{
                      fontSize: '1.05rem',
                      fontWeight: 800,
                      color: '#f8fafc',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                    }}
                  >
                    <span>{displayedAnalyzingAsset}</span>
                    <span
                      style={{
                        fontSize: '0.68rem',
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: '6px',
                        background: isOtcMarket
                          ? 'rgba(234, 179, 8, 0.16)'
                          : 'rgba(56, 189, 248, 0.16)',
                        color: isOtcMarket ? '#facc15' : '#38bdf8',
                        border: isOtcMarket
                          ? '1px solid rgba(234, 179, 8, 0.3)'
                          : '1px solid rgba(56, 189, 248, 0.3)',
                      }}
                    >
                      {isOtcMarket ? 'OTC' : 'Mercado Aberto'}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: '0.78rem',
                      color: isRobotRunning ? '#38bdf8' : '#94a3b8',
                      fontWeight: 600,
                      marginTop: '2px',
                    }}
                  >
                    {analyzingStatusText}
                  </div>
                </div>
              </div>

              <div style={{ textAlign: 'right' }}>
                <div
                  style={{
                    fontSize: '0.7rem',
                    color: '#94a3b8',
                    textTransform: 'uppercase',
                    letterSpacing: '0.5px',
                  }}
                >
                  Timeframe
                </div>
                <div style={{ fontSize: '0.88rem', fontWeight: 800, color: '#e2e8f0' }}>
                  {pTimeframe}
                </div>
              </div>
            </div>

            {/* Linha de progresso temporal do candle atual sincronizada com relógio real da corretora */}
            <div className="candle-progress-block">
              <div
                className="progress-header"
                style={{ marginBottom: '6px', display: 'flex', justifyContent: 'space-between' }}
              >
                <span className="progress-label" style={{ fontSize: '0.76rem', color: '#94a3b8' }}>
                  Tempo do candle atual ({pTimeframe})
                </span>
                <span
                  className="progress-value"
                  style={{
                    fontSize: '0.82rem',
                    fontWeight: 700,
                    fontFamily: 'monospace',
                    color: '#38bdf8',
                  }}
                >
                  {formatCountdown(candleElapsedSec)} / {formatCountdown(candlePeriodSec)}
                </span>
              </div>

              <div
                className="progress-bar"
                style={{
                  height: '8px',
                  borderRadius: '999px',
                  background: 'rgba(15, 23, 42, 0.85)',
                  border: '1px solid rgba(56, 189, 248, 0.25)',
                  overflow: 'hidden',
                  position: 'relative',
                }}
              >
                <div
                  className="progress-fill"
                  style={{
                    height: '100%',
                    width: `${candleProgressPct.toFixed(1)}%`,
                    borderRadius: '999px',
                    background: 'linear-gradient(90deg, #06b6d4, #10b981)',
                    boxShadow: '0 0 12px rgba(6, 182, 212, 0.55)',
                    transition: candleProgressPct < 2 ? 'none' : 'width 0.2s linear',
                  }}
                />
              </div>

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  marginTop: '6px',
                  fontSize: '0.72rem',
                  color: '#94a3b8',
                }}
              >
                <span>
                  {isRobotRunning ? 'Sincronizado com relógio real da corretora' : 'Robô inativo'}
                </span>
                <span>
                  {isRobotRunning
                    ? `Novo candle em ${candleRemainingSec}s`
                    : 'Aguardando início do robô'}
                </span>
              </div>
            </div>
          </section>

          {/* ===== HISTÓRICO ===== */}
          <section className="panel-card">
            <h2 className="panel-title">
              <span className="icon">📜</span>
              Histórico de Operações
            </h2>

            <div className="history-list" id="historyList">
              {history.map((item) => {
                const isOpen = item.status === 'OPEN';
                const isDraw = item.status === 'EMPATE';
                const remainingSec = isOpen
                  ? computeRemainingSeconds(item.expiresAtSec, nowTickMs + brokerClockOffsetMs)
                  : 0;
                const itemClass = isOpen
                  ? 'open'
                  : isDraw
                    ? 'draw'
                    : item.status === 'WIN'
                      ? 'win'
                      : 'loss';

                return (
                  <div key={item.id} className={`history-item ${itemClass}`}>
                    <div className="h-time">
                      <strong>{item.time}</strong>
                      <span>{item.timeframe}</span>
                    </div>
                    <div className="h-info">
                      <div className="h-asset">{item.asset}</div>
                      <div className="h-meta">
                        <span className={`h-dir ${item.direction === 'CALL' ? 'call' : 'put'}`}>
                          {item.direction === 'CALL' ? 'CALL ▲' : 'PUT ▼'}
                        </span>
                        Entrada: {formatBRL(item.entry, currency)} • Exp: {item.expiry}
                        {item.expiresAtTime ? ` (${item.expiresAtTime})` : ''}
                      </div>
                    </div>
                    <div className={`h-result ${itemClass}`}>
                      {isOpen ? (
                        <>
                          {formatCountdown(remainingSec)}
                          <small>{remainingSec > 0 ? 'Em andamento' : 'A confirmar...'}</small>
                        </>
                      ) : isDraw ? (
                        <>
                          = {formatBRL(0, currency)}
                          <small>EMPATE</small>
                        </>
                      ) : (
                        <>
                          {item.status === 'WIN' ? '+' : '-'} {formatBRL(item.amount, currency)}
                          <small>{item.status === 'WIN' ? 'WIN' : 'LOSS'}</small>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}

              <div className={`history-empty${history.length > 0 ? ' hidden' : ''}`} id="historyEmpty">
                <div className="empty-icon">📊</div>
                <p>Sem operações registadas nesta sessão</p>
                <small>As operações aparecerão aqui conforme forem executadas pela corretora.</small>
              </div>
            </div>
          </section>
        </div>
      </main>

      {/* =====================================================
           MODAL DE CONFIGURAÇÕES DA CONTA E SESSÃO
      ====================================================== */}
      <div
        className={`modal-overlay${settingsOpen ? ' open' : ''}`}
        id="settingsModal"
        onClick={(e) => {
          if (e.target === e.currentTarget) closeSettingsModal();
        }}
      >
        <div className="modal-card">
          <div className="modal-header">
            <div>
              <h3>
                ⚙️ Configurações da <span>Conta e Sessão</span>
              </h3>
              <small>Ajuste os limites, tipo de conta e horário de operação do robô.</small>
            </div>
            <button
              className="modal-close"
              id="closeSettingsBtn"
              aria-label="Fechar"
              onClick={closeSettingsModal}
            >
              ✕
            </button>
          </div>

          {/* Conta ativa */}
          <div className="modal-section-title">Conta Ativa para Operação</div>
          <div className="modal-account-grid" id="modalAccountGrid">
            <button
              className={`modal-acc${modalTempAccount === 'DEMO' ? ' active' : ''}`}
              data-acc="DEMO"
              onClick={() => setModalTempAccount('DEMO')}
            >
              <strong>DEMO</strong>
              <small data-balance="demo">{formatBRL(balances.DEMO, currency)}</small>
            </button>
            <button
              className={`modal-acc${modalTempAccount === 'REAL' ? ' active' : ''}`}
              data-acc="REAL"
              onClick={() => setModalTempAccount('REAL')}
            >
              <strong>REAL</strong>
              <small data-balance="real">{formatBRL(balances.REAL, currency)}</small>
            </button>
            <button
              className={`modal-acc${modalTempAccount === 'TOURNAMENT' ? ' active' : ''}`}
              data-acc="TOURNAMENT"
              onClick={() => setModalTempAccount('TOURNAMENT')}
            >
              <strong>TORNEIO</strong>
              <small data-balance="tournament">{formatBRL(balances.TOURNAMENT, currency)}</small>
            </button>
          </div>

          {/* Limites */}
          <div className="modal-section-title">Limites de Operação</div>
          <div className="form-group">
            <label htmlFor="cfgMaxOps">Máximo de operações por sessão</label>
            <div className="input-wrap">
              <span className="input-icon">🔢</span>
              <input
                type="number"
                id="cfgMaxOps"
                className="form-input"
                value={cfgMaxOps}
                min={1}
                step={1}
                onChange={(e) => setCfgMaxOps(e.target.value)}
              />
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="cfgMaxLosses">Máximo de perdas seguidas</label>
            <div className="input-wrap">
              <span className="input-icon">🛑</span>
              <input
                type="number"
                id="cfgMaxLosses"
                className="form-input"
                value={cfgMaxLosses}
                min={1}
                step={1}
                onChange={(e) => setCfgMaxLosses(e.target.value)}
              />
            </div>
          </div>

          {/* Horário de operação */}
          <div className="modal-section-title">Horário de Operação</div>
          <div className="form-group">
            <label htmlFor="cfgMarketHours">Janela de mercado do robô</label>
            <div className="input-wrap">
              <span className="input-icon">🕒</span>
              <select
                id="cfgMarketHours"
                className="form-select"
                value={cfgMarketHours}
                onChange={(e) => setCfgMarketHours(e.target.value as MarketHours)}
              >
                <option value="UTC">UTC (Sessão contínua)</option>
                <option value="OPEN">Apenas com mercado aberto</option>
                <option value="BOTH">Ambos (UTC + mercado aberto)</option>
              </select>
            </div>
          </div>

          <div className="modal-actions">
            <button className="modal-btn cancel" id="cancelSettingsBtn" onClick={closeSettingsModal}>
              Cancelar
            </button>
            <button className="modal-btn save" id="saveSettingsBtn" onClick={saveSettings}>
              Guardar
            </button>
          </div>
        </div>
      </div>

      {/* ================= FOOTER ================= */}
      <footer className="footer">
        <div className="container">
          <div className="footer-brand">
            <a className="brand" onClick={showSalesPage}>
              <span className="brand-logo">
                <svg viewBox="0 0 36 28" width="28" height="22" fill="none">
                  <path d="M2 25L10 4L18 17L26 4L34 25H27L25.5 20L18 26L10.5 20L9 25H2Z" fill="url(#g)" />
                </svg>
              </span>
              <span className="brand-text">
                GUANY <strong>IQ BOT</strong>
              </span>
            </a>
            <p>Inteligência artificial, análise de mercado e tecnologia de automação de operações.</p>
          </div>

          <div className="footer-links">
            <a href="#inicio">Início</a>
            <a href="#corretoras">Corretoras</a>
            <a href="#beneficios">O Robô</a>
            <a href="#planos">Planos</a>
            <a href="#faq">Ajuda</a>
            <a href="#inicio">Termos e condições</a>
            <a href="#inicio">Política de privacidade</a>
            <a href="#inicio">Aviso de risco</a>
          </div>

          <p className="footer-email">support@guanyiqbot.com</p>

          <div className="footer-bottom">
            <p>© 2026 GUANY IQ BOT. Todos os direitos reservados.</p>
            <p>
              GUANY IQ BOT é uma plataforma tecnológica independente. Não é uma corretora e não garante resultados financeiros. O trading envolve riscos.
            </p>
          </div>
        </div>
      </footer>

      <div className="toast-container" id="toastContainer">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={`toast ${toast.type}`}
            style={toast.fading ? { opacity: 0, transition: '0.3s ease' } : undefined}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </>
  );
}
