import { EnvironmentId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect } from "react";
import { create } from "zustand";

const Caption = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  projectId: ProjectId,
  messageId: MessageId,
  runId: Schema.NullOr(RunId),
  createdAt: Schema.String,
  recordingId: Schema.NonEmptyString,
  text: Schema.NonEmptyString,
});
export type IndexedCaption = typeof Caption.Type;
export type CaptionLocation = Omit<IndexedCaption, "text">;
const decodeHistory = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.NonEmptyArray(Caption)),
);
const isCaption = Schema.is(Caption);

export function voiceCaptionKey(environmentId: string, recordingId: string) {
  return JSON.stringify([environmentId, recordingId]);
}

// The first release saved just the text. Attach its location when the thread next loads.
type SavedCaption = string | IndexedCaption;
type Captions = ReadonlyMap<string, SavedCaption>;
const empty: Captions = new Map();
const useCaptions = create<Captions>(() => empty);
let loading: Promise<void> | undefined;

async function transaction(mode: IDBTransactionMode, run: (store: IDBObjectStore) => void) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("t3code:voice-captions", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("captions");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("captions", mode);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      run(tx.objectStore("captions"));
    });
  } finally {
    db.close();
  }
}

function loadCaptions() {
  if (!loading) {
    const entries = new Map<string, SavedCaption>();
    loading = transaction("readonly", (store) => {
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        if (
          typeof cursor.key === "string" &&
          (typeof cursor.value === "string" || isCaption(cursor.value))
        ) {
          entries.set(cursor.key, cursor.value);
        }
        cursor.continue();
      };
    })
      .then(() => useCaptions.setState(entries, true))
      .catch(() => {
        loading = undefined;
      });
  }
  return loading;
}

function useLoadCaptions(enabled: boolean) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrate the device index only when a recording or search needs it
  useEffect(() => {
    if (enabled) void loadCaptions();
  }, [enabled]);
}

export function useCaptionIndex(enabled: boolean) {
  useLoadCaptions(enabled);
  return useCaptions((entries) => (enabled ? entries : empty));
}

function textOf(value: SavedCaption | undefined) {
  return typeof value === "string" ? value : value?.text;
}

export function useVoiceCaptionLabel() {
  const gt = useGT();
  return gt`Transcript · Excluded from model context`;
}

export function useCaptionText(key: string) {
  useLoadCaptions(true);
  return useCaptions((entries) => textOf(entries.get(key)));
}

export async function savedCaption(key: string) {
  await loadCaptions();
  return useCaptions.getState().get(key);
}

export async function storeCaption(key: string, value: SavedCaption) {
  await loadCaptions();
  const previous = useCaptions.getState().get(key);
  if (previous && typeof value === "string" && typeof previous !== "string") return;
  useCaptions.setState((entries) => new Map(entries).set(key, value), true);
  await transaction("readwrite", (store) => store.put(value, key)).catch(() => {});
}

export async function importCaptions(file: File, environmentId: EnvironmentId) {
  if (file.size > 16 * 1024 * 1024) throw new Error("Caption file too large");
  const captions = decodeHistory(await file.text());
  await loadCaptions();
  const batch = new Map<string, IndexedCaption>();
  for (const caption of captions) {
    if (caption.environmentId !== environmentId || !Number.isFinite(Date.parse(caption.createdAt)))
      throw new Error("Invalid caption location");
    const key = voiceCaptionKey(environmentId, caption.recordingId);
    const previous = useCaptions.getState().get(key);
    if (typeof previous === "object") continue;
    batch.set(key, { ...caption, text: previous || caption.text });
  }
  await transaction("readwrite", (store) => {
    for (const [key, caption] of batch) store.put(caption, key);
  });
  useCaptions.setState((entries) => new Map([...entries, ...batch]), true);
  return batch.size;
}

export function followCaptionIndex(onChange: (value: Captions) => void) {
  const unsubscribe = useCaptions.subscribe(onChange);
  void loadCaptions();
  onChange(useCaptions.getState());
  return unsubscribe;
}
