#!/usr/bin/env node
import { extractFile, uncache } from "@electron/asar";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

// Pin both ends so later changes on the fork cannot leak into the Nightly patch.
const base = "12f54fd6c27099a04593a663bbb7c38ca9204b78";
const captions = "7e3826359d49c770c3c6cb5dc2cebec64b063d9c";
const nightly = /^\d+\.\d+\.\d+-nightly\.\d{8}\.\d+$/;

const decodeManifest = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String })),
);

class CaptionBuildError extends Schema.TaggedError<CaptionBuildError>()("CaptionBuildError", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {}

const installedVersion = Effect.fn("captions.installedVersion")(function* () {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const env = yield* HostProcess.Environment;
  const platform = yield* HostProcess.Platform;
  const name = "T3 Code (Nightly)";
  const locations =
    platform === "darwin"
      ? ["/Applications", path.join(home, "Applications")].map((root) =>
          path.join(root, name + ".app", "Contents", "Resources"),
        )
      : platform === "win32"
        ? [
            path.join(env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "Programs"),
            env.ProgramFiles ?? "C:\\Program Files",
          ].flatMap((root) =>
            [name, "t3code"].map((folder) => path.join(root, folder, "resources")),
          )
        : ["/opt/" + name + "/resources", "/opt/t3code-nightly/resources"];
  const fs = yield* FileSystem.FileSystem;
  for (const location of locations) {
    const archive = path.join(location, "app.asar");
    if (!(yield* fs.exists(archive))) continue;
    const readError = (cause: unknown) =>
      new CaptionBuildError({
        message: `Could not read ${archive}. Pass --nightly with the version from About T3 Code.`,
        cause,
      });
    const manifest = yield* Effect.try({
      try: () => {
        uncache(archive);
        return extractFile(archive, "package.json").toString();
      },
      catch: readError,
    });
    const { version } = yield* decodeManifest(manifest).pipe(Effect.mapError(readError));
    if (nightly.test(version)) return version;
  }
  return yield* new CaptionBuildError({
    message: "Nightly was not found. Pass --nightly with the exact version from About T3 Code.",
  });
});

const run = Effect.fn("captions.run")(function* (
  cwd: string,
  bin: string,
  args: string[],
  message: string,
  env: Record<string, string> = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const cmd = yield* resolveSpawnCommand(bin, args);
  const exit = yield* spawner.exitCode(
    ChildProcess.make(cmd.command, cmd.args, {
      cwd,
      shell: cmd.shell,
      stdout: "inherit",
      stderr: "inherit",
      extendEnv: true,
      env,
    }),
  );
  if (Number(exit) !== 0) return yield* new CaptionBuildError({ message });
});

export const buildCaptions = Effect.fn("captions.build")(function* (options: {
  nightly: string;
  rebuild: boolean;
}) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const repo = path.resolve(import.meta.dirname, "..");
  const version = options.nightly || (yield* installedVersion());
  if (!nightly.test(version))
    return yield* new CaptionBuildError({
      message: "Expected an exact Nightly version like 0.1.17-nightly.20261218.6418.",
    });
  const root = path.join(yield* HostProcess.HomeDirectory, ".t3-captions");
  const target = path.join(root, "frontend");
  const stamp = ".captions-build";
  const key = `${version} ${captions}`;
  yield* fs.makeDirectory(root, { recursive: true, mode: 0o700 });
  const lock = path.join(root, "build.lock");
  yield* Effect.acquireRelease(
    fs.makeDirectory(lock).pipe(
      Effect.mapError((error) =>
        error.reason._tag === "AlreadyExists"
          ? new CaptionBuildError({
              message:
                "A build is already running. If it was killed, remove the stale lock at " + lock,
            })
          : error,
      ),
    ),
    () => fs.remove(lock, { recursive: true }).pipe(Effect.orDie),
  );
  const replacing = yield* fs.exists(target);
  if (replacing) {
    const marker = path.join(target, stamp);
    if ((yield* fs.lstat(target)).type !== "Directory" || !(yield* fs.exists(marker)))
      return yield* new CaptionBuildError({
        message: "Refusing to replace an unrecognized folder at " + target,
      });
    if (
      !options.rebuild &&
      (yield* fs.readFileString(marker)) === key &&
      (yield* fs.exists(path.join(target, "index.html")))
    )
      return target;
  }
  const previous = path.join(root, "previous");
  if (yield* fs.exists(previous))
    return yield* new CaptionBuildError({
      message: "Check the previous frontend at " + previous + " before rebuilding.",
    });
  const stage = yield* fs.makeTempDirectoryScoped({ directory: root, prefix: "build-" });
  const patch = path.join(stage, "captions.patch");
  yield* run(
    repo,
    "git",
    [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--output=" + patch,
      base,
      captions,
      "--",
      "apps/web/src",
      ":!*.test.ts",
      ":!*.test.tsx",
    ],
    "Missing captions history. Use a full clone or run git fetch --unshallow.",
  );
  yield* Console.log("Preparing the captions frontend for Nightly " + version);
  yield* run(
    stage,
    "curl",
    [
      "-fsSL",
      "--retry",
      "2",
      "-o",
      "release.tar.gz",
      "https://codeload.github.com/pingdotgg/t3code/tar.gz/refs/tags/v" + version,
    ],
    "Could not download the upstream tag v" + version,
  );
  yield* run(
    stage,
    "tar",
    [
      "-xzf",
      "release.tar.gz",
      "--strip-components=1",
      "--exclude=*/.repos",
      "--exclude=*/.claude",
      "--exclude=*/apps/mobile-nitro/Modules/*/lexer",
      "--exclude=*/apps/mobile-nitro/Modules/*/Vendor",
      "--exclude=*/apps/mobile-nitro/Modules/*/core",
      "--exclude=*/apps/mobile-nitro/Modules/*/ios",
      "--exclude=*/apps/mobile/modules/t3-voice-transcription/ios",
    ],
    "Could not extract Nightly source.",
  );
  yield* run(
    stage,
    "git",
    ["apply", "captions.patch"],
    "The captions patch needs updating for " +
      version +
      ". Your existing frontend was left in place.",
  );
  yield* run(
    stage,
    "vp",
    ["install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline"],
    "Dependency installation failed.",
  );
  const web = path.join(stage, "apps", "web");
  const node = yield* HostProcess.ExecutablePath;
  yield* run(web, node, ["node_modules/vite-plus/bin/vp", "build"], "Frontend build failed.", {
    APP_VERSION: version,
    VITE_HTTP_URL: "",
    VITE_WS_URL: "",
    T3CODE_BUILT_DEV: "",
    T3CODE_BUNDLED_DEV: "",
    T3CODE_WEB_SOURCEMAP: "0",
    VITE_RELEASE_CHANNEL: "nightly",
  });
  yield* run(
    web,
    node,
    ["node_modules/playwright/cli.js", "install", "chromium", "--only-shell"],
    "Could not install the Chromium test runtime.",
  );
  yield* run(web, node, ["scripts/verify-built-boot.ts"], "The new frontend did not boot.");
  if (!options.nightly && (yield* installedVersion()) !== version)
    return yield* new CaptionBuildError({
      message: "Nightly changed during the build. Run vp run t3-captions again.",
    });
  const dist = path.join(web, "dist");
  yield* fs.writeFileString(path.join(dist, stamp), key);
  yield* Effect.uninterruptible(
    Effect.gen(function* () {
      if (replacing) yield* fs.rename(target, previous);
      yield* fs
        .rename(dist, target)
        .pipe(
          Effect.onError(() =>
            replacing ? fs.rename(previous, target).pipe(Effect.orDie) : Effect.void,
          ),
        );
      if (replacing) yield* fs.remove(previous, { recursive: true });
    }),
  );
  return target;
});

const cli = Command.make(
  "t3-captions",
  {
    nightly: Flag.String("nightly").pipe(
      Flag.withDefault(""),
      Flag.withDescription("Nightly version from About T3 Code, if detection fails."),
    ),
    rebuild: Flag.Boolean("rebuild").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Rebuild even if this version is already installed."),
    ),
  },
  (options) =>
    buildCaptions(options).pipe(
      Effect.scoped,
      Effect.flatMap((folder) => Console.log("In View > Use Custom Frontend, select:\n" + folder)),
    ),
);

if (import.meta.main)
  Command.run(cli, { version: "1.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
