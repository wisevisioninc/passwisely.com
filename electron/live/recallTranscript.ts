import { createHash } from "node:crypto";
import type { AudioSource, TranscriptSegment } from "./types";
import { transcriptTextSeparator } from "./TranscriptText";

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as ObjectValue : undefined;
const string = (value: unknown): string | undefined => typeof value === "string" && /\S/.test(value) ? value : undefined;
const digest = (value: string): string => createHash("sha256").update(value).digest("hex");
const MAX_WORDS = 1024;
const MAX_TEXT = 16_384;
const MAX_SPEAKER = 120;

function display(value: string, limit: number): string {
  if (value.length <= limit) return value;
  let end = limit - 1;
  if (value.charCodeAt(end - 1) >= 0xd800 && value.charCodeAt(end - 1) <= 0xdbff) end--;
  return `${value.slice(0, end)}…`;
}
const relativeMs = (value: unknown): number | undefined => {
  const seconds = object(value)?.relative;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
};

function sourceOf(envelope: ObjectValue, data: ObjectValue, participant: ObjectValue): AudioSource {
  const explicit = string(envelope.source) || string(data.source);
  if (explicit && explicit.length <= 64) {
    const value = explicit.toLowerCase();
    if (["microphone", "mic", "local", "input", "host"].includes(value)) return "microphone";
    if (["system", "system_audio", "system-audio", "speaker", "remote", "output", "guest"].includes(value)) return "system";
    if (value === "unknown") return "unknown";
  }
  if (participant.is_host === true) return "microphone";
  if (participant.is_host === false) return "system";
  if (participant.name === "Host") return "microphone";
  if (participant.name === "Guest") return "system";
  return "unknown";
}

type AudioInterval = { startMs: number; endMs: number };
const intervalOf = (startMs: number | undefined, endMs: number | undefined): AudioInterval | undefined =>
  Number.isFinite(startMs) && Number.isFinite(endMs) && startMs! >= 0 && endMs! >= startMs!
    ? { startMs: startMs!, endMs: endMs! } : undefined;

/** Extract only bounded display data and hashed identity before queueing SDK updates. */
export function readRecallTranscript(event: unknown, receivedAt = Date.now()) {
  const outer = object(event);
  if (outer?.event !== "transcript.data" && outer?.event !== "transcript.partial_data") return null;
  const envelope = object(outer.data);
  const data = object(envelope?.data);
  if (!envelope || !data || !Array.isArray(data.words)) return null;
  const words = data.words.slice(0, MAX_WORDS).map(object).filter((word): word is ObjectValue => Boolean(word));
  let text = "";
  let truncated = data.words.length > MAX_WORDS;
  for (const word of words) {
    if (typeof word.text !== "string" || !word.text) continue;
    text += transcriptTextSeparator(text, word.text);
    const available = Math.max(0, MAX_TEXT - text.length);
    text += word.text.slice(0, available);
    if (word.text.length > available) { truncated = true; break; }
  }
  text = text.trim();
  if (!text) return null;
  if (truncated) text = display(`${text}…`, MAX_TEXT);
  const textHash = digest(text);
  const participant = object(data.participant) || {};
  const source = sourceOf(envelope, data, participant);
  const rawSpeaker = string(participant.name);
  const speaker = rawSpeaker ? display(rawSpeaker, MAX_SPEAKER) : undefined;
  const rawParticipantId = typeof participant.id === "number" && Number.isFinite(participant.id)
    ? String(participant.id) : string(participant.id);
  const participantId = rawParticipantId && rawParticipantId.length > 200 ? `sha256:${digest(rawParticipantId)}` : rawParticipantId;
  const starts = words.map(word => relativeMs(word.start_timestamp)).filter((v): v is number => v !== undefined);
  const ends = words.map(word => relativeMs(word.end_timestamp)).filter((v): v is number => v !== undefined);
  const startMs = starts.length ? starts.reduce((a, b) => Math.min(a, b)) : undefined;
  const endMs = ends.length ? ends.reduce((a, b) => Math.max(a, b)) : undefined;
  // Use original identity hashes, never truncated display names, for grouping.
  const channel = JSON.stringify([source, rawParticipantId ? ["id", digest(rawParticipantId)] : rawSpeaker ? ["name", digest(rawSpeaker)] : null]);
  const channelId = source === "unknown" && !rawParticipantId && !rawSpeaker
    ? undefined : `recall-channel:${digest(channel)}`;
  // transcript.id is an artifact ID, not an utterance ID. Do not use it here.
  const utterance = string(data.utterance_id) || string(data.utteranceId) || string(envelope.utterance_id);
  // Interim word timestamps may drift as recognition is revised. Only an
  // explicit utterance ID can split an active channel's partial updates.
  const utteranceIdentity = utterance ? `utterance:${digest(utterance)}` : undefined;
  const isFinal = outer.event === "transcript.data";
  const segment = { text, source, speaker, participantId, ...(channelId ? { channelId } : {}), isFinal, receivedAt, startMs, endMs };
  return { channel, utteranceIdentity, textHash, segment };
}

export type RecallTranscriptUpdate = NonNullable<ReturnType<typeof readRecallTranscript>>;
type PendingRow = { id: string; utteranceIdentity?: string; timing?: AudioInterval; text: string };
const ownerKey = (channel: string, identity: string) => JSON.stringify([channel, identity]);

/** One normalizer belongs to one prepared SDK source. Never share speaker state. */
export function createRecallTranscriptNormalizer() {
  let sequence = 0;
  const active = new Map<string, PendingRow>();
  const retired = new Map<string, PendingRow>();
  let hasRetiredPartial = false;
  const finalized = new Map<string, { id: string; textHash: string; receivedAt: number }>();

  // In known-only mode undefined means unowned; null means an owned duplicate.
  function accept(update: RecallTranscriptUpdate, knownFinalOnly = false): TranscriptSegment | null | undefined {
    const { channel, utteranceIdentity, textHash, segment } = update;
    const { startMs, endMs, receivedAt, isFinal, text } = segment;
    const partial = active.get(channel);
    const compatible = partial && (!utteranceIdentity || !partial.utteranceIdentity || partial.utteranceIdentity === utteranceIdentity) ? partial : undefined;
    const identity = utteranceIdentity || (startMs !== undefined ? `start:${startMs}` : undefined);
    const key = ownerKey(channel, identity || `text:${textHash}`);
    const previous = finalized.get(key);
    const timing = intervalOf(startMs, endMs);
    const sameExplicitUtterance = utteranceIdentity && compatible?.utteranceIdentity === utteranceIdentity;
    const beforeActive = isFinal && hasRetiredPartial && !sameExplicitUtterance &&
      timing && compatible?.timing && timing.endMs < compatible.timing.startMs;

    // Across a resume, times alone cannot claim an old row. Without an explicit
    // utterance ID require the same audio start and a compatible revision of its
    // text, and do not displace a plausible current partial.
    const old = isFinal && identity && segment.channelId ? retired.get(key) : undefined;
    const separatedFromCurrent = !compatible || (timing && compatible.timing && timing.endMs <= compatible.timing.startMs);
    const matchesRetired = old && (utteranceIdentity || (separatedFromCurrent &&
      (text.startsWith(old.text) || old.text.startsWith(text))));
    // While still paused the channel has not received any new audio. Accept a
    // late final only with positive evidence for a row that we actually saw.
    const matchesActive = compatible && (sameExplicitUtterance || (timing && compatible.timing &&
      (timing.startMs === compatible.timing.startMs || (timing.startMs < compatible.timing.endMs && compatible.timing.startMs < timing.endMs))));
    if (knownFinalOnly && !(isFinal && segment.channelId &&
      (matchesRetired || matchesActive || (identity && previous)))) return undefined;

    const duplicate = previous && (identity || !compatible && receivedAt - previous.receivedAt < 2000);
    if (!isFinal && duplicate) return null;
    if (duplicate && previous.textHash === textHash) {
      if (isFinal && partial?.id === previous.id) active.delete(channel);
      return null;
    }
    // An ambiguous final at a retired start must not clear the new active row.
    const currentOwner = !beforeActive && !old ? compatible?.id : undefined;
    const id = (duplicate ? previous.id : undefined) || (matchesRetired ? old.id : undefined) ||
      currentOwner || `recall-${++sequence}`;
    if (isFinal) {
      if (partial?.id === id) active.delete(channel);
      if (old?.id === id) retired.delete(key);
      finalized.set(key, { id, textHash, receivedAt });
      if (finalized.size > 2048) finalized.delete(finalized.keys().next().value as string);
    } else {
      const observedTiming = timing && compatible?.timing
        ? { startMs: Math.min(timing.startMs, compatible.timing.startMs), endMs: Math.max(timing.endMs, compatible.timing.endMs) }
        : compatible?.timing || timing;
      active.set(channel, { id, utteranceIdentity: utteranceIdentity || compatible?.utteranceIdentity, timing: observedTiming, text });
      if (active.size > 256) active.delete(active.keys().next().value as string);
    }
    return { ...segment, id };
  }
  return {
    beginCaptureEpoch(): void {
      hasRetiredPartial ||= active.size > 0;
      for (const [channel, row] of active) {
        const identity = row.utteranceIdentity || (row.timing && `start:${row.timing.startMs}`);
        if (identity) retired.set(ownerKey(channel, identity), row);
      }
      while (retired.size > 256) retired.delete(retired.keys().next().value as string);
      active.clear();
    },
    accept,
    normalize(event: unknown, receivedAt = Date.now()): TranscriptSegment | null {
      const update = readRecallTranscript(event, receivedAt);
      return update ? accept(update) ?? null : null;
    },
  };
}
