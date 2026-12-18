import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { readVoiceCaption } from "../../speech/voiceCaptions";
import { Button } from "../ui/button";
import { MessageCopyButton } from "./MessageCopyButton";

export function VoiceCaption({ captionKey }: { captionKey: string }) {
  const [caption, setCaption] = useState<{ key: string; text: string } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolve the pending transcription or its IndexedDB entry for this recording
  useEffect(() => {
    let active = true;
    void readVoiceCaption(captionKey).then((text) => {
      if (active && text) setCaption({ key: captionKey, text });
    });
    return () => {
      active = false;
    };
  }, [captionKey]);

  if (caption?.key !== captionKey) return null;
  return <CaptionText key={captionKey} text={caption.text} />;
}

function CaptionText({ text }: { text: string }) {
  const gt = useGT();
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
      <div className="min-w-0 flex-1">
        <p
          ref={paragraph}
          dir="auto"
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
