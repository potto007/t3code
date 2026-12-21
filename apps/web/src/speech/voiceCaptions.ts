import { toKindScopedComposerContextId } from "@t3tools/shared/composerContextReferences";
import {
  isSpeechModelBusyError,
  transcribeEnvironmentPcm,
} from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { resolveSpeechVocabulary } from "@t3tools/shared/speech";
import { readAppleSpeechLocales, resolveAppleSpeechLocale } from "./appleSpeech";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import { bindAudioGrant, readCaptionGrant } from "./voiceConsent";
import type { VoiceRecordingContext } from "./voiceInputSession";

import {
  savedCaption,
  storeCaption,
  voiceCaptionKey,
  type CaptionLocation,
} from "./voiceCaptionIndex";

export { voiceCaptionKey };

type CaptionJob = {
  readonly transcriber: PreparedConnection | "apple";
  readonly grantId: string;
  readonly captionGrant: string;
  readonly samples: Float32Array;
  readonly context: Pick<VoiceRecordingContext, "clientSettings" | "projectWords" | "projectName">;
};

// A discarded draft must leave no transcript on disk. Only sending binds its File to a message.
const drafts = new WeakMap<File, Promise<string | null>>();
const pending = new Map<string, Promise<string | null>>();
let queue = Promise.resolve();

async function transcribe(job: CaptionJob, signal?: AbortSignal) {
  const { transcriber, samples, context, grantId, captionGrant } = job;
  const { clientSettings: settings, projectWords, projectName } = context;
  const hasGrant = bindAudioGrant(grantId);
  const allowed = () => !signal?.aborted && hasGrant() && readCaptionGrant() === captionGrant;
  if (!allowed()) return null;
  const pcm = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  if (transcriber === "apple") {
    const speech = window.desktopBridge?.appleSpeech;
    if (!speech) return null;
    const languages = window.desktopBridge?.getPreferredSystemLanguages?.() ?? [];
    const prepared = await speech.prepare(
      resolveAppleSpeechLocale(readAppleSpeechLocales(), settings.speechLanguage, languages) ??
        navigator.language,
    );
    if (!prepared.ok || !allowed()) return null;
    const result = await speech.transcribe({ locale: prepared.value, pcm });
    return result.ok && allowed() ? result.value : null;
  }
  const options = {
    speechLanguage: settings.speechLanguage,
    speechTranslateToEnglish: settings.speechTranslateToEnglish,
    speechRemoveFillerWords: settings.speechRemoveFillerWords,
    speechSilenceFiltering: settings.speechSilenceFiltering,
    ...resolveSpeechVocabulary({
      personal: settings.speechCustomWords,
      project: projectWords,
      hints: [projectName ?? ""],
    }),
  };
  for (let attempt = 0; allowed(); attempt++) {
    try {
      const result = await runEnvironmentSpeech(
        transcribeEnvironmentPcm(transcriber, pcm, options, allowed),
        signal ? { signal } : undefined,
      );
      return allowed() ? result.text : null;
    } catch (error) {
      if (!allowed() || !isSpeechModelBusyError(error) || attempt >= 6) return null;
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
  return null;
}

export function queueVoiceCaption(file: File, job: CaptionJob) {
  const result = queue
    .then(() => transcribe(job))
    .then((text) => text?.trim() || null)
    .catch(() => null);
  drafts.set(file, result);
  queue = result.then(() => {});
}

export function saveVoiceCaption(
  environmentId: string,
  attachment: { readonly id: string; readonly file: File | null },
) {
  const result = attachment.file && drafts.get(attachment.file);
  if (!result) return;
  const key = voiceCaptionKey(environmentId, toKindScopedComposerContextId("file", attachment.id));
  if (pending.has(key)) return;
  pending.set(key, result);
  void result.then(async (text) => {
    if (text) await storeCaption(key, text);
    pending.delete(key);
  });
}

export interface CaptionRun {
  readonly replace: boolean;
  readonly signal: AbortSignal;
  readonly checkModel: () => Promise<void>;
}

type Outcome = "saved" | "skipped" | "failed";
const indexing = new Map<string, Promise<Outcome>>();

export async function indexRecording(
  location: CaptionLocation,
  job: Omit<CaptionJob, "samples"> | null,
  readSamples: () => Promise<Float32Array | null>,
  run?: CaptionRun,
): Promise<Outcome> {
  const key = voiceCaptionKey(location.environmentId, location.recordingId);
  const current = indexing.get(key);
  if (current) {
    if (!run) return current;
    await current;
  }
  const work = processRecording().catch(() => "failed" as const);
  indexing.set(key, work);
  try {
    return await work;
  } finally {
    indexing.delete(key);
  }

  async function processRecording(): Promise<Outcome> {
    const existing = await savedCaption(key);
    const previous = typeof existing === "string" ? existing : existing?.text;
    if (
      !run?.replace &&
      typeof existing === "object" &&
      existing.messageId === location.messageId &&
      existing.runId === location.runId &&
      existing.threadId === location.threadId &&
      existing.projectId === location.projectId
    )
      return "skipped";
    let text = run?.replace ? undefined : previous;
    const sending = pending.get(key);
    if (!text && sending && !run?.replace) text = (await sending) ?? undefined;
    if (!text && job) {
      const result = queue
        .then(async () => {
          if (
            run?.signal.aborted ||
            readCaptionGrant() !== job.captionGrant ||
            !bindAudioGrant(job.grantId)()
          )
            return null;
          const samples = await readSamples();
          return samples ? transcribe({ ...job, samples }, run?.signal) : null;
        })
        .catch(() => null);
      queue = result.then(() => {});
      text = (await result)?.trim();
      if (run && text) await run.checkModel();
    }
    if (!text || run?.signal.aborted) return "failed";
    if (run && job && (readCaptionGrant() !== job.captionGrant || !bindAudioGrant(job.grantId)()))
      return "failed";
    if (!(await storeCaption(key, { ...location, text }))) return "failed";
    return previous && !run?.replace ? "skipped" : "saved";
  }
}
