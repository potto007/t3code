import { EyeOffIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { useCaptionText, useVoiceCaptionLabel } from "../../speech/voiceCaptionIndex";
import { findRevealRef } from "./markdownFindContext";
import { Button } from "../ui/button";
import { MessageCopyButton } from "./MessageCopyButton";

export function VoiceCaption({ captionKey }: { captionKey: string }) {
  const text = useCaptionText(captionKey);
  return text ? <CaptionText key={captionKey} text={text} /> : null;
}

function CaptionText({ text }: { text: string }) {
  const gt = useGT();
  const label = useVoiceCaptionLabel();
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  const paragraph = useRef<HTMLParagraphElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measure wrapping as the chat pane changes width
  useEffect(() => {
    const element = paragraph.current;
    if (!element || expanded) return;
    return observeResize(element, () => setLong(element.scrollHeight > element.clientHeight));
  }, [expanded]);
  return (
    <div className="flex max-w-prose items-start gap-1 rounded-xl bg-message px-3 py-2 text-sm">
      <div
        className="min-w-0 flex-1"
        ref={findRevealRef(() => setExpanded(true))}
        data-thread-find-fold={expanded ? undefined : ""}
      >
        <div
          data-thread-find-ignore
          className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground"
        >
          <EyeOffIcon aria-hidden className="size-3.5 shrink-0" />
          {label}
        </div>
        <p
          ref={paragraph}
          dir="auto"
          data-thread-find-text="true"
          className={cn("whitespace-pre-wrap wrap-anywhere", !expanded && "line-clamp-4")}
        >
          {text}
        </p>
        {long && (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? gt`Show less` : gt`Show more`}
          </Button>
        )}
      </div>
      <MessageCopyButton text={text} label={gt`Copy transcript`} size="icon-xs" variant="ghost" />
    </div>
  );
}
