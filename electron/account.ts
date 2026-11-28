import type { NativeCaptureSession } from "../shared/captureSession";
import { getServiceEndpoints } from "./serviceEndpoints";
import type { CreditBalanceDetails } from "../shared/billing";
import { app, safeStorage } from "electron";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_TRANSCRIPTION_PROFILE, getTranscriptionProfile, getDeepgramTranscriptionProfile } from "./live/transcription";
import type { TranscriptionProfileId } from "./live/transcription";
import type {
  ResumeProcessResponse,
  ResumeRequest,
  ResumeResult,
} from "./resumeTypes";
import type { PassExamImage, PassExamResult, PassExamUploadOutcome } from "./passexam/captureSession";

export interface AccountUser {
  id: string;
  email: string;
  locale: "zh" | "en";
  credits: number;
  creditBalance?: CreditBalanceDetails;
}

export interface AccountResult {
  success: boolean;
  user?: AccountUser;
  token?: string;
  error?: string;
  errorCode?: string;
  errorStatus?: number;
}

class AccountRequestError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
    public readonly status?: number,
  ) {
    super(message);
  }
}

interface StoredAccount {
  encryptedToken?: string;
  plainToken?: string;
}

function isPassExamResult(value: unknown): value is PassExamResult {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<PassExamResult>;
  return typeof result.id === "string" && typeof result.questionMarkdown === "string" &&
    typeof result.answerMarkdown === "string" && typeof result.createdAt === "string";
}

export class AccountService {
  private invalidated = false;
  private readonly endpoints: { apiBase: string; accountUrl: string };
  private readonly filePath: string;
  private readonly resumeHistoryPath = path.join(
    app.getPath("userData"),
    "resume-agent-history.json",
  );

  constructor(
    private readonly authenticationLost: () => void = () => {},
    private readonly passExamApiBase?: string,
  ) {
    if (passExamApiBase) {
      this.endpoints = { apiBase: passExamApiBase, accountUrl: passExamApiBase.replace(/\/api$/, "/dashboard") };
      const endpointId = createHash("sha256").update(passExamApiBase).digest("hex");
      this.filePath = path.join(app.getPath("userData"), `account-passexam-${endpointId}.json`);
    } else {
      this.endpoints = getServiceEndpoints();
      this.filePath = path.join(app.getPath("userData"), "account.json");
    }
  }

  private read(): StoredAccount {
    try {
      return JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    } catch {
      return {};
    }
  }

  private write(value: StoredAccount): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(value), {
      encoding: "utf8",
      mode: 0o600,
    });
    fs.chmodSync(this.filePath, 0o600);
  }

  public getToken(): string {
    if (this.invalidated) return "";
    const stored = this.read();
    if (stored.encryptedToken && safeStorage.isEncryptionAvailable()) {
      try {
        return safeStorage.decryptString(
          Buffer.from(stored.encryptedToken, "base64"),
        );
      } catch {
        return "";
      }
    }
    return this.passExamApiBase ? "" : stored.plainToken || "";
  }

  private setToken(token: string): void {
    if (safeStorage.isEncryptionAvailable()) {
      this.write({
        encryptedToken: safeStorage.encryptString(token).toString("base64"),
      });
    } else if (this.passExamApiBase) {
      throw new AccountRequestError("PassExam requires encrypted session storage.", "passexam_storage_unavailable");
    } else {
      this.write({ plainToken: token });
    }
    this.invalidated = false;
  }

  private async request<T>(
    endpoint: string,
    init: RequestInit = {},
    authenticated = false,
    timeoutMs = 20_000,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    let requestToken = "";
    headers.set("accept", "application/json");
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    if (authenticated) {
      const token = this.getToken();
      if (!token) { this.authenticationLost(); throw new Error("Please sign in."); }
      requestToken = token;
      headers.set("authorization", `Bearer ${token}`);
    }
    const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    if (this.passExamApiBase) {
      const identity = await fetch(`${this.passExamApiBase}/passexam/product`, {
        headers: { accept: "application/json" },
        cache: "no-store",
        credentials: "omit",
        redirect: "error",
        signal,
      });
      if (!identity.ok || (await identity.json().catch(() => null))?.product !== "passexam") {
        throw new AccountRequestError("The server has not identified itself as PassExam.", "passexam_wrong_service", identity.status);
      }
      signal.throwIfAborted();
    }
    const response = await fetch(`${this.endpoints.apiBase}${endpoint}`, {
      ...init,
      headers,
      signal,
      ...(this.passExamApiBase ? { redirect: "error", credentials: "omit" } : {}),
    });
    const payload = (await response.json().catch(() => ({}))) as T & {
      error?: string;
      code?: string;
    };
    if (!response.ok) {
      // Only this account's authenticated rejection invalidates the session.
      // A bad login or a stale response for an earlier token must not log out
      // a newer authenticated account.
      if (authenticated && response.status === 401 && this.getToken() === requestToken) {
        try { this.clear(); } finally { this.authenticationLost(); }
      }
      throw new AccountRequestError(
        payload.error || `Account service error (${response.status}).`,
        payload.code,
        response.status,
      );
    }
    return payload;
  }

  private async authenticate(
    endpoint: "login" | "register",
    email: string,
    password: string,
    locale: "zh" | "en",
    signal?: AbortSignal,
  ): Promise<AccountResult> {
    try {
      const result = await this.request<AccountResult>(`/auth/${endpoint}`, {
        method: "POST",
        body: JSON.stringify({ email, password, locale, client: "desktop" }),
        ...(signal ? { signal, redirect: "error" } : {}),
      });
      if (!result.token || !result.user) throw new Error("Invalid account response.");
      signal?.throwIfAborted();
      this.setToken(result.token);
      return { success: true, user: result.user };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Account request failed.",
        errorCode:
          error instanceof AccountRequestError ? error.code : undefined,
        errorStatus:
          error instanceof AccountRequestError ? error.status : undefined,
      };
    }
  }

  public login(email: string, password: string, signal?: AbortSignal): Promise<AccountResult> {
    return this.authenticate("login", email, password, "en", signal);
  }

  public async uploadPassExamScreenshot(image: PassExamImage, signal: AbortSignal): Promise<PassExamUploadOutcome> {
    try {
      await this.request("/desktop/passexam", {
        method: "POST",
        body: new Uint8Array(image.bytes),
        headers: { "content-type": image.mediaType },
        signal,
        redirect: "error",
      }, true, 120_000);
      return "accepted";
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof AccountRequestError) {
        if (error.status === 409) return "accepted";
        if (error.status === 429 || (error.status ?? 0) >= 500) return "retry-next-capture";
      }
      if (error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError")) {
        return "retry-next-capture";
      }
      throw error;
    }
  }

  public async getPassExamResults(signal: AbortSignal): Promise<PassExamResult[]> {
    const response = await this.request<{ results?: unknown }>("/desktop/passexam", { signal, redirect: "error" }, true);
    if (!Array.isArray(response.results) || !response.results.every(isPassExamResult)) throw new Error("Invalid PassExam response.");
    return response.results;
  }

  public async createRecallUpload(sessionId: string, signal: AbortSignal, profileId: TranscriptionProfileId = DEFAULT_TRANSCRIPTION_PROFILE): Promise<{ uploadToken: string; uploadId: string; apiUrl: string; transcriptionProfile?: TranscriptionProfileId }> {
    if (!getTranscriptionProfile(profileId)) throw new Error("Unknown transcription profile.");
    // Older English-only token routes reject every field except sessionId.
    // Omission is the stable English default; only opt-in profiles add a field.
    const request = profileId === DEFAULT_TRANSCRIPTION_PROFILE
      ? { sessionId }
      : { sessionId, transcriptionProfile: profileId };
    const upload = await this.request<{ uploadToken?: unknown; uploadId?: unknown; apiUrl?: unknown; transcriptionProfile?: unknown }>("/desktop/recall/upload-token", {
      method: "POST", body: JSON.stringify(request), signal,
    }, true);
    if (!upload || typeof upload !== "object" || Array.isArray(upload) ||
        typeof upload.uploadToken !== "string" || !upload.uploadToken.trim() ||
        typeof upload.uploadId !== "string" || !upload.uploadId ||
        typeof upload.apiUrl !== "string" ||
        !["https://us-west-2.recall.ai", "https://us-east-1.recall.ai", "https://eu-central-1.recall.ai", "https://ap-northeast-1.recall.ai"].includes(upload.apiUrl)) {
      throw new Error("Invalid Recall upload response.");
    }
    if (upload.transcriptionProfile !== profileId &&
        !(profileId === DEFAULT_TRANSCRIPTION_PROFILE && upload.transcriptionProfile === undefined)) {
      throw new Error("转录配置与请求不一致，请检查服务器设置后重试。");
    }
    return { uploadToken: upload.uploadToken, uploadId: upload.uploadId, apiUrl: upload.apiUrl,
      ...(upload.transcriptionProfile === undefined ? {} : { transcriptionProfile: profileId }) };
  }

  public async createNativeCaptureSession(sessionId: string, signal: AbortSignal, profileId: TranscriptionProfileId): Promise<NativeCaptureSession> {
    const profile = getDeepgramTranscriptionProfile(profileId);
    if (!profile) throw new Error("Intel 原生音频请选择 Deepgram 实时转录。");
    let grant: unknown;
    try {
      grant = await this.request<unknown>("/desktop/deepgram/token", {
        method: "POST", body: JSON.stringify({ sessionId, transcriptionProfile: profile.id }), signal,
      }, true);
    } catch (error) {
      if (signal.aborted) throw new Error("音频启动已取消。");
      const messages: Record<string, string> = {
        UNAUTHORIZED: "登录已失效，请重新登录。",
        DEEPGRAM_NOT_CONFIGURED: "服务器尚未配置原生实时转录。",
        DEEPGRAM_CREDENTIALS_INVALID: "服务器的 Deepgram 转录凭据不可用，请联系管理员。",
        DEEPGRAM_SESSION_THROTTLED: "请求过于频繁，请稍后重试。",
        DEEPGRAM_SESSION_CAPACITY: "实时转录服务繁忙，请稍后重试。",
        DEEPGRAM_TIMEOUT: "实时转录服务准备超时，请重试。",
      };
      const code = error instanceof AccountRequestError ? error.code : undefined;
      throw new Error(code && Object.prototype.hasOwnProperty.call(messages, code) ? messages[code] : "原生实时转录会话准备失败，请检查网络并重试。");
    }
    if (!grant || typeof grant !== "object" || Array.isArray(grant)) throw new Error("Invalid native audio session response.");
    const value = grant as Record<string, unknown>;
    const now = Date.now();
    if (value.kind !== "native-deepgram" || value.transcriptionProfile !== profile.id ||
        value.language !== profile.language || value.model !== "nova-3" || value.wsUrl !== "wss://api.deepgram.com/v1/listen" ||
        typeof value.accessToken !== "string" || value.accessToken.length > 8192 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value.accessToken) ||
        typeof value.expiresAt !== "number" || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= now + 1000 || value.expiresAt > now + 60_000) {
      throw new Error("Invalid or expired native audio session response. Please start a new session.");
    }
    return { kind: "native-deepgram", accessToken: value.accessToken, expiresAt: value.expiresAt,
      transcriptionProfile: profile.id, language: profile.language, model: "nova-3", wsUrl: "wss://api.deepgram.com/v1/listen" };
  }

  public register(
    email: string,
    password: string,
    locale: "zh" | "en",
    signal?: AbortSignal,
  ): Promise<AccountResult> {
    return this.authenticate("register", email, password, locale, signal);
  }

  public async requestPasswordReset(email: string): Promise<AccountResult> {
    try {
      await this.request("/auth/forgot-password", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Password reset is unavailable.",
      };
    }
  }

  public async changePassword(
    currentPassword: string,
    newPassword: string,
  ): Promise<AccountResult> {
    try {
      await this.request(
        "/auth/change-password",
        {
          method: "POST",
          body: JSON.stringify({ currentPassword, newPassword }),
        },
        true,
      );
      return { success: true };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Password could not be changed.",
      };
    }
  }

  public async getAccount(): Promise<AccountResult> {
    if (!this.getToken()) { this.authenticationLost(); return { success: false }; }
    try {
      const result = await this.request<{ user: AccountUser }>(
        "/account",
        {},
        true,
      );
      return { success: true, user: result.user };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Please sign in.",
      };
    }
  }

  public async consumeCredits(
    action: string,
    requestId: string,
  ): Promise<AccountResult> {
    try {
      const result = await this.request<{ credits: number }>(
        "/credits/consume",
        {
          method: "POST",
          body: JSON.stringify({ action, requestId }),
        },
        true,
      );
      const account = await this.getAccount();
      if (account.success && account.user) {
        account.user.credits = result.credits;
      }
      return account;
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Could not use credits.",
      };
    }
  }

  private readResumeHistory(): ResumeResult[] {
    try {
      const value = JSON.parse(fs.readFileSync(this.resumeHistoryPath, "utf8"));
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  }

  private async saveResumeHistory(result: ResumeResult): Promise<void> {
    const history = [
      result,
      ...this.readResumeHistory().filter((item) => item.id !== result.id),
    ].slice(0, 100);
    await fs.promises.writeFile(
      this.resumeHistoryPath,
      JSON.stringify(history, null, 2),
      { encoding: "utf8", mode: 0o600 },
    );
  }

  public getLocalResumeHistory(): ResumeResult[] {
    return this.readResumeHistory();
  }

  public async runResumeAgent(
    input: ResumeRequest,
  ): Promise<ResumeProcessResponse> {
    const agent = {
      optimize: "resume_opt_agent",
      interview: "interview_question_agent",
      history: "history_interview_agent",
    }[input.action];
    try {
      const response = await this.request<{
        run: {
          id: string;
          version: number;
          result_content: string;
          model: string;
          credits_charged: number;
          created_at: string;
          company?: string;
          role?: string;
          sources?: Array<{ title: string; url: string }>;
        };
        credits: number;
      }>(
        "/resume/agents",
        {
          method: "POST",
          body: JSON.stringify({
            agent,
            resumeText: input.resumeText,
            jobDescription: input.jobDescription,
            company: input.company,
            role: input.role,
          }),
        },
        true,
      );
      const run = response.run;
      const result: ResumeResult = {
        action: input.action,
        content: run.result_content,
        provider: "Wise Agent",
        model: run.model,
        id: run.id,
        version: run.version,
        creditsCharged: run.credits_charged,
        createdAt: run.created_at,
        company: run.company,
        role: run.role,
        sources: run.sources || [],
        resumeText: input.resumeText,
        jobDescription: input.jobDescription,
      };
      await this.saveResumeHistory(result);
      return { success: true, data: result };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : "Agent request failed.",
      };
    }
  }

  public clear(): void {
    this.invalidated = true;
    try {
      fs.unlinkSync(this.filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  public getAccountUrl(): string {
    return this.endpoints.accountUrl;
  }
}
