"use client";

import { FormEvent, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AccountUser } from "../lib/auth";
import type { SiteProduct } from "../lib/site-product";
import { DeferredViewBoundary } from "./DeferredViewBoundary";
// Vinext only advertises statically reachable client CSS during SSR. Keep the
// Dashboard styles eager so its server-rendered shell never flashes unstyled.
import "./dashboard/dashboard.css";
import { LandingPage } from "./LandingPage";
import { PassExamDownloads } from "./PassExamDownloads";
import { CREDIT_PACKS, TRIAL_CREDITS, isCheckoutProvider, type CreditPackId, type PaymentProvider } from "../lib/payments/catalog";

// These views are only needed after navigation or starting a QR checkout.
// Keep the public landing page eager so its full content is server rendered.
const Dashboard = lazy(() => import("./dashboard/Dashboard").then(module => ({ default: module.Dashboard })));
const QRCodeSVG = lazy(() => import("qrcode.react").then(module => ({ default: module.QRCodeSVG })));

type Locale = "zh" | "en";
type AuthMode = "login" | "register" | "forgot" | "reset" | "change";
type PackId = CreditPackId;

type User = AccountUser;

interface Transaction {
  id: string;
  amount: number;
  balanceAfter: number;
  type: string;
  createdAt: number;
}

const copy = {
  zh: {
    signIn: "登录",
    account: "我的账户",
    authLogin: "登录 PassWisely",
    authRegister: "创建账户",
    email: "邮箱",
    password: "密码",
    passwordHint: "8–32 位；注册或设置新密码时需包含字母和数字",
    submitLogin: "登录",
    submitRegister: `注册并领取 ${TRIAL_CREDITS} 积分`,
    switchRegister: "还没有账户？立即注册",
    switchLogin: "已有账户？直接登录",
    forgotPassword: "忘记密码？",
    forgotTitle: "找回密码",
    forgotLead: "输入注册邮箱，我们会发送安全的重置链接。",
    sendReset: "发送重置邮件",
    resetSent: "如果该邮箱已注册，重置链接已发送，请检查收件箱和垃圾邮件。",
    resetTitle: "设置新密码",
    currentPassword: "当前密码",
    newPassword: "新密码",
    confirmPassword: "确认新密码",
    changePassword: "修改密码",
    passwordChanged: "密码已更新。",
    passwordMismatch: "两次输入的新密码不一致。",
    close: "关闭",
    balance: "当前积分",
    history: "积分明细",
    logout: "退出登录",
    emptyHistory: "暂无积分变动记录",
    paymentSuccess: "支付成功，积分到账可能需要几秒。",
    paymentLead: "人民币支付，由福建智感灵眸科技有限公司收款。",
  },
  en: {
    signIn: "Sign in",
    account: "Account",
    authLogin: "Sign in to PassWisely",
    authRegister: "Create your account",
    email: "Email",
    password: "Password",
    passwordHint: "8–32 characters; registration and new passwords require a letter and a number",
    submitLogin: "Sign in",
    submitRegister: `Create account + get ${TRIAL_CREDITS} credits`,
    switchRegister: "New to PassWisely? Create an account",
    switchLogin: "Already registered? Sign in",
    forgotPassword: "Forgot password?",
    forgotTitle: "Reset your password",
    forgotLead: "Enter your account email and we’ll send a secure reset link.",
    sendReset: "Send reset email",
    resetSent:
      "If that email is registered, a reset link has been sent. Check your inbox and spam folder.",
    resetTitle: "Choose a new password",
    currentPassword: "Current password",
    newPassword: "New password",
    confirmPassword: "Confirm new password",
    changePassword: "Change password",
    passwordChanged: "Your password has been updated.",
    passwordMismatch: "The new passwords do not match.",
    close: "Close",
    balance: "Credit balance",
    history: "Credit activity",
    logout: "Sign out",
    emptyHistory: "No credit activity yet",
    paymentSuccess:
      "Payment received. New credits may take a few seconds to appear.",
    paymentLead: "Payment is collected in CNY by Fujian Zhigan Lingmou Technology Co., Ltd.",
  },
} as const;

const passExamCopy = {
  zh: {
    authLogin: "登录 PassExam",
    authRegister: "注册 PassExam 账户",
    paymentLead: "以人民币购买 PassExam 积分。",
  },
  en: {
    authLogin: "Sign in to PassExam",
    authRegister: "Create a PassExam account",
    switchRegister: "New to PassExam? Create an account",
    paymentLead: "Pay in CNY for PassExam credits.",
  },
} as const;

function Logo({ product }: { product: SiteProduct }) {
  if (product === "passexam") {
    return <a className="brand" href="#top" aria-label="PassExam home">PassExam</a>;
  }
  return (
    <a className="brand" href="#top" aria-label="PassWisely home">
      <img
        className="brand-mark"
        src="/passwisely-logo.png"
        alt=""
        width="512"
        height="512"
      />
      <span>PassWisely</span>
    </a>
  );
}

function PassExamLanding({
  locale, basePath, signedIn, onLocale, onAccount, onRegister,
}: {
  locale: Locale;
  basePath: string;
  signedIn: boolean;
  onLocale: (locale: Locale) => void;
  onAccount: () => void;
  onRegister: () => void;
}) {
  const zh = locale === "zh";
  return <main className="pw-landing px-landing">
    <header className="px-header">
      <Logo product="passexam" />
      <div className="px-locale" aria-label={zh ? "语言" : "Language"}>
        <button type="button" aria-pressed={zh} onClick={() => onLocale("zh")}>中</button>
        <button type="button" aria-pressed={!zh} onClick={() => onLocale("en")}>EN</button>
      </div>
    </header>
    <section className="px-hero">
      <h1>{zh ? "回顾每一道练习题" : "Review every practice question"}</h1>
      <p>{zh
        ? "用 PassExam 账号查看已授权采集的题目和参考答案。"
        : "Sign in to your PassExam account to review questions and answers from your authorized practice sessions."}</p>
      <div className="px-actions">
        {signedIn ? <button type="button" className="button button-primary" onClick={onAccount}>{zh ? "进入控制台" : "Open dashboard"}</button> : <>
          <button type="button" className="button button-primary" onClick={onAccount}>{zh ? "登录" : "Sign in"}</button>
          <button type="button" className="button button-secondary" onClick={onRegister}>{zh ? "注册 PassExam 账户" : "Create a PassExam account"}</button>
        </>}
      </div>
      <PassExamDownloads locale={locale} basePath={basePath} />
    </section>
  </main>;
}

export function PassWiselySite({
  initialDashboard = false, product = "passwisely",
  basePath = product === "passexam" ? process.env.__NEXT_ROUTER_BASEPATH ?? "" : "",
}: { initialDashboard?: boolean; product?: SiteProduct; basePath?: string } = {}) {
  const passExam = product === "passexam";
  const homePath = basePath || "/";
  const dashboardPath = `${basePath}/dashboard`;
  const localeKey = passExam ? "passexam_locale" : "pw_locale";
  const [locale, setLocale] = useState<Locale>("zh");
  const [authOpen, setAuthOpen] = useState(false);
  const [downloadSignIn, setDownloadSignIn] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [paymentPack, setPaymentPack] = useState<PackId | null>(null);
  const [wechatPayment, setWechatPayment] = useState<{
    orderId: string;
    url: string;
  } | null>(null);
  const [authMode, setAuthMode] = useState<AuthMode>("login");
  const [recoveryToken, setRecoveryToken] = useState("");
  const [user, setUser] = useState<User | null>(null);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [notice, setNotice] = useState("");
  const [pricingChanged, setPricingChanged] = useState(false);
  const accountRefreshGeneration = useRef(0);
  const sessionEnding = useRef(false);
  const [busy, setBusy] = useState(false);
  const [dashboardRefreshRevision, setDashboardRefreshRevision] = useState(0);
  const activeModal = authOpen
    ? `auth-${authMode}`
    : accountOpen
      ? "account"
      : paymentPack
        ? "payment"
        : wechatPayment
          ? "wechat"
          : "";
  const t = passExam ? { ...copy[locale], ...passExamCopy[locale] } : copy[locale];

  const refreshAccount = useCallback(async () => {
    const generation = ++accountRefreshGeneration.current;
    try {
      const response = await fetch(`${basePath}/api/account`, { credentials: "include", cache: "no-store" });
      if (generation !== accountRefreshGeneration.current || sessionEnding.current) return;
      if (response.status === 401) { setUser(null); setTransactions([]); return; }
      if (!response.ok) return;
      const payload = (await response.json()) as { user: User; transactions: Transaction[] };
      if (generation !== accountRefreshGeneration.current || sessionEnding.current) return;
      setUser(payload.user);
      setTransactions(payload.transactions);
      if (initialDashboard) setDashboardRefreshRevision(value => value + 1);
    } catch { /* A failed refresh does not replace the last server snapshot. */ }
  }, [basePath, initialDashboard]);

  useEffect(() => {
    if (!activeModal) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const dialog = document.querySelector<HTMLElement>(
      ".passwisely-site [role=dialog]",
    );
    const landing = document.querySelector<HTMLElement>(".pw-landing, .pd-app");
    const previousOverflow = document.body.style.overflow;
    if (landing) landing.inert = true;
    document.body.style.overflow = "hidden";
    (
      dialog?.querySelector<HTMLElement>("input") ??
      dialog?.querySelector<HTMLElement>("button")
    )?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAuthOpen(false);
        setAccountOpen(false);
        setPaymentPack(null);
        setWechatPayment(null);
      }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          "button:not([disabled]), a[href], input:not([disabled])",
        ),
      );
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("keydown", handleKey);
      document.body.style.overflow = previousOverflow;
      if (landing) landing.inert = false;
      previousFocus?.focus();
    };
  }, [activeModal]);
  const authTitle =
    authMode === "login"
      ? t.authLogin
      : authMode === "register"
        ? t.authRegister
        : authMode === "forgot"
          ? t.forgotTitle
          : authMode === "change"
            ? t.changePassword
            : t.resetTitle;

  useEffect(() => {
    const preferred = localStorage.getItem(localeKey);
    const nextLocale =
      preferred === "en" || preferred === "zh"
        ? preferred
        : navigator.language.toLowerCase().startsWith("zh")
          ? "zh"
          : "en";
    queueMicrotask(() => setLocale(nextLocale));
    document.documentElement.lang = nextLocale === "zh" ? "zh-CN" : "en";
    if (!initialDashboard) queueMicrotask(() => void refreshAccount());
    const params = new URLSearchParams(window.location.search);
    const fragment = new URLSearchParams(
      window.location.hash.replace(/^#/, ""),
    );
    const resetToken = fragment.get("access_token") || "";
    if (fragment.get("type") === "recovery" && resetToken) {
      queueMicrotask(() => {
        setRecoveryToken(resetToken);
        setAuthMode("reset");
        setAuthOpen(true);
      });
    } else if (params.get("reset") === "password") {
      queueMicrotask(() =>
        setNotice(
          nextLocale === "zh"
            ? "重置链接无效或已过期，请重新申请。"
            : "The reset link is invalid or expired. Request a new one.",
        ),
      );
    } else if (["return", "success"].includes(params.get("payment") || "")) {
      // A provider return is navigation, never proof that an order was paid.
      if (!initialDashboard) window.location.replace(`${dashboardPath}?payment=return`);
      else queueMicrotask(() => setNotice(nextLocale === "zh"
        ? "已返回账户，请以最新积分和订单状态为准。"
        : "Back to your account. Check your refreshed balance and order status."));
    } else if (!passExam && !initialDashboard && params.get("download") === "1") {
      queueMicrotask(() => {
        setDownloadSignIn(true);
        setAuthMode("register");
        setAuthOpen(true);
      });
    } else if (params.get("login") === "1") {
      queueMicrotask(() => { setAuthMode("login"); setAuthOpen(true); });
    }
  }, [dashboardPath, initialDashboard, localeKey, passExam, refreshAccount]);

  useEffect(() => {
    if (!wechatPayment) return;
    const poll = window.setInterval(async () => {
      const response = await fetch(
        `${basePath}/api/payments/status/${encodeURIComponent(wechatPayment.orderId)}`,
        { credentials: "include" },
      );
      if (!response.ok) return;
      const payload = (await response.json()) as {
        order?: { status?: string };
      };
      if (payload.order?.status === "completed") {
        window.clearInterval(poll);
        setWechatPayment(null);
        setNotice(copy[locale].paymentSuccess);
        await refreshAccount();
      }
    }, 2000);
    return () => window.clearInterval(poll);
  }, [basePath, wechatPayment, locale, refreshAccount]);

  useEffect(() => {
    if (accountOpen) queueMicrotask(() => void refreshAccount());
  }, [accountOpen, refreshAccount]);

  useEffect(() => {
    // Dashboard owns its single authenticated usage request and refresh cycle.
    if (initialDashboard) return;
    const refresh = () => { if (!sessionEnding.current) void refreshAccount(); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [initialDashboard, refreshAccount]);

  const receiveDashboardUser = useCallback((snapshot: User) => {
    if (!sessionEnding.current) setUser(snapshot);
  }, []);
  const dashboardUnauthorized = useCallback(() => {
    if (sessionEnding.current) return;
    accountRefreshGeneration.current++;
    setUser(null);
    setTransactions([]);
    window.location.replace(`${homePath}?login=1`);
  }, [homePath]);

  function chooseLocale(next: Locale) {
    setLocale(next);
    localStorage.setItem(localeKey, next);
    document.documentElement.lang = next === "zh" ? "zh-CN" : "en";
  }

  async function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setNotice("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch(`${basePath}/api/auth/${authMode}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email: form.get("email"), password: form.get("password"), locale }),
      });
      const payload = (await response.json()) as { user?: User; error?: string };
      if (!response.ok || !payload.user) {
        setNotice(payload.error || (locale === "zh" ? "登录暂时不可用，请重试。" : "Sign-in is unavailable. Please try again."));
        return;
      }
      accountRefreshGeneration.current++;
      setUser(payload.user);
      setAuthOpen(false);
      window.location.assign(downloadSignIn ? `${dashboardPath}#downloads` : dashboardPath);
    } catch {
      setNotice(locale === "zh" ? "连接失败，请重试。" : "Could not connect. Please try again.");
    } finally { setBusy(false); }
  }

  async function requestPasswordReset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setNotice("");
    const form = new FormData(event.currentTarget);
    const response = await fetch(`${basePath}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: form.get("email") }),
    });
    const payload = (await response.json()) as { error?: string };
    setBusy(false);
    if (!response.ok) {
      setNotice(payload.error || "Something went wrong.");
      return;
    }
    setNotice(t.resetSent);
    setAuthMode("login");
  }

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setNotice("");
    const form = new FormData(event.currentTarget);
    const newPassword = String(form.get("newPassword") || "");
    if (newPassword !== String(form.get("confirmPassword") || "")) {
      setBusy(false);
      setNotice(t.passwordMismatch);
      return;
    }
    const isRecovery = authMode === "reset";
    const response = await fetch(
      `${basePath}/api/auth/${isRecovery ? "reset-password" : "change-password"}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(isRecovery && recoveryToken
            ? { authorization: `Bearer ${recoveryToken}` }
            : {}),
        },
        credentials: "include",
        body: JSON.stringify({
          currentPassword: form.get("currentPassword"),
          password: newPassword,
          newPassword,
        }),
      },
    );
    const payload = (await response.json()) as { error?: string };
    setBusy(false);
    if (!response.ok) {
      setNotice(payload.error || "Something went wrong.");
      return;
    }
    setRecoveryToken("");
    window.history.replaceState({}, "", window.location.pathname);
    setAuthOpen(false);
    setNotice(t.passwordChanged);
  }

  async function logout() {
    if (sessionEnding.current) return;
    sessionEnding.current = true;
    accountRefreshGeneration.current++;
    try {
      const response = await fetch(`${basePath}/api/auth/logout`, { method: "POST", credentials: "include", cache: "no-store" });
      if (!response.ok) throw new Error("Sign-out unavailable");
      accountRefreshGeneration.current++;
      setUser(null);
      setTransactions([]);
      setAccountOpen(false);
      if (initialDashboard) window.location.replace(homePath);
    } catch {
      sessionEnding.current = false;
      setNotice(locale === "zh" ? "退出失败，请重试。" : "Could not sign out. Please try again.");
      throw new Error("Could not sign out.");
    }
  }

  async function buy(packId: PackId) {
    if (!user) {
      setAuthMode("register");
      setAuthOpen(true);
      return;
    }
    setPaymentPack(packId);
  }

  function openAccount(mode: "login" | "register") {
    setDownloadSignIn(false);
    if (user) window.location.assign(dashboardPath);
    else {
      setAuthMode(mode);
      setAuthOpen(true);
    }
  }

  async function pay(provider: PaymentProvider) {
    if (!paymentPack || busy) return;
    setBusy(true);
    setNotice("");
    setPricingChanged(false);
    const unconfirmedNotice = locale === "zh"
      ? "暂未确认支付发起结果。若已付款，请先查看账户积分或联系支持，避免重复付款。"
      : "Payment initiation could not be confirmed. If you paid, check your credits or contact support before paying again.";
    try {
      const response = await fetch(`${basePath}/api/checkout`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ packId: paymentPack, provider }),
        cache: "no-store",
      });
      const payload = (await response.json()) as { url?: string; orderId?: string; error?: string; code?: string };
      if (payload.code === "PRICING_CHANGED") {
        setPaymentPack(null);
        setPricingChanged(true);
        setNotice(locale === "zh" ? "套餐已更新，请刷新页面确认新价格后再购买。" : "Plans have changed. Refresh to review current prices before purchasing.");
      } else if (payload.code === "PAYMENT_UNAVAILABLE" || payload.code === "PAYMENT_METHOD_UNAVAILABLE") {
        setPaymentPack(null);
        const providerName = provider === "wechat" ? (locale === "zh" ? "微信支付" : "WeChat Pay") : (locale === "zh" ? "支付宝" : "Alipay");
        setNotice(payload.code === "PAYMENT_METHOD_UNAVAILABLE"
          ? (locale === "zh" ? "该支付方式暂未开放，请选择其他支付方式。" : "This payment method is not available. Choose another payment method.")
          : (locale === "zh" ? `${providerName}暂时不可用，请稍后重试或联系支持。` : `${providerName} is temporarily unavailable. Please try again later or contact support.`));
      } else if (payload.code === "CHECKOUT_UNCONFIRMED") {
        setPaymentPack(null);
        setNotice(unconfirmedNotice + (payload.orderId ? (locale === "zh" ? ` 订单编号：${payload.orderId}` : ` Order: ${payload.orderId}`) : ""));
      } else if (response.ok && payload.url) {
        setPaymentPack(null);
        if (provider === "wechat" && payload.orderId) setWechatPayment({ orderId: payload.orderId, url: payload.url });
        else window.location.assign(payload.url);
      } else setNotice(payload.error || (locale === "zh" ? "暂时无法发起支付，请稍后重试。" : "Checkout is unavailable. Please try again."));
    } catch {
      setPaymentPack(null);
      setNotice(unconfirmedNotice);
    } finally { setBusy(false); }
  }

  const displayTransactions = useMemo(
    () =>
      transactions.map((transaction) => ({
        ...transaction,
        date: new Date(transaction.createdAt * 1000).toLocaleDateString(
          locale === "zh" ? "zh-CN" : "en-US",
        ),
      })),
    [transactions, locale],
  );

  return (
    <div id="top" className="passwisely-site">
      {initialDashboard ? <DeferredViewBoundary kind="dashboard" locale={locale} basePath={basePath}><Suspense fallback={<main className="pw-container" aria-busy="true"><p role="status">{locale === "zh" ? "正在加载控制台…" : "Loading dashboard…"}</p></main>}><Dashboard
        product={product}
        basePath={basePath}
        locale={locale}
        onLocale={chooseLocale}
        onAccount={() => setAccountOpen(true)}
        onBuy={(id) => void buy(id)}
        onLogout={logout}
        onUser={receiveDashboardUser}
        onUnauthorized={dashboardUnauthorized}
        refreshRevision={dashboardRefreshRevision}
      /></Suspense></DeferredViewBoundary> : passExam ? <PassExamLanding
        basePath={basePath}
        locale={locale}
        signedIn={Boolean(user)}
        onLocale={chooseLocale}
        onAccount={() => openAccount("login")}
        onRegister={() => openAccount("register")}
      /> : <LandingPage
        locale={locale}
        onLocale={chooseLocale}
        accountLabel={user ? `${user.credits} · Dashboard` : t.signIn}
        onAccount={() => openAccount("login")}
        onRegisterTrial={() => openAccount("register")}
        onBuy={(id) => void buy(id)}
        busy={busy}
      />}

      {notice && (
        <div className="notice" role="status" onClick={() => setNotice("")}>
          {notice}
          {pricingChanged && <button type="button" onClick={event => { event.stopPropagation(); window.location.reload(); }}>{locale === "zh" ? "刷新套餐" : "Refresh plans"}</button>}
        </div>
      )}

      {authOpen && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={() => setAuthOpen(false)}
        >
          <section
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={authTitle}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              className="modal-close"
              aria-label={t.close}
              onClick={() => setAuthOpen(false)}
            >
              ×
            </button>
            <Logo product={product} />
            <h2>{authTitle}</h2>
            {downloadSignIn && (authMode === "login" || authMode === "register") && (
              <p>{locale === "zh" ? "登录后即可在控制台免费下载安装包。" : "Sign in to download the installer for free from your dashboard."}</p>
            )}
            {(authMode === "login" || authMode === "register") && (
              <>
                <form onSubmit={authenticate}>
                  <label>
                    {t.email}
                    <input
                      name="email"
                      type="email"
                      autoComplete="email"
                      required
                    />
                  </label>
                  <label>
                    {t.password}
                    <input
                      name="password"
                      type="password"
                      autoComplete={
                        authMode === "login"
                          ? "current-password"
                          : "new-password"
                      }
                      minLength={8} maxLength={32}
                      required
                    />
                    <small>{t.passwordHint}</small>
                  </label>
                  <button
                    className="button button-primary"
                    disabled={busy}
                    type="submit"
                  >
                    {authMode === "login" ? t.submitLogin : t.submitRegister}
                  </button>
                </form>
                {authMode === "login" && (
                  <button
                    className="switch-auth"
                    onClick={() => setAuthMode("forgot")}
                  >
                    {t.forgotPassword}
                  </button>
                )}
                <button
                  className="switch-auth"
                  onClick={() =>
                    setAuthMode(authMode === "login" ? "register" : "login")
                  }
                >
                  {authMode === "login" ? t.switchRegister : t.switchLogin}
                </button>
              </>
            )}
            {authMode === "forgot" && (
              <>
                <p>{t.forgotLead}</p>
                <form onSubmit={requestPasswordReset}>
                  <label>
                    {t.email}
                    <input
                      name="email"
                      type="email"
                      autoComplete="email"
                      required
                    />
                  </label>
                  <button
                    className="button button-primary"
                    disabled={busy}
                    type="submit"
                  >
                    {t.sendReset}
                  </button>
                </form>
                <button
                  className="switch-auth"
                  onClick={() => setAuthMode("login")}
                >
                  {t.switchLogin}
                </button>
              </>
            )}
            {(authMode === "reset" || authMode === "change") && (
              <form onSubmit={submitPassword}>
                {authMode === "change" && (
                  <label>
                    {t.currentPassword}
                    <input
                      name="currentPassword"
                      type="password"
                      autoComplete="current-password"
                      required
                    />
                  </label>
                )}
                <label>
                  {t.newPassword}
                  <input
                    name="newPassword"
                    type="password"
                    autoComplete="new-password"
                    minLength={8} maxLength={32}
                    required
                  />
                  <small>{t.passwordHint}</small>
                </label>
                <label>
                  {t.confirmPassword}
                  <input
                    name="confirmPassword"
                    type="password"
                    autoComplete="new-password"
                    minLength={8} maxLength={32}
                    required
                  />
                </label>
                <button
                  className="button button-primary"
                  disabled={busy}
                  type="submit"
                >
                  {authMode === "change" ? t.changePassword : t.resetTitle}
                </button>
              </form>
            )}
          </section>
        </div>
      )}

      {paymentPack && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={() => setPaymentPack(null)}
        >
          <section
            className="modal payment-modal"
            role="dialog"
            aria-modal="true"
            aria-label={
              locale === "zh" ? "选择支付方式" : "Choose payment method"
            }
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              className="modal-close"
              aria-label={t.close}
              onClick={() => setPaymentPack(null)}
            >
              ×
            </button>
            <Logo product={product} />
            <h2>
              {locale === "zh" ? "选择支付方式" : "Choose payment method"}
            </h2>
            <p>{t.paymentLead}</p>
            <div className="payment-plan-summary">
              <strong>{locale === "zh" ? CREDIT_PACKS[paymentPack].name : CREDIT_PACKS[paymentPack].nameEn} · ¥{CREDIT_PACKS[paymentPack].amountFen / 100}{locale === "zh" ? "/月" : "/month"}</strong>
              <p>{locale === "zh"
                ? `每包 ${CREDIT_PACKS[paymentPack].credits.toLocaleString("en-US")} 积分，成功到账后 ${CREDIT_PACKS[paymentPack].validityDays} 天到期。手动续购，无自动续费；每次购买独立计时，不延长旧包。`
                : `${CREDIT_PACKS[paymentPack].credits.toLocaleString("en-US")} credits per pack, valid for ${CREDIT_PACKS[paymentPack].validityDays} days after credits arrive. Manual renewal, no automatic charges; each purchase expires independently.`}</p>
              {paymentPack === "unlimited_monthly_v2" && <p>{locale === "zh" ? "“无限制包”为套餐名称，并非无限积分。" : "Unlimited is the plan name, not unlimited credits."}</p>}
            </div>
            <div className="payment-options">
              {isCheckoutProvider("alipay") && <button
                className="payment-option alipay"
                disabled={busy}
                onClick={() => void pay("alipay")}
              >
                <b>支</b>
                <span>
                  <strong>支付宝</strong>
                  <small>Alipay</small>
                </span>
                <i>→</i>
              </button>}
              {isCheckoutProvider("wechat") && <button
                className="payment-option wechat"
                disabled={busy}
                onClick={() => void pay("wechat")}
              >
                <b>微</b>
                <span>
                  <strong>微信支付</strong>
                  <small>WeChat Pay</small>
                </span>
                <i>→</i>
              </button>}
            </div>
            <small className="payment-note">
              {locale === "zh"
                ? "支付成功后由官方异步通知自动入账，请勿重复支付。"
                : "Credits are added after the signed provider callback is verified."}
            </small>
          </section>
        </div>
      )}

      {wechatPayment && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={() => setWechatPayment(null)}
        >
          <section
            className="modal wechat-qr-modal"
            role="dialog"
            aria-modal="true"
            aria-label={locale === "zh" ? "微信支付" : "WeChat Pay"}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              className="modal-close"
              aria-label={t.close}
              onClick={() => setWechatPayment(null)}
            >
              ×
            </button>
            <h2>{locale === "zh" ? "微信扫码支付" : "Scan with WeChat"}</h2>
            <div className="wechat-qr">
              <DeferredViewBoundary kind="qr" locale={locale} basePath={basePath}>
              <Suspense fallback={<p role="status" style={{ width: 224, minHeight: 224 }}>{locale === "zh" ? "正在生成二维码…" : "Preparing QR code…"}</p>}>
                <QRCodeSVG value={wechatPayment.url} size={224} level="M" />
              </Suspense>
              </DeferredViewBoundary>
            </div>
            <p>
              {locale === "zh"
                ? "请使用微信扫一扫完成支付，本页面会自动确认到账。"
                : "Use WeChat to scan. This page will confirm the payment automatically."}
            </p>
            <div className="payment-waiting">
              <i />
              {locale === "zh" ? "等待支付结果" : "Waiting for payment"}
            </div>
          </section>
        </div>
      )}

      {accountOpen && user && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={() => setAccountOpen(false)}
        >
          <section
            className="modal account-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t.account}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              className="modal-close"
              aria-label={t.close}
              onClick={() => setAccountOpen(false)}
            >
              ×
            </button>
            <p className="account-email">{user.email}</p>
            <div className="balance-card">
              <span>{t.balance}</span>
              <strong>{user.credits}</strong>
              <small>credits</small>
            </div>
            {user.creditBalance && <div className="credit-validity">
              <p>{locale === "zh" ? "长期有效积分" : "Permanent credits"}: {user.creditBalance.permanentBalance}</p>
              <p>{locale === "zh" ? "月包有效积分" : "Active monthly-pack credits"}: {user.creditBalance.expiringBalance}</p>
              {user.creditBalance.nextExpiry && <p>{locale === "zh" ? "最近一批到期" : "Next pack expiry"}: {new Date(user.creditBalance.nextExpiry).toLocaleString(locale === "zh" ? "zh-CN" : "en-US")}</p>}
              <small>{locale === "zh" ? "每次新购月包独立有效 30 天；旧余额与体验积分长期有效。" : "Each paid pack has its own 30-day validity. Existing permanent and trial credits do not expire."}</small>
            </div>}
            <h3>{t.history}</h3>
            <div className="history-list">
              {displayTransactions.length === 0 ? (
                <p>{t.emptyHistory}</p>
              ) : (
                displayTransactions.map((item) => (
                  <div key={item.id}>
                    <span>
                      <b>{item.type.replaceAll("_", " ")}</b>
                      <small>{item.date}</small>
                    </span>
                    <strong className={item.amount > 0 ? "positive" : ""}>
                      {item.amount > 0 ? "+" : ""}
                      {item.amount}
                    </strong>
                  </div>
                ))
              )}
            </div>
            <button
              className="button button-secondary"
              onClick={() => {
                setAccountOpen(false);
                setAuthMode("change");
                setAuthOpen(true);
              }}
            >
              {t.changePassword}
            </button>
            <button
              className="button button-secondary logout"
              onClick={() => { void logout().catch(() => undefined); }}
            >
              {t.logout}
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
