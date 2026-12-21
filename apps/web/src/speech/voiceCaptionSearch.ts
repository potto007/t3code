import type {
  EnvironmentThreadSearchMatch,
  ThreadSearchScope,
} from "@t3tools/client-runtime/state/thread-search";
import type {
  EnvironmentId,
  OrchestrationV2SearchThreadResult,
  OrchestrationV2SearchThreadInput,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { messageMatcher, messageSearchTokens } from "@t3tools/shared/paletteSearch";
import { findThreadSearchOccurrences } from "@t3tools/shared/threadSearch";
import type { IndexedCaption } from "./voiceCaptionIndex";

type Captions = ReadonlyMap<string, string | IndexedCaption>;
type Match = EnvironmentThreadSearchMatch & { readonly localCaption?: true };

export function withCaptionMatches(
  matches: readonly EnvironmentThreadSearchMatch[],
  captions: Captions,
  query: string,
  environments: readonly EnvironmentId[],
  scope: ThreadSearchScope,
): readonly Match[] {
  if (!query || scope.titlesOnly || !captions.size || !messageSearchTokens(query).long.length)
    return matches;
  const score = messageMatcher(query);
  const key = (hit: Pick<Match, "threadId" | "environmentId">) =>
    JSON.stringify([hit.environmentId, hit.threadId]);
  const byThread = new Map<string, Match>(matches.map((hit) => [key(hit), hit]));
  for (const caption of captions.values()) {
    if (typeof caption === "string" || !environments.includes(caption.environmentId)) continue;
    const { environmentId, threadId, projectId, messageId, createdAt, text } = caption;
    if (
      scope.projectIdsByEnvironment &&
      !scope.projectIdsByEnvironment[environmentId]?.includes(projectId)
    )
      continue;
    const result = score(text);
    if (!result) continue;
    const id = key(caption);
    const previous = byThread.get(id);
    const hits = previous ? (previous.hits ?? 1) + 1 : 1;
    if (
      previous &&
      ((previous.quality ?? 0) > result.quality ||
        (previous.quality === result.quality && (previous.messageCreatedAt ?? "") >= createdAt))
    ) {
      byThread.set(id, { ...previous, hits });
      continue;
    }
    const lead = text.slice(Math.max(0, result.offset - 12), result.offset);
    const boundary = lead.search(/\s/);
    const start =
      result.offset <= 12
        ? 0
        : boundary < 0
          ? result.offset
          : result.offset - lead.length + boundary + 1;
    byThread.set(id, {
      environmentId,
      threadId,
      projectId,
      messageId,
      messageCreatedAt: createdAt,
      snippet: (start ? "…" : "") + text.slice(start, start + 239).replace(/\s+/g, " "),
      source: "user",
      quality: result.quality,
      hits,
      localCaption: true,
    });
  }
  return [...byThread.values()];
}

type Find = OrchestrationV2SearchThreadResult;
type Entry = NonNullable<Find["navigation"]>[number];

export function captionFindEntries(
  captions: Captions,
  thread: ScopedThreadRef | null,
  query: string,
) {
  const entries = new Map<string, Entry>();
  if (!query || !thread) return entries;
  const rows = [...captions.values()]
    .filter(
      (row): row is IndexedCaption =>
        typeof row !== "string" &&
        row.environmentId === thread.environmentId &&
        row.threadId === thread.threadId,
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  let startIndex = 0;
  for (const row of rows) {
    const count = findThreadSearchOccurrences(row.text.replace(/\r?\n/g, " "), query).length;
    if (!count) continue;
    const existing = entries.get(row.messageId);
    entries.set(row.messageId, {
      entryId: row.messageId,
      runId: row.runId,
      startIndex: existing?.startIndex ?? startIndex,
      count: (existing?.count ?? 0) + count,
    });
    startIndex += count;
  }
  return entries;
}

// The server returns only a window of navigation entries. Append device hits so its indices
// remain usable when stepping outside that window.
export function includeCaptionFind(
  data: Find | null,
  entries: ReadonlyMap<string, Entry>,
  start: OrchestrationV2SearchThreadInput["start"],
  offset: number,
): Find | null {
  if (!data || !entries.size || data.complete === false) return data;
  const local = [...entries.values()].map((entry) => ({
    ...entry,
    startIndex: data.totalMatches + entry.startIndex,
  }));
  const last = local[local.length - 1]!;
  const totalMatches = last.startIndex + last.count;
  const target = start && entries.get(start.entryId);
  const activeIndex =
    target && start && start.occurrence < target.count
      ? (((data.totalMatches + target.startIndex + start.occurrence + offset) % totalMatches) +
          totalMatches) %
        totalMatches
      : data.activeIndex;
  const selected = local.find(
    (entry) => activeIndex >= entry.startIndex && activeIndex < entry.startIndex + entry.count,
  );
  return {
    ...data,
    totalMatches,
    activeIndex,
    navigation: [...(data.navigation ?? []), ...local],
    match: selected
      ? {
          entryId: selected.entryId,
          runId: selected.runId,
          occurrence: activeIndex - selected.startIndex,
        }
      : data.match,
  };
}
