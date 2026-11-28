const CAPTURE_INTERVAL_MS = 60_000;

export interface PassExamImage {
  bytes: Buffer;
  mediaType: "image/png" | "image/jpeg";
}

export type PassExamUploadOutcome = "accepted" | "retry-next-capture";

export interface PassExamResult {
  id: string;
  questionMarkdown: string;
  answerMarkdown: string;
  createdAt: string;
}

type CaptureRun = { displayId: number; abort: AbortController };

interface CaptureDependencies {
  capture: (displayId: number, signal: AbortSignal) => Promise<PassExamImage>;
  upload: (image: PassExamImage, signal: AbortSignal) => Promise<PassExamUploadOutcome>;
  onStatus: (message: string) => void;
  now?: () => number;
  schedule?: typeof setTimeout;
  cancel?: typeof clearTimeout;
}

/** Owns one explicitly started run and only one capture or upload at a time. */
export class PassExamCaptureSession {
  private run?: CaptureRun;
  private timer?: ReturnType<typeof setTimeout>;
  private inFlight = false;
  private nextCaptureAt = -Infinity;

  constructor(private readonly deps: CaptureDependencies) {}

  get displayId(): number | undefined { return this.run?.displayId; }

  start(displayId: number): boolean {
    if (this.run || this.inFlight) return false;
    this.run = { displayId, abort: new AbortController() };
    this.deps.onStatus("采集中");
    this.scheduleNext(this.run);
    return true;
  }

  stop(message = "已停止"): void {
    const run = this.run;
    this.run = undefined;
    run?.abort.abort();
    if (this.timer !== undefined) {
      (this.deps.cancel ?? clearTimeout)(this.timer);
      this.timer = undefined;
    }
    this.deps.onStatus(message);
  }

  private now(): number { return this.deps.now?.() ?? performance.now(); }

  private scheduleNext(run: CaptureRun): void {
    const delay = this.nextCaptureAt - this.now();
    if (delay <= 0) {
      void this.capture(run);
      return;
    }
    this.timer = (this.deps.schedule ?? setTimeout)(() => {
      this.timer = undefined;
      this.scheduleNext(run);
    }, Math.ceil(delay));
  }

  private async capture(run: CaptureRun): Promise<void> {
    if (this.run !== run) return;
    this.inFlight = true;
    this.nextCaptureAt = this.now() + CAPTURE_INTERVAL_MS;
    const { signal } = run.abort;
    try {
      const image = await this.deps.capture(run.displayId, signal);
      signal.throwIfAborted();
      const outcome = await this.deps.upload(image, signal);
      if (this.run === run) {
        this.deps.onStatus(outcome === "retry-next-capture" ? "本次上传失败，下次采集继续" : "采集中");
      }
    } catch {
      if (this.run === run) this.stop("采集或上传失败，已停止");
    } finally {
      this.inFlight = false;
      if (this.run === run) this.scheduleNext(run);
    }
  }
}
