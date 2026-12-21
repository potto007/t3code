import { publishVoiceCaptions } from "@t3tools/client-runtime/voice-input";
import { AuthOrchestrationOperateScope, type VoiceCaptionBatch } from "@t3tools/contracts";
import { followCaptionIndex, useVoiceCaptionLabel } from "./voiceCaptionIndex";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OrchestrationV2ConversationMessage,
  ProjectId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { speechPcm16ToFloat32, voiceMessageDuration } from "@t3tools/shared/speech";
import * as DateTime from "effect/DateTime";
import { useGT } from "gt-react";
import { useEffect, useRef } from "react";
import {
  useClientSettings,
  useEnvironmentSettings,
  usePrimarySettings,
} from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { assetEnvironment } from "../state/assets";
import { useIsClientHostEnvironment } from "../state/clientHostEnvironment";
import { useVisibleThreadShells } from "../state/entities";
import { useEnvironment, usePrimaryEnvironmentId } from "../state/environments";
import { captionMessagesRead } from "../state/orchestration";
import { useAtomCommand } from "../state/use-atom-command";
import { environmentSession, useEnvironmentScope, usePreparedConnection } from "../state/session";
import { useVoiceTranscriptionDestination } from "./useEnvironmentSpeechInput";
import { indexRecording } from "./voiceCaptions";
import { readCaptionGrant, useCollapsePhoneTranscripts, useVoiceCaptions } from "./voiceConsent";

function recordingSamples(bytes: ArrayBuffer) {
  if (bytes.byteLength <= 44 || bytes.byteLength % 2) return null;
  const view = new DataView(bytes);
  if (
    view.getUint32(0) !== 0x52494646 ||
    view.getUint32(8) !== 0x57415645 ||
    view.getUint32(12) !== 0x666d7420 ||
    view.getUint32(16, true) !== 16 ||
    view.getUint16(20, true) !== 1 ||
    view.getUint16(22, true) !== 1 ||
    view.getUint32(24, true) !== 16000 ||
    view.getUint16(34, true) !== 16 ||
    view.getUint32(36) !== 0x64617461 ||
    view.getUint32(40, true) !== bytes.byteLength - 44
  )
    return null;
  return new Float32Array(speechPcm16ToFloat32(new Uint8Array(bytes, 44)).buffer);
}

async function loadRecording(
  environmentId: EnvironmentId,
  attachmentId: string,
  fileName: string,
  size: number,
  signal?: AbortSignal,
) {
  const minted = await executeAtomQuery(
    appAtomRegistry,
    assetEnvironment.createUrl({
      environmentId,
      input: {
        resource: {
          _tag: "attachment",
          attachmentId,
          fileName,
          mimeType: "audio/wav",
          disposition: "inline",
        },
      },
    }),
    { label: "voice caption", reportFailure: false, refresh: true, ...(signal ? { signal } : {}) },
  );
  const connection = appAtomRegistry.get(
    environmentSession.preparedConnectionValueAtom(environmentId),
  );
  if (minted._tag !== "Success" || connection._tag === "None") return null;
  const url = resolveAssetUrl(connection.value.httpBaseUrl, minted.value.relativeUrl);
  if (!url) return null;
  const response = await fetch(url, signal ? { signal } : undefined);
  if (!response.ok) return null;
  const bytes = await response.arrayBuffer();
  return bytes.byteLength === size ? recordingSamples(bytes) : null;
}

type Message = Pick<
  OrchestrationV2ConversationMessage,
  "attachments" | "context" | "threadId" | "runId" | "createdBy"
>;
type Job = Parameters<typeof indexRecording>[1];

export function* messageRecordings(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  message: Message,
  messageId: OrchestrationV2ConversationMessage["id"],
  createdAt: DateTime.Utc,
  signal?: AbortSignal,
) {
  if (message.createdBy !== "user" || message.context?.guest) return;
  for (const file of message.attachments) {
    if (file.type !== "file" || voiceMessageDuration(file) === null) continue;
    const context = message.context?.records.find(
      (item) => item.kind === "file" && "attachmentId" in item && item.attachmentId === file.id,
    );
    yield {
      location: {
        environmentId,
        projectId,
        threadId: message.threadId,
        messageId,
        runId: message.runId,
        createdAt: DateTime.formatIso(createdAt),
        recordingId: context?.contextId ?? file.id,
      },
      readSamples: () => loadRecording(environmentId, file.id, file.name, file.sizeBytes, signal),
    };
  }
}

function indexMessage(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  message: Message,
  messageId: OrchestrationV2ConversationMessage["id"],
  createdAt: DateTime.Utc,
  job: Job,
) {
  for (const { location, readSamples } of messageRecordings(
    environmentId,
    projectId,
    message,
    messageId,
    createdAt,
  ))
    void indexRecording(location, job, readSamples);
}

export function useCaptionDestination(environmentId: EnvironmentId | null) {
  const [enabled] = useVoiceCaptions();
  const local = useIsClientHostEnvironment(environmentId);
  const { localTranscriber, grantId } = useVoiceTranscriptionDestination();
  const clientSettings = useClientSettings();
  return enabled && local && localTranscriber && grantId
    ? { transcriber: localTranscriber, grantId, clientSettings }
    : null;
}

export function useThreadVoiceCaptions(
  environmentId: EnvironmentId,
  projection: ThreadStructure | null,
) {
  const rows = projection?.visibleTurnItems;
  const projectId = projection?.thread.projectId;
  const destination = useCaptionDestination(environmentId);
  const projectWords = useEnvironmentSettings(
    environmentId,
    (settings) =>
      resolveProjectSettings(settings, projectId ?? null).settings.speechProjectCustomWords,
  );
  const seen = useRef(new WeakMap<object, string | null>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind saved recordings to loaded history, including older pages and phone messages
  useEffect(() => {
    if (!projectId || !rows) return;
    const captionGrant = destination ? readCaptionGrant() : null;
    const job =
      captionGrant && destination
        ? {
            transcriber: destination.transcriber,
            grantId: destination.grantId,
            captionGrant,
            context: {
              clientSettings: destination.clientSettings,
              projectWords,
              projectName: null,
            },
          }
        : null;
    const grant = job ? job.grantId + job.captionGrant : null;
    for (const { item } of rows) {
      if (
        item.type !== "user_message" ||
        !item.attachments.length ||
        (item.inputIntent === "queued_turn" && item.status === "pending") ||
        seen.current.get(item) === grant
      )
        continue;
      seen.current.set(item, grant);
      indexMessage(
        environmentId,
        projectId,
        item,
        item.messageId,
        item.startedAt ?? item.updatedAt,
        job,
      );
    }
  }, [destination, environmentId, projectId, projectWords, rows]);
}

function publishCaptionIndex(
  environmentId: EnvironmentId,
  prepared: Parameters<typeof publishVoiceCaptions>[0],
  enabled: boolean,
  label: string,
  moreLabel: string | undefined,
) {
  const grant = readCaptionGrant();
  const controller = new AbortController();
  const pending = new Map<string, VoiceCaptionBatch["captions"][number]>();
  const known = new Map<string, string>();
  let reset = true;
  let publishing = false;
  let timer: number | undefined;
  const canSend = () => !controller.signal.aborted && readCaptionGrant() === grant;
  async function flush() {
    if (publishing || !canSend()) return;
    window.clearTimeout(timer);
    publishing = true;
    try {
      while ((reset || pending.size) && canSend()) {
        const captions = Array.from(pending.values()).slice(0, 32);
        const accepted = await runEnvironmentSpeech(
          publishVoiceCaptions(prepared, { reset, captions }, canSend),
          { signal: controller.signal },
        );
        if (!accepted) return;
        reset = false;
        for (const row of captions)
          if (pending.get(row.recordingId) === row) pending.delete(row.recordingId);
      }
    } catch {
      if (canSend()) timer = window.setTimeout(() => void flush(), 5000);
    } finally {
      publishing = false;
    }
  }
  const unsubscribe = followCaptionIndex((index) => {
    if (enabled && grant) {
      for (const row of index.values()) {
        if (
          typeof row === "string" ||
          row.environmentId !== environmentId ||
          row.text.length > 32768 ||
          row.recordingId.length > 512
        )
          continue;
        const { messageId, threadId, recordingId, text } = row;
        if (known.get(recordingId) === text) continue;
        known.set(recordingId, text);
        pending.set(recordingId, {
          messageId,
          threadId,
          recordingId,
          text,
          label,
          ...(moreLabel ? { moreLabel } : {}),
        });
      }
    }
    void flush();
  });
  return () => {
    unsubscribe();
    controller.abort();
    window.clearTimeout(timer);
  };
}

function useMobileVoiceCaptions(environmentId: EnvironmentId | null) {
  const [enabled] = useVoiceCaptions();
  const [collapse] = useCollapsePhoneTranscripts();
  const host = useIsClientHostEnvironment(environmentId);
  const label = useVoiceCaptionLabel();
  const gt = useGT();
  const moreLabel = collapse ? gt`Show more` : undefined;
  const supported =
    useEnvironment(environmentId)?.serverConfig?.environment.capabilities.mobileVoiceCaptions;
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const connection = usePreparedConnection(environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- repopulate the paired phone view after a backend restart and send only new captions thereafter
  useEffect(() => {
    if (
      !window.desktopBridge ||
      !supported ||
      !environmentId ||
      !host ||
      !allowed ||
      connection._tag === "None"
    )
      return;
    return publishCaptionIndex(environmentId, connection.value, enabled, label, moreLabel);
  }, [allowed, connection, enabled, environmentId, host, label, moreLabel, supported]);
}

export function IncomingVoiceCaptions({ active }: { active: ScopedThreadRef | null }) {
  const environmentId = usePrimaryEnvironmentId();
  useMobileVoiceCaptions(environmentId);
  const destination = useCaptionDestination(environmentId);
  const shells = useVisibleThreadShells(destination !== null);
  const settings = usePrimarySettings();
  const read = useAtomCommand(captionMessagesRead, { reportFailure: false });
  const since = useRef<number | null>(null);
  const checked = useRef(new Map<string, string>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a new user turn in a background thread can be a phone recording
  useEffect(() => {
    if (!destination || !environmentId) {
      since.current = null;
      return;
    }
    const captionGrant = readCaptionGrant();
    if (!captionGrant) return;
    const started = since.current ?? Date.now();
    since.current = started;
    for (const shell of shells) {
      const at = shell.latestUserAuthoredMessageAt;
      if (
        shell.environmentId !== environmentId ||
        !at ||
        Date.parse(at) < started ||
        checked.current.get(shell.id) === at
      )
        continue;
      checked.current.set(shell.id, at);
      if (active?.environmentId === environmentId && active.threadId === shell.id) continue;
      void read({
        environmentId,
        input: { threadId: shell.id, fields: ["messages"], acceptPrunedOffWindowMessages: true },
      }).then((result) => {
        if (result._tag !== "Success" || readCaptionGrant() !== captionGrant) return;
        for (const message of result.value.messages) {
          if (
            message.creationSource !== "mobile" ||
            message.role !== "user" ||
            DateTime.toEpochMillis(message.createdAt) < started
          )
            continue;
          indexMessage(environmentId, shell.projectId, message, message.id, message.createdAt, {
            transcriber: destination.transcriber,
            grantId: destination.grantId,
            captionGrant,
            context: {
              clientSettings: destination.clientSettings,
              projectWords: resolveProjectSettings(settings, shell.projectId).settings
                .speechProjectCustomWords,
              projectName: null,
            },
          });
        }
      });
    }
  }, [shells, environmentId, active, destination, read, settings]);
  return null;
}
