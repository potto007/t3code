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

type CaptionJob = {
  readonly transcriber: PreparedConnection | "apple";
  readonly grantId: string;
  readonly captionGrant: string;
  readonly samples: Float32Array;
  readonly context: VoiceRecordingContext;
};

// A discarded draft must leave no transcript on disk. Only sending binds its File to a message.
const drafts = new WeakMap<File, Promise<string | null>>();
const pending = new Map<string, Promise<string | null>>();
let queue = Promise.resolve();

export function voiceCaptionKey(environmentId: string, contextId: string) {
  return JSON.stringify([environmentId, contextId]);
}

async function storedCaption(key: string, text?: string): Promise<string | null> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("t3code:voice-captions", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("captions");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    const tx = db.transaction("captions", text === undefined ? "readonly" : "readwrite");
    const store = tx.objectStore("captions");
    const request = text === undefined ? store.get(key) : store.put(text, key);
    return await new Promise<string | null>((resolve, reject) => {
      tx.oncomplete = () =>
        resolve(text ?? (typeof request.result === "string" ? request.result : null));
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export function readVoiceCaption(key: string) {
  return pending.get(key) ?? storedCaption(key).catch(() => null);
}

async function transcribe(job: CaptionJob) {
  const { transcriber, samples, context, grantId, captionGrant } = job;
  const { clientSettings: settings, projectWords, projectName } = context;
  const hasGrant = bindAudioGrant(grantId);
  const allowed = () => hasGrant() && readCaptionGrant() === captionGrant;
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
      );
      return allowed() ? result.text : null;
    } catch (error) {
      if (!isSpeechModelBusyError(error) || attempt >= 6) return null;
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
    if (text) await storedCaption(key, text).catch(() => null);
    pending.delete(key);
  });
}
