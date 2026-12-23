import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { applyCaptionEdits, captionDiagnostics, planCaptionRepair } from "./lib/caption-repair.ts";

const chat = "apps/web/src/components/ChatView.tsx";
const server = "apps/server/src/orchestration-v2/MobileVoiceCaptions.ts";
const upstream = `import { resolveThreadOrigin } from "@t3tools/client-runtime/thread-origin";
import { useThreadTitle } from "../state/threadTitles";
`;
const captions = 'import { useThreadVoiceCaptions } from "../speech/useThreadVoiceCaptions";\n';
const conflict = [
  "<<<<<<< ours",
  upstream + "||||||| base",
  "=======",
  captions + ">>>>>>> theirs",
  "",
].join("\n");

describe("Nightly 6640 captions repair", () => {
  it("keeps both independent additions in the selected order and preserves surrounding lines", () => {
    const plan = planCaptionRepair([{ name: chat, source: "start\n" + conflict + "end\n" }]);
    assert.deepStrictEqual(plan.resolve('{"resolutions":["nightly-first"]}'), [
      { name: chat, source: "start\n" + upstream + captions + "end\n" },
    ]);
    assert.deepStrictEqual(plan.resolve('{"resolutions":["captions-first"]}'), [
      { name: chat, source: "start\n" + captions + upstream + "end\n" },
    ]);
  });

  it("rejects missing, partial and one-sided merges", () => {
    assert.throws(() => planCaptionRepair([{ name: chat, source: conflict + "<<<<<<< ours\n" }]));
    const plan = planCaptionRepair([{ name: chat, source: conflict }]);
    for (const reply of ["", "{}", '{"resolutions":[]}', '{"resolutions":["just one side"]}'])
      assert.throws(() => plan.resolve(reply));
  });

  it.live("repairs only the moved import flagged by the source check, even with stderr last", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stage = yield* fs.makeTempDirectoryScoped();
      const file = path.join(stage, server);
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      const before = "../utils/graphemePrefix.ts";
      const after = "@t3tools/shared/graphemes";
      const source = (module: string) => `import { graphemePrefix } from "${module}";\n`;
      yield* fs.writeFileString(file, source(before));
      const { affected } = captionDiagnostics(
        `vp check ${chat} ${server}\nx typescript(TS2307): Cannot find module '${before}'\n    ,-[${server}:25:32]\nerror: Lint or type issues found`,
        [chat, server],
      );
      assert.deepStrictEqual(affected, [server]);
      const edit = (name: string, match: string, replacement: string) =>
        applyCaptionEdits(
          stage,
          affected,
          `{"edits":[{"file":"${name}","before":"${match}","after":"${replacement}"}]}`,
        );
      yield* Effect.flip(edit(chat, before, after));
      yield* Effect.flip(edit(server, "missing", after));
      yield* Effect.flip(edit(server, before, "// @ts-ignore"));
      assert.equal(yield* fs.readFileString(file), source(before));
      yield* edit(server, before, after);
      assert.equal(yield* fs.readFileString(file), source(after));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
