import { COMPOSER_CONTEXT_MAX_RECORDS, ComposerContextId } from "@t3tools/contracts";
import type {
  FileContextRecord,
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2ThreadHistoryPage,
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadStreamItem,
  OrchestrationV2TurnItem,
  ThreadId,
  VoiceCaptionBatch,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  formatComposerContextReference,
  stripAttachmentOnlyBootstrapPrompt,
} from "@t3tools/shared/composerContextReferences";
import { voiceMessageDuration } from "@t3tools/shared/speech";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { graphemePrefix } from "../utils/graphemePrefix.ts";

type Caption = VoiceCaptionBatch["captions"][number] & {
  readonly preview?: { readonly text: string; readonly record: FileContextRecord };
};
type ThreadCaptions = ReadonlyMap<MessageId, readonly Caption[]>;
type Index = ReadonlyMap<ThreadId, ThreadCaptions>;

function captionPreview({ text, moreLabel }: Caption) {
  if (!moreLabel) return;
  const words = text.trim().replace(/\s+/gu, " ");
  const limit = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(
    words,
  )
    ? 55
    : 115;
  if (words.length <= limit && text.split("\n", 5).length <= 4) return;
  const prefix = graphemePrefix(words, limit);
  const boundary = prefix.lastIndexOf(" ");
  const end =
    prefix.length < words.length && boundary >= limit * 0.75 && words[prefix.length] !== " "
      ? boundary
      : prefix.length;
  return {
    label: moreLabel,
    text: prefix.slice(0, end).trimEnd() + (end < words.length ? "…" : ""),
  };
}

// Voice is plain text. The phone's Markdown reader wraps prose, unlike its code viewer.
function literalText(text: string) {
  return text
    .replace(/[\\`*_[\]<>~|$]/g, "\\$&")
    .replace(/^([ \t]*)(#+|[-+])(?=\s)/gm, "$1\\$2")
    .replace(/^([ \t]*\d+)([.)])(?=\s)/gm, "$1\\$2");
}

// Only human mobile searches opt in. Agent searches and the provider-facing projection stay unchanged.
export const SearchCaptions = Context.Reference<Index | undefined>("t3/voice/MobileSearch", {
  defaultValue: () => undefined,
});

export class MobileVoiceCaptions extends Context.Service<
  MobileVoiceCaptions,
  {
    readonly enabled: boolean;
    readonly publish: (batch: VoiceCaptionBatch) => Effect.Effect<boolean>;
    readonly current: Effect.Effect<Index>;
    readonly document: (id: string) => Effect.Effect<string | undefined>;
    readonly changes: (threadId: ThreadId) => Stream.Stream<ThreadCaptions | undefined>;
  }
>()("t3/orchestration-v2/MobileVoiceCaptions") {}

const make = Effect.gen(function* () {
  const enabled = (yield* HostProcess.Environment).T3CODE_MOBILE_CAPTIONS === "1";
  const random = yield* SecureRandom.SecureRandom;
  const state = yield* SubscriptionRef.make<{
    index: Index;
    documents: ReadonlyMap<string, string>;
  }>({
    index: new Map(),
    documents: new Map(),
  });
  const publish = Effect.fn("MobileVoiceCaptions.publish")(function* (batch: VoiceCaptionBatch) {
    if (!enabled) return false;
    yield* SubscriptionRef.updateEffect(state, (previous) =>
      Effect.gen(function* () {
        const next = new Map(batch.reset ? undefined : previous.index);
        const documents = new Map(batch.reset ? undefined : previous.documents);
        for (const row of batch.captions) {
          const thread = next.get(row.threadId);
          const existing = thread?.get(row.messageId) ?? [];
          const replaced = existing.find((c) => c.recordingId === row.recordingId);
          if (
            replaced?.text === row.text &&
            replaced.label === row.label &&
            replaced.moreLabel === row.moreLabel
          )
            continue;
          if (replaced?.preview) documents.delete(replaced.preview.record.attachmentId);
          let caption: Caption = row;
          const preview = captionPreview(row);
          if (preview !== undefined) {
            const id = ComposerContextId.make("transcript_" + (yield* random.uuidV4()));
            const body = literalText(row.text);
            documents.set(id, body);
            const record: FileContextRecord = {
              version: 1,
              kind: "file",
              contextId: id,
              attachmentId: id,
              name: "Transcript.md",
              label: preview.label,
              mimeType: "text/markdown",
              sizeBytes: new TextEncoder().encode(body).length,
            };
            caption = { ...row, preview: { text: preview.text, record } };
          }
          const captions = [...existing.filter((c) => c.recordingId !== row.recordingId), caption];
          next.set(row.threadId, new Map(thread).set(row.messageId, captions));
        }
        return { index: next, documents };
      }),
    );
    return true;
  });
  return MobileVoiceCaptions.of({
    enabled,
    publish,
    current: SubscriptionRef.get(state).pipe(Effect.map((value) => value.index)),
    document: Effect.fn("MobileVoiceCaptions.document")((id: string) =>
      SubscriptionRef.get(state).pipe(Effect.map((value) => value.documents.get(id))),
    ),
    changes: (threadId) =>
      SubscriptionRef.changes(state).pipe(
        Stream.map(({ index }) => index.get(threadId)),
        Stream.changes,
      ),
  });
});
export const layer = Layer.effect(MobileVoiceCaptions, make);

type UserContent = Pick<
  OrchestrationV2ConversationMessage,
  "text" | "attachments" | "context" | "createdBy"
>;

function captioned<M extends UserContent>(
  message: M,
  captions: readonly Caption[] | undefined,
  mode: "display" | "search",
): M {
  if (!captions?.length || message.createdBy !== "user" || message.context?.guest) return message;
  const lines = [stripAttachmentOnlyBootstrapPrompt(message.text)];
  const added: FileContextRecord[] = [];
  const records = message.context?.records ?? [];
  for (const file of message.attachments) {
    if (file.type !== "file" || voiceMessageDuration(file) === null) continue;
    const record = message.context?.records.find(
      (item) => item.kind === "file" && "attachmentId" in item && item.attachmentId === file.id,
    );
    const caption = captions.find((c) => c.recordingId === (record?.contextId ?? file.id));
    if (!caption) continue;
    if (mode === "search") {
      lines.push(caption.text);
      continue;
    }
    lines.push("**" + caption.label + "**");
    const preview = caption.preview;
    if (
      preview &&
      records.length + added.length < COMPOSER_CONTEXT_MAX_RECORDS &&
      !records.some((r) => r.contextId === preview.record.contextId) &&
      !added.some((r) => r.contextId === preview.record.contextId)
    ) {
      added.push(preview.record);
      lines.push(literalText(preview.text), formatComposerContextReference(preview.record));
    } else {
      lines.push(literalText(caption.text));
    }
  }
  if (lines.length === 1) return message;
  return {
    ...message,
    text: lines.filter(Boolean).join("\n\n"),
    ...(added.length
      ? { context: { version: 1, ...message.context, records: [...records, ...added] } }
      : {}),
  };
}

// Decorate copies only at the mobile transport boundary. Never change a stored or replayed event.
export function present(
  thread: ThreadCaptions | undefined,
  mode: "display" | "search" = "display",
) {
  const message = (m: OrchestrationV2ConversationMessage) => {
    if (!thread || m.role !== "user") return m;
    return captioned(m, thread.get(m.id), mode);
  };
  const item = (value: OrchestrationV2TurnItem): OrchestrationV2TurnItem => {
    if (!thread || value.type !== "user_message" || value.textOmitted || value.status === "pending")
      return value;
    return captioned(value, thread.get(value.messageId), mode);
  };
  const projection = (value: OrchestrationV2ThreadProjection): OrchestrationV2ThreadProjection => {
    if (!thread) return value;
    const items = value.turnItems.map(item);
    const byId = new Map(items.map((row) => [row.id, row]));
    return {
      ...value,
      messages: value.messages.map(message),
      turnItems: items,
      visibleTurnItems: value.visibleTurnItems.map((row) => ({
        ...row,
        item: byId.get(row.item.id) ?? item(row.item),
      })),
    };
  };
  const page = (value: OrchestrationV2ThreadHistoryPage): OrchestrationV2ThreadHistoryPage =>
    !thread
      ? value
      : {
          ...value,
          ...(value.messages ? { messages: value.messages.map(message) } : {}),
          items: value.items.map((row) => ({ ...row, item: item(row.item) })),
        };
  const event = (entry: OrchestrationV2ThreadStreamItem): OrchestrationV2ThreadStreamItem => {
    if (!thread || entry.kind !== "event") return entry;
    const event = entry.event;
    if (event.type === "message.updated")
      return { ...entry, event: { ...event, payload: message(event.payload) } };
    if (event.type === "turn-item.updated")
      return { ...entry, event: { ...event, payload: item(event.payload) } };
    return entry;
  };
  return { message, item, projection, page, event };
}
