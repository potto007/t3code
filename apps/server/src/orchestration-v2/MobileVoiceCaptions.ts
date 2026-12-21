import type {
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
import { voiceMessageDuration } from "@t3tools/shared/speech";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

type Caption = VoiceCaptionBatch["captions"][number];
type ThreadCaptions = ReadonlyMap<MessageId, readonly Caption[]>;
type Index = ReadonlyMap<ThreadId, ThreadCaptions>;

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
    readonly changes: (threadId: ThreadId) => Stream.Stream<ThreadCaptions | undefined>;
  }
>()("t3/orchestration-v2/MobileVoiceCaptions") {}

const make = Effect.gen(function* () {
  const enabled = (yield* HostProcess.Environment).T3CODE_MOBILE_CAPTIONS === "1";
  const state = yield* SubscriptionRef.make<Index>(new Map());
  const publish = Effect.fn("MobileVoiceCaptions.publish")(function* (batch: VoiceCaptionBatch) {
    if (!enabled) return false;
    yield* SubscriptionRef.update(state, (previous) => {
      const next = new Map(batch.reset ? undefined : previous);
      for (const row of batch.captions) {
        const thread = next.get(row.threadId);
        const existing = thread?.get(row.messageId) ?? [];
        if (
          existing.some(
            (c) =>
              c.recordingId === row.recordingId && c.text === row.text && c.label === row.label,
          )
        )
          continue;
        const captions = [...existing.filter((c) => c.recordingId !== row.recordingId), row];
        next.set(row.threadId, new Map(thread).set(row.messageId, captions));
      }
      return next;
    });
    return true;
  });
  return MobileVoiceCaptions.of({
    enabled,
    publish,
    current: SubscriptionRef.get(state),
    changes: (threadId) =>
      SubscriptionRef.changes(state).pipe(
        Stream.map((index) => index.get(threadId)),
        Stream.changes,
      ),
  });
});
export const layer = Layer.effect(MobileVoiceCaptions, make);

type UserContent = Pick<
  OrchestrationV2ConversationMessage,
  "text" | "attachments" | "context" | "createdBy"
>;

function captionedText(
  message: UserContent,
  captions: readonly Caption[] | undefined,
  mode: "display" | "search",
) {
  if (!captions?.length || message.createdBy !== "user" || message.context?.guest)
    return message.text;
  const lines = [message.text];
  for (const file of message.attachments) {
    if (file.type !== "file" || voiceMessageDuration(file) === null) continue;
    const record = message.context?.records.find(
      (item) => item.kind === "file" && "attachmentId" in item && item.attachmentId === file.id,
    );
    const caption = captions.find((c) => c.recordingId === (record?.contextId ?? file.id));
    if (caption) {
      if (mode === "display") lines.push("**" + caption.label + "**");
      lines.push(caption.text);
    }
  }
  return lines.filter(Boolean).join("\n\n");
}

// Decorate copies only at the mobile transport boundary. Never change a stored or replayed event.
export function present(
  thread: ThreadCaptions | undefined,
  mode: "display" | "search" = "display",
) {
  const message = (m: OrchestrationV2ConversationMessage) => {
    if (!thread || m.role !== "user") return m;
    const text = captionedText(m, thread.get(m.id), mode);
    return text === m.text ? m : { ...m, text };
  };
  const item = (value: OrchestrationV2TurnItem): OrchestrationV2TurnItem => {
    if (!thread || value.type !== "user_message" || value.textOmitted || value.status === "pending")
      return value;
    const text = captionedText(value, thread.get(value.messageId), mode);
    return text === value.text ? value : { ...value, text };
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
