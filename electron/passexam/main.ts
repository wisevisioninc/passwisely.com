import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, powerMonitor, screen, shell, systemPreferences, Tray } from "electron";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { AccountService } from "../account";
import { captureDisplayThumbnail, physicalDisplaySize } from "../DisplayCapture";
import { getServiceEndpoints } from "../serviceEndpoints";
import { PassExamCaptureSession, type PassExamImage } from "./captureSession";
import { WindowVisibilityController } from "../WindowVisibility";

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const SCREEN_SETTINGS = "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";

app.setName("PassExam");
const userData = path.join(app.getPath("appData"), "PassExam");
mkdirSync(userData, { recursive: true });
app.setPath("userData", userData);

function secureDestination(): URL {
  const endpoint = new URL(getServiceEndpoints().apiBase);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
    (endpoint.protocol !== "https:" && !(endpoint.protocol === "http:" && local))) {
    throw new Error("PassExam requires an HTTPS PassWisely endpoint.");
  }
  return endpoint;
}

function trayIcon(active: boolean): Electron.NativeImage {
  const letters = ["11100", "10010", "10010", "11100", "10000", "10000", "10000"];
  const size = 20;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const letter = letters[y - 5]?.[x - 5] === "1";
      const statusDot = (x - 13) ** 2 + (y - 13) ** 2 <= 9;
      const color = statusDot && active ? [111, 244, 96] : letter || statusDot ? [245, 245, 245] : [83, 58, 42];
      pixels.set([...color, 255], (y * size + x) * 4);
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}

function captureFailure(_stage: string, cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause));
}

async function captureSelectedDisplay(displayId: number, signal: AbortSignal): Promise<PassExamImage> {
  signal.throwIfAborted();
  if (process.platform === "darwin" && systemPreferences.getMediaAccessStatus("screen") !== "granted") {
    throw new Error("Screen recording permission is required.");
  }
  const display = screen.getAllDisplays().find(candidate => candidate.id === displayId);
  if (!display) throw new Error("The selected display was disconnected.");
  const nativeSize = physicalDisplaySize(display);
  const ratio = Math.min(1, 4096 / Math.max(nativeSize.width, nativeSize.height));
  let image = await captureDisplayThumbnail(display, {
    width: Math.max(1, Math.round(nativeSize.width * ratio)),
    height: Math.max(1, Math.round(nativeSize.height * ratio)),
  }, captureFailure);
  signal.throwIfAborted();
  const png = image.toPNG();
  if (png.length && png.length <= MAX_IMAGE_BYTES) return { bytes: png, mediaType: "image/png" };

  for (let attempt = 0; attempt < 4; attempt++) {
    const jpeg = image.toJPEG(95);
    if (jpeg.length && jpeg.length <= MAX_IMAGE_BYTES) return { bytes: jpeg, mediaType: "image/jpeg" };
    const { width, height } = image.getSize();
    image = image.resize({ width: Math.max(1, Math.round(width * 0.8)), height: Math.max(1, Math.round(height * 0.8)), quality: "best" });
  }
  throw new Error("Screenshot could not be encoded within the upload limit.");
}

function initialize(): void {
  const destination = secureDestination();
  const idleIcon = trayIcon(false);
  const tray = new Tray(idleIcon);
  const activeIcon = trayIcon(true);
  const account = new AccountService(() => stop("登录已失效，已停止"));
  const capture = new PassExamCaptureSession({
    capture: captureSelectedDisplay,
    upload: async (image, signal) => {
      if (powerMonitor.getSystemIdleState(1) === "locked") {
        stop("屏幕已锁定，已停止");
        return "accepted";
      }
      return account.uploadPassExamScreenshot(image, signal);
    },
    onStatus: message => { status = message; refreshTray(); },
  });
  let status = "已停止";
  let consentOpen = false;
  let consentVersion = 0;
  let locked = false;
  let sleeping = false;
  let quitting = false;
  let panel: BrowserWindow | undefined;
  let panelLifetime: AbortController | undefined;
  let panelVisibility: WindowVisibilityController | undefined;
  let signingIn = false;
  const supported = process.platform === "darwin" || process.platform === "win32";

  function stop(message = "已停止"): void {
    consentVersion++;
    capture.stop(message);
  }

  function canStart(): boolean {
    return supported && !locked && !sleeping && !quitting && !consentOpen && capture.displayId === undefined &&
      powerMonitor.getSystemIdleState(1) !== "locked" && Boolean(account.getToken());
  }

  function refreshTray(): void {
    if (tray.isDestroyed()) return;
    const active = capture.displayId !== undefined;
    tray.setImage(active ? activeIcon : idleIcon);
    tray.setToolTip(`PassExam · ${status}`);
    if (process.platform === "darwin") tray.setTitle(active ? "PassExam · 采集中" : "PassExam");
    const signedIn = Boolean(account.getToken());
    const displays = screen.getAllDisplays().map((display, index) => {
      const { width, height } = physicalDisplaySize(display);
      return {
        label: `${display.label || `显示器 ${index + 1}`}（${width} × ${height}）`,
        click: () => { void confirmStart(display.id, display.label || `显示器 ${index + 1}`); },
      };
    });
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: `PassExam · ${status}`, enabled: false },
      { type: "separator" },
      { label: signedIn ? "查看结果…" : "登录或注册…", click: openPanel },
      { label: "开始采集", submenu: displays, enabled: canStart() && displays.length > 0 },
      { label: "结束本次采集", click: () => stop("本次采集已结束"), enabled: active || consentOpen },
      { label: "屏幕录制权限…", click: () => { void managePermissions(); }, visible: process.platform === "darwin" },
      { label: "退出登录", click: signOut, enabled: signedIn },
      { type: "separator" },
      { label: "退出 PassExam", click: () => app.quit() },
    ]));
  }

  async function managePermissions(): Promise<void> {
    try {
      const access = systemPreferences.getMediaAccessStatus("screen");
      if (access === "not-determined") {
        try { await captureDisplayThumbnail(screen.getPrimaryDisplay(), { width: 1, height: 1 }, captureFailure); } catch { /* The OS permission prompt may reject the probe. */ }
      }
      await shell.openExternal(SCREEN_SETTINGS);
    } catch {
      dialog.showErrorBox("PassExam", "请在系统设置的隐私与安全性中检查屏幕录制权限。");
    }
  }

  function startAutomaticCapture(): void {
    if (!canStart()) return;
    if (process.platform === "darwin" && systemPreferences.getMediaAccessStatus("screen") !== "granted") {
      stop("需要屏幕录制权限，自动采集未启动");
      return;
    }
    const primary = screen.getPrimaryDisplay();
    if (!screen.getAllDisplays().some(display => display.id === primary.id)) {
      stop("未找到主显示器，自动采集未启动");
      return;
    }
    if (!capture.start(primary.id)) stop("上次采集仍在停止，请稍后重试");
  }

  async function confirmStart(displayId: number, displayName: string): Promise<void> {
    if (!canStart()) return;
    consentOpen = true;
    const version = consentVersion;
    refreshTray();
    try {
      if (process.platform === "darwin" && systemPreferences.getMediaAccessStatus("screen") !== "granted") {
        await dialog.showMessageBox({ type: "info", title: "PassExam", message: "请先允许 PassExam 录制屏幕。", detail: "可从菜单栏的 PassExam → 屏幕录制权限打开系统设置。授权后请重新打开 PassExam。" });
        return;
      }
      const { response } = await dialog.showMessageBox({
        type: "warning",
        title: "PassExam",
        message: `开始采集「${displayName}」？`,
        detail: `请仅采集你有权使用的练习材料。PassExam 最多每分钟截取一张该显示器的完整画面，上传至 ${destination.href}，由服务端调用大模型提取题目和生成答案。题目与答案保存在你的账号下。练习结束后，请在 PassExam 菜单中选择「结束本次采集」。`,
        buttons: ["取消", "同意并开始"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      consentOpen = false;
      if (response === 1 && version === consentVersion && canStart() && screen.getAllDisplays().some(display => display.id === displayId)) {
        if (!capture.start(displayId)) stop("上次采集仍在停止，请稍后重试");
      }
    } catch {
      stop("无法启动采集");
    } finally {
      consentOpen = false;
      refreshTray();
    }
  }

  function closePanel(): void {
    panelLifetime?.abort();
    panel?.close();
  }

  function hidePanel(): void {
    if (!panel || panel.isDestroyed()) return;
    panelVisibility?.setRequestedVisible(false);
  }

  function signOut(): void {
    stop();
    closePanel();
    try { account.clear(); }
    catch { status = "无法移除保存的登录"; }
    refreshTray();
  }

  function openPanel(): void {
    if (quitting || locked || sleeping || powerMonitor.getSystemIdleState(1) === "locked") return;
    if (panel) {
      if (!panelLifetime?.signal.aborted) {
        panelVisibility?.setRequestedVisible(true);
        panel.focus();
        if (account.getToken()) panel.webContents.send("passexam:show-results");
      }
      return;
    }
    const window = new BrowserWindow({
      title: "PassExam",
      width: 680,
      height: 580,
      minWidth: 360,
      minHeight: 380,
      show: false,
      webPreferences: { preload: path.join(__dirname, "preload.js"), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const lifetime = new AbortController();
    const visibility = new WindowVisibilityController(window, {
      show: () => window.show(),
      hide: () => window.hide(),
      changed: () => {},
    });
    panel = window;
    panelLifetime = lifetime;
    panelVisibility = visibility;
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", event => event.preventDefault());
    window.once("ready-to-show", () => { if (!lifetime.signal.aborted) visibility.setRequestedVisible(true); });
    window.once("closed", () => {
      lifetime.abort();
      visibility.dispose();
      panel = undefined;
      panelLifetime = undefined;
      panelVisibility = undefined;
    });
    void window.loadFile(path.join(__dirname, "window.html")).catch(() => {
      if (!window.isDestroyed()) window.close();
      dialog.showErrorBox("PassExam", "无法打开登录与结果窗口。");
    });
  }

  function senderSignal(event: Electron.IpcMainInvokeEvent): AbortSignal {
    if (!panel || !panelLifetime || panel.webContents !== event.sender || event.sender.mainFrame !== event.senderFrame) {
      throw new Error("Unrecognized PassExam window.");
    }
    return panelLifetime.signal;
  }

  ipcMain.handle("passexam:is-signed-in", event => {
    senderSignal(event).throwIfAborted();
    return Boolean(account.getToken());
  });
  ipcMain.handle("passexam:authenticate", async (event, mode: unknown, email: unknown, password: unknown) => {
    const signal = senderSignal(event);
    signal.throwIfAborted();
    if (signingIn || account.getToken()) return { success: false, message: "登录状态已变化，请重新打开窗口。" };
    if ((mode !== "login" && mode !== "register") ||
        typeof email !== "string" || !email.trim() || email.length > 254 ||
        typeof password !== "string" || !password || password.length > 1024) {
      return { success: false, message: "请输入有效的邮箱和密码。" };
    }
    const registering = mode === "register";
    if (!registering && (password.length < 8 || password.length > 32)) {
      return { success: false, message: "登录密码须为 8 至 32 个字符。" };
    }
    if (registering && (password.length < 8 || password.length > 32 || !/[A-Za-z]/.test(password) || !/\d/.test(password))) {
      return { success: false, message: "注册密码须为 8 至 32 个字符，且包含字母和数字。" };
    }
    signingIn = true;
    try {
      const result = registering
        ? await account.register(email.trim(), password, "zh", signal)
        : await account.login(email.trim(), password, signal);
      if (result.success) {
        status = "已登录，正在启动自动采集";
        setImmediate(() => {
          if (panelLifetime?.signal === signal && !signal.aborted) hidePanel();
          startAutomaticCapture();
        });
        return { success: true };
      }
      if (result.errorCode === "registration_closed") return { success: false, message: "注册暂时关闭，请稍后再试。" };
      if (registering && result.errorStatus === 409) return { success: false, message: "该邮箱已注册，请登录。" };
      if (result.errorCode === "invalid_password") return { success: false, message: "密码不正确。" };
      if (result.errorCode === "email_not_found") return { success: false, message: "该邮箱尚未注册。" };
      if (registering && result.errorStatus === 400) return { success: false, message: "请检查邮箱格式和密码要求。" };
      return { success: false, message: registering ? "暂时无法注册，请检查网络后重试。" : "暂时无法登录，请检查账号和网络后重试。" };
    } finally {
      signingIn = false;
      refreshTray();
    }
  });
  ipcMain.handle("passexam:results", async event => account.getPassExamResults(senderSignal(event)));

  powerMonitor.on("lock-screen", () => { locked = true; stop("屏幕已锁定，已停止"); closePanel(); });
  powerMonitor.on("unlock-screen", () => { locked = false; refreshTray(); });
  powerMonitor.on("suspend", () => { sleeping = true; stop("系统休眠，已停止"); closePanel(); });
  powerMonitor.on("resume", () => { sleeping = false; refreshTray(); });
  screen.on("display-added", refreshTray);
  screen.on("display-metrics-changed", refreshTray);
  screen.on("display-removed", (_event, removed) => {
    if (capture.displayId === removed.id || consentOpen) stop("显示器已断开，已停止");
    else refreshTray();
  });
  app.on("before-quit", () => { quitting = true; stop(); closePanel(); });
  const showApplication = () => {
    if (account.getToken()) tray.popUpContextMenu();
    else openPanel();
  };
  app.on("second-instance", showApplication);
  app.on("activate", showApplication);
  if (process.platform === "win32") tray.on("click", () => tray.popUpContextMenu());
  if (!supported) status = "此平台不支持采集";
  refreshTray();
  if (!account.getToken()) openPanel();
  else startAutomaticCapture();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("window-all-closed", () => {});
  void app.whenReady().then(initialize).catch(() => {
    dialog.showErrorBox("PassExam", "无法启动 PassExam。请检查服务器地址和系统托盘设置。");
    app.quit();
  });
}
