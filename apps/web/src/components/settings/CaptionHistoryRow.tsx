import type { EnvironmentSpeechStatus } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useCaptionHistory } from "../../speech/useCaptionHistory";
import { APPLE_SPEECH_LABEL } from "../../speech/useEnvironmentSpeechInput";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function CaptionHistoryRow({
  model,
  apple,
}: {
  model: Extract<EnvironmentSpeechStatus, { supported: true }> | null;
  apple: boolean;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const [open, setOpen] = useState(false);
  const [replace, setReplace] = useState(false);
  const { available, progress, start } = useCaptionHistory(
    model?.state === "missing-model" ? undefined : model?.modelId,
  );
  const { phase, done, total, saved, skipped, failed, controller } = progress;
  const name = apple ? APPLE_SPEECH_LABEL : model?.model;
  const summary = gt`${{ saved }} saved · ${{ skipped }} skipped · ${{ failed }} failed`;
  const title = setting("voice-caption-history");
  return (
    <>
      <SettingsRow
        {...title}
        devicePreference
        description={
          <span role="status">
            {phase === "running"
              ? gt`Checking threads (${{ done }}/${{ total }})`
              : phase === "stopped"
                ? gt`Transcription stopped`
                : phase === "error"
                  ? gt`Could not load recording history. Try again.`
                  : phase === "finished"
                    ? gt`Scan complete`
                    : available && name
                      ? gt`Use ${{ name }} in active and archived threads on this device.`
                      : gt`Choose a dictation model on this device to caption raw audio.`}
            {phase !== "idle" && phase !== "error" && (
              <span className="block tabular-nums">{summary}</span>
            )}
          </span>
        }
        control={
          controller ? (
            <Button variant="outline" size="sm" onClick={() => controller.abort()}>
              <T>Cancel</T>
            </Button>
          ) : (
            <Button
              variant="outline"
              size="sm"
              disabled={!available}
              onClick={() => {
                setReplace(false);
                setOpen(true);
              }}
            >
              <T>Transcribe…</T>
            </Button>
          )
        }
      />
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>{title.title}</DialogTitle>
            <DialogDescription>
              {gt`Use ${{ name: name ?? "" }} in active and archived threads on this device.`}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5 px-6 pb-6">
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <Checkbox checked={replace} onCheckedChange={setReplace} />
              <T>Replace existing captions</T>
            </label>
            <p className="ps-6 text-sm text-muted-foreground">
              {replace
                ? gt`Each successful transcription replaces the old caption. Canceling keeps completed changes.`
                : gt`Only recordings without captions will be transcribed.`}
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              <T>Cancel</T>
            </Button>
            <Button
              disabled={!available || !!controller}
              onClick={() => {
                setOpen(false);
                void start(replace);
              }}
            >
              {replace ? gt`Transcribe all` : gt`Transcribe missing`}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}
