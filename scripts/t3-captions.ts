#!/usr/bin/env node
import {
  extractFile,
  extractAll,
  getRawHeader,
  createPackageWithOptions,
  uncache,
} from "@electron/asar";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { checkCaptionSources, pickAgent, repairCaptionConflicts } from "./lib/caption-repair.ts";

// Pin both ends so later changes on the fork cannot leak into the Nightly patch.
const base = "e6cb4d2b65827c6501f672e31905e6acb7667c6a";
const captions = "75d70e1d17727f6981ef203a7931aebad55423ac";
const legacyBase = "12f54fd6c27099a04593a663bbb7c38ca9204b78";
const legacyCaptions = "afa968c6d5aad3aaa497d395efe8ab18dbf69cd7";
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
    if (nightly.test(version)) return { version, archive };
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

const patchPaths = (mobile: boolean) => [
  "apps/web/src",
  "packages/client-runtime/src",
  "packages/contracts/src",
  ...(mobile ? ["apps/server/src"] : []),
];

const writeCaptionPatch = Effect.fn("captions.writePatch")(function* (
  stage: string,
  version: string,
  mobile: boolean,
) {
  const repo = (yield* Path.Path).resolve(import.meta.dirname, "..");
  const paths = patchPaths(mobile);
  const patch = (yield* Path.Path).join(stage, "captions.patch");
  const build = Number(version.split(".").at(-1));
  // The speech hook changed in 6444. The composer started saving unsent recordings in 6465.
  const legacy = build < 6444;
  const oldComposer = !legacy && build < 6465;
  const composer = "apps/web/src/components/chat/ChatComposer.tsx";
  const diff = (from: string, to: string, files: string[], output: string) =>
    run(
      repo,
      "git",
      [
        "diff",
        "--full-index",
        "--no-ext-diff",
        "--no-textconv",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--output=" + output,
        from,
        to,
        "--",
        ...files,
      ],
      "Missing captions history. Use a full clone or run git fetch --unshallow.",
    );
  yield* diff(
    legacy ? legacyBase : base,
    legacy ? legacyCaptions : captions,
    [...paths, ":!*.test.ts", ":!*.test.tsx", ...(oldComposer ? [":!" + composer] : [])],
    patch,
  );
  const patches = [patch];
  if (oldComposer) {
    yield* diff(legacyBase, legacyCaptions, [composer], patch + ".composer");
    patches.push(patch + ".composer");
  }
  return patches;
});

export const applyCaptionPatch = Effect.fn("captions.applyPatch")(function* (
  stage: string,
  version: string,
  mobile: boolean,
  patches: string[],
  choose: ReturnType<typeof pickAgent>,
) {
  const repo = (yield* Path.Path).resolve(import.meta.dirname, "..");
  const paths = patchPaths(mobile);
  const failure =
    "The captions patch needs updating for " + version + ". Your existing build was left in place.";
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const probe = yield* resolveSpawnCommand("git", ["apply", "--check", ...patches]);
  const check = yield* spawner.exitCode(
    ChildProcess.make(probe.command, probe.args, {
      cwd: stage,
      shell: probe.shell,
      stderr: "ignore",
    }),
  );
  if (Number(check) === 0) return yield* run(stage, "git", ["apply", ...patches], failure);

  yield* Console.log("Nightly source changed. Trying a three-way merge in the temporary build.");
  const fs = yield* FileSystem.FileSystem;
  const scratch = yield* fs.makeTempDirectoryScoped({ directory: stage });
  yield* run(
    stage,
    "git",
    ["clone", "--quiet", "--shared", "--no-checkout", "--no-tags", repo, scratch],
    failure,
  );
  const index = [
    "--git-dir=" + (yield* Path.Path).join(scratch, ".git"),
    "--work-tree=.",
    "-c",
    "core.autocrlf=false",
  ];
  yield* run(stage, "git", [...index, "add", "-f", "--", ...paths], failure);
  const merge = yield* resolveSpawnCommand("git", [
    ...index,
    "-c",
    "merge.conflictStyle=diff3",
    "apply",
    "--3way",
    "--quiet",
    ...patches,
  ]);
  const status = Number(
    yield* spawner.exitCode(
      ChildProcess.make(merge.command, merge.args, {
        cwd: stage,
        shell: merge.shell,
        stderr: "inherit",
      }),
    ),
  );
  if (status === 0) return;
  if (status !== 1) return yield* new CaptionBuildError({ message: failure });
  const unmerged = yield* resolveSpawnCommand("git", [
    ...index,
    "diff",
    "--name-only",
    "--diff-filter=U",
    "-z",
  ]);
  const names = yield* spawner.string(
    ChildProcess.make(unmerged.command, unmerged.args, { cwd: stage, shell: unmerged.shell }),
  );
  const files = names.split("\0").filter(Boolean);
  if (
    !files.length ||
    files.some((name) => name.includes("..") || !paths.some((root) => name.startsWith(root + "/")))
  )
    return yield* new CaptionBuildError({ message: failure });
  yield* repairCaptionConflicts(stage, version, files, choose);
  yield* run(stage, "git", [...index, "add", "--", ...files], failure);
  yield* run(stage, "git", [...index, "diff", "--cached", "--check", "--", ...files], failure);
});

// Ubuntu's Nightly AppArmor profile applies only to the installed executable.
// Copying chrome-sandbox into a user-owned build also loses its root ownership.
const ensureMobileSandbox = Effect.fn("captions.ensureMobileSandbox")(function* (
  app: string,
  archive: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const target = path.join(app, "chrome-sandbox");
  for (const candidate of [
    path.resolve(archive, "../../chrome-sandbox"),
    "/usr/lib/chromium/chrome-sandbox",
    "/usr/lib/chromium-browser/chrome-sandbox",
    "/opt/google/chrome/chrome-sandbox",
  ]) {
    const info = yield* fs.stat(candidate).pipe(Effect.option);
    if (
      Option.isNone(info) ||
      info.value.type !== "File" ||
      !Option.contains(info.value.uid, 0) ||
      (info.value.mode & 0o7777) !== 0o4755
    )
      continue;
    if (Option.contains(yield* fs.readLink(target).pipe(Effect.option), candidate)) return;
    const scratch = yield* fs.makeTempDirectoryScoped({ directory: path.dirname(app) });
    const link = path.join(scratch, "chrome-sandbox");
    yield* fs.symlink(candidate, link);
    yield* fs.rename(link, target);
    return;
  }
  const restricted = yield* fs
    .readFileString("/proc/sys/kernel/apparmor_restrict_unprivileged_userns")
    .pipe(Effect.option);
  if (Option.isSome(restricted) && restricted.value.trim() === "1")
    yield* Console.warn(
      "AppArmor restricts user namespaces and no system Chromium sandbox helper was found. " +
        "The phone build may fail to open. See docs/user/install-voice-captions.md.",
    );
});

const buildMobileHost = Effect.fn("captions.buildMobileHost")(function* (
  stage: string,
  archive: string,
  version: string,
) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  const node = yield* HostProcess.ExecutablePath;
  const server = path.join(stage, "apps/server");
  const app = path.join(stage, "mobile");
  const unpacked = path.join(stage, "unpacked");
  const bundled = path.join(app, "resources/app.asar");
  const serverDist = path.join(unpacked, "apps/server/dist");
  yield* run(server, node, ["node_modules/vite-plus/bin/vp", "pack"], "Server build failed.", {
    APP_VERSION: version,
  });
  const resources = path.dirname(archive);
  const install = path.dirname(resources);
  for (const [dir, target, skip] of [
    [install, app, ["resources", "chrome-sandbox"]],
    [
      resources,
      path.join(app, "resources"),
      ["app.asar", "app.asar.unpacked", "server-compile-cache"],
    ],
  ] as const) {
    yield* fs.makeDirectory(target);
    const paths = (yield* fs.readDirectory(dir))
      .filter((name) => !skip.some((item) => name === item))
      .map((name) => path.join(dir, name));
    yield* run(
      stage,
      "cp",
      ["-R", "--reflink=auto", "--", ...paths, target],
      "Could not copy the installed Nightly.",
    );
  }
  const failure = (cause: unknown) =>
    new CaptionBuildError({ message: "Could not package the mobile host.", cause });
  const native = yield* Effect.try({
    try: () => {
      const directories: string[] = [];
      const walk = (entry: ReturnType<typeof getRawHeader>["header"], root: string) => {
        for (const [name, child] of Object.entries(entry.files)) {
          const file = path.join(root, name);
          if ("unpacked" in child && child.unpacked) directories.push(file);
          else if ("files" in child) walk(child, file);
        }
      };
      walk(getRawHeader(archive).header, "");
      extractAll(archive, unpacked);
      return directories;
    },
    catch: failure,
  });
  if (!native.length || native.some((name) => !/^node_modules\/[a-zA-Z0-9.@_/-]+$/.test(name)))
    return yield* new CaptionBuildError({ message: "Unexpected native modules in Nightly." });
  yield* fs.remove(serverDist, { recursive: true });
  yield* fs.rename(path.join(server, "dist"), serverDist);
  yield* fs.rename(path.join(stage, "apps/web/dist"), path.join(serverDist, "client"));
  yield* Effect.tryPromise({
    try: () =>
      createPackageWithOptions(unpacked, bundled, {
        unpackDir: native.length === 1 ? native.join("") : "{" + native.join(",") + "}",
      }),
    catch: failure,
  });
  yield* ensureMobileSandbox(app, archive);
  yield* run(
    app,
    path.join(app, "t3code"),
    [path.join(bundled, "apps/server/dist/bin.mjs"), "--version"],
    "Packaged server did not start.",
    { ELECTRON_RUN_AS_NODE: "1", T3CODE_HOME: path.join(stage, "verify-home") },
  );
  yield* fs.writeFileString(
    path.join(app, "start"),
    '#!/bin/sh\nexport T3CODE_MOBILE_CAPTIONS=1\nexec "$(dirname "$0")/t3code" "$@"\n',
    { mode: 0o755 },
  );
  return app;
});

export const buildCaptions = Effect.fn("captions.build")(function* (options: {
  nightly: string;
  rebuild: boolean;
  mobile?: boolean;
}) {
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  if (options.mobile && ((yield* HostProcess.Platform) !== "linux" || options.nightly))
    return yield* new CaptionBuildError({
      message: "--mobile requires an installed Linux Nightly. Omit --nightly.",
    });
  const installed = options.nightly ? undefined : yield* installedVersion();
  const version = installed?.version ?? options.nightly;
  if (!nightly.test(version))
    return yield* new CaptionBuildError({
      message: "Expected an exact Nightly version like 0.1.17-nightly.20261218.6418.",
    });
  const root = path.join(yield* HostProcess.HomeDirectory, ".t3-captions");
  const target = path.join(root, options.mobile ? "mobile" : "frontend");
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
      (yield* fs.exists(path.join(target, options.mobile ? "start" : "index.html")))
    ) {
      if (options.mobile && installed) yield* ensureMobileSandbox(target, installed.archive);
      return target;
    }
  }
  const previous = path.join(root, options.mobile ? "previous-mobile" : "previous");
  if (yield* fs.exists(previous))
    return yield* new CaptionBuildError({
      message: "Check the previous build at " + previous + " before rebuilding.",
    });
  const stage = yield* fs.makeTempDirectoryScoped({ directory: root, prefix: "build-" });
  yield* Console.log(
    (options.mobile
      ? "Preparing desktop and server for Nightly "
      : "Preparing captions UI for Nightly ") + version,
  );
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
  const choose = yield* Effect.cached(pickAgent());
  const mobile = options.mobile === true;
  const patches = yield* writeCaptionPatch(stage, version, mobile);
  yield* applyCaptionPatch(stage, version, mobile, patches, choose).pipe(Effect.scoped);
  yield* run(
    stage,
    "vp",
    ["install", "--frozen-lockfile", "--ignore-scripts", "--prefer-offline"],
    "Dependency installation failed.",
  );
  yield* checkCaptionSources(stage, patches, choose);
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
  const dist =
    options.mobile && installed
      ? yield* buildMobileHost(stage, installed.archive, version)
      : path.join(web, "dist");
  if (!options.nightly && (yield* installedVersion()).version !== version)
    return yield* new CaptionBuildError({
      message: "Nightly changed during the build. Run vp run t3-captions again.",
    });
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
    mobile: Flag.Boolean("mobile").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Build a separate Linux Nightly with captions for paired phones."),
    ),
    rebuild: Flag.Boolean("rebuild").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Rebuild even if this version is already installed."),
    ),
  },
  (options) =>
    buildCaptions(options).pipe(
      Effect.scoped,
      Effect.flatMap((folder) =>
        Console.log(
          options.mobile
            ? "Quit Nightly completely, then run:\n" + folder + "/start"
            : "In View > Use Custom Frontend, select:\n" + folder,
        ),
      ),
      Effect.catchTags({
        CaptionRepairError: (error) =>
          Console.error(error.message).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                process.exitCode = 1;
              }),
            ),
          ),
      }),
    ),
);

if (import.meta.main)
  Command.run(cli, { version: "1.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
