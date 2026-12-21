import { getEnvironmentSpeechStatus } from "@t3tools/client-runtime/voice-input";
import type { SpeechModelId } from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { create } from "zustand";

import { usePrimarySettings } from "../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../state/environments";
import { orchestrationEnvironment } from "../state/orchestration";
import { useAtomCommand } from "../state/use-atom-command";
import { runEnvironmentSpeech } from "./runEnvironmentSpeech";
import { messageRecordings, useCaptionDestination } from "./useThreadVoiceCaptions";
import { indexRecording } from "./voiceCaptions";
import { bindAudioGrant, readCaptionGrant } from "./voiceConsent";

const counts = { done: 0, total: 0, saved: 0, skipped: 0, failed: 0 };
const useHistory = create<
  typeof counts & {
    phase: "idle" | "running" | "finished" | "stopped" | "error";
    controller: AbortController | null;
  }
>(() => ({ ...counts, phase: "idle", controller: null }));

export function useCaptionHistory(modelId: SpeechModelId | undefined) {
  const environmentId = usePrimaryEnvironmentId();
  const destination = useCaptionDestination(environmentId);
  const settings = usePrimarySettings();
  const threads = useAtomCommand(orchestrationEnvironment.captionThreads);
  const page = useAtomCommand(orchestrationEnvironment.captionPage);
  const progress = useHistory();
  const available =
    environmentId && destination && (destination.transcriber === "apple" || modelId);

  async function start(replace: boolean) {
    const captionGrant = readCaptionGrant();
    if (
      !available ||
      !environmentId ||
      !destination ||
      !captionGrant ||
      useHistory.getState().controller
    )
      return;
    const { transcriber, clientSettings, grantId } = destination;
    const controller = new AbortController();
    const { signal } = controller;
    const hasGrant = bindAudioGrant(grantId);
    const stopped = () => signal.aborted || !hasGrant() || readCaptionGrant() !== captionGrant;
    const checkModel = async () => {
      if (transcriber === "apple" || stopped()) return;
      const status = await runEnvironmentSpeech(getEnvironmentSpeechStatus(transcriber), {
        signal,
      });
      if (!status.supported || status.modelId !== modelId) controller.abort();
    };
    const run = { signal, replace, checkModel };
    const tally = { ...counts };
    useHistory.setState({ ...counts, controller, phase: "running" });
    const scan = async () => {
      const list = await threads({ environmentId, input: {} }, { signal });
      if (list._tag !== "Success" || !list.value) return;
      tally.total = list.value.size;
      useHistory.setState(tally);
      const seen = new Set<string>();
      for (const [threadId, projectId] of list.value) {
        const projectWords = resolveProjectSettings(settings, projectId).settings
          .speechProjectCustomWords;
        const job = {
          transcriber,
          grantId,
          captionGrant,
          context: { clientSettings, projectWords, projectName: null },
        };
        let cursor: string | null = null;
        do {
          if (stopped()) return;
          const result = await page({ environmentId, input: { threadId, cursor } }, { signal });
          if (stopped()) return;
          if (result._tag !== "Success" || (cursor !== null && result.value.cursor === cursor)) {
            tally.failed++;
            break;
          }
          for (const item of result.value.items) {
            const rows = messageRecordings(
              environmentId,
              projectId,
              item,
              item.messageId,
              item.startedAt ?? item.updatedAt,
              signal,
            );
            for (const { location, readSamples } of rows) {
              if (stopped()) return;
              if (seen.has(location.recordingId)) continue;
              seen.add(location.recordingId);
              const outcome = await indexRecording(location, job, readSamples, run);
              if (stopped()) return;
              tally[outcome]++;
              useHistory.setState({ ...tally });
            }
          }
          cursor = result.value.cursor;
        } while (cursor);
        tally.done++;
        useHistory.setState({ ...tally });
      }
      return true;
    };
    const finished = await scan().catch(() => false);
    useHistory.setState({
      controller: null,
      phase: stopped() ? "stopped" : finished ? "finished" : "error",
    });
  }
  return { available: Boolean(available), progress, start };
}
