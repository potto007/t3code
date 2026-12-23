# Install voice captions with a coding agent

Paste this into your coding agent on the computer that runs T3 Code Nightly.

> Set up voice captions for my installed T3 Code Nightly from https://github.com/potto007/t3code/tree/feat/local-voice-captions. Follow docs/user/install-voice-captions.md, use the paired phone build if supported, and leave my running app open.

## Instructions for the agent

Build and verify the requested version. Work on the desktop that hosts the threads. Keep the official app and the user's data intact. Leave switching apps, trusting a custom frontend and granting transcription access to the user. Do not start another server on the user's profile.

### 1. Choose the build

- On Linux, if `/opt/T3 Code (Nightly)/resources/app.asar` or `/opt/t3code-nightly/resources/app.asar` exists, use `--mobile`. It builds the desktop UI and server for the current phone app. Anyone with access to the thread on mobile can see its captions.
- For desktop-only requests and other platforms, omit `--mobile`. This builds a custom frontend. The desktop can transcribe phone recordings, but the stock server cannot display captions on a phone. The macOS and Windows frontend builds are experimental.
- Check that Git, curl and tar are available. Use Bash or Git Bash for these commands. If Vite+ is missing, use the npm fallback below. Keep the checkout for future updates.

### 2. Get the fork

Use an existing clean checkout on `feat/local-voice-captions` from `potto007/t3code` if available. Run `git pull --ff-only` there. If the clone is shallow, run `git fetch --unshallow origin` first. The builder reads the patch from pinned commits.

Otherwise, make a new checkout in a free directory. Leave unrelated checkouts and local changes alone.

```sh
git clone -c core.longpaths=true --single-branch --branch feat/local-voice-captions --sparse https://github.com/potto007/t3code.git t3code-captions
cd t3code-captions
git sparse-checkout set apps docs/user evals infra oxlint-plugin-t3code packages patches scripts
```

### 3. Build

Run one of the following pairs from the checkout. For frontend only, remove `--mobile` from the second command.

```sh
vp i --frozen-lockfile --ignore-scripts
vp run t3-captions --mobile
```

With npm and no Vite+, use the pinned Node and pnpm versions. This uses the checkout's Vite+ without installing global tools.

```sh
npx --yes --package=node@26.14.0 --package=pnpm@12.26.0 -- pnpm install --frozen-lockfile --ignore-scripts
npx --yes --package=node@26.14.0 --package=pnpm@12.26.0 -- pnpm run t3-captions --mobile
```

The builder detects the installed version, fetches the matching upstream tag, applies the captions changes, checks the patched sources and verifies the production UI in Chromium. The mobile build also starts the packaged server with `--version`. If frontend detection fails, use `--nightly <exact-version>` from **About T3 Code**. The mobile build requires a detected installation.

Run the build in an interactive terminal. If a patch conflict or source error triggers the [repair prompt](./custom-frontends.md#if-nightly-changes-break-the-patch), use the user's choice of **1** for Claude Code or **2** for Codex. The selected provider can read Nightly source and diagnostics. If the user declines, enter **q**. On failure, report the version and remaining errors. Keep the working build in place.

### 4. Verify and hand off

Check that the build exited successfully. Read `.captions-build` in the output directory for the Nightly version and patch commit. Give the user only the steps for their build.

- **Linux sandbox check**. On Ubuntu the official Nightly's AppArmor profile can let a test inside T3 Code pass even when a launch from the dock fails. The builder links a root-owned sandbox helper from Nightly, Chromium or Chrome when available. If it warns about AppArmor, check for a system Chromium sandbox package and rerun the mobile build once the helper is installed. This also repairs cached builds. Keep the sandbox enabled. Verify startup from a normal desktop session using an isolated profile before reporting that the launcher works.
- **Paired phone**. Check that `~/.t3-captions/mobile/start` is executable. If a custom frontend is active, have the user choose **View → Restore Bundled Frontend** first. Save drafts and quit Nightly, including the tray. Launch `~/.t3-captions/mobile/start`. Keep it running. The existing paired phone app connects to the same desktop profile.
- **Frontend only**. Verify `~/.t3-captions/frontend/index.html`. Give the absolute directory from the command output for **View → Use Custom Frontend…**. The user should review the code before choosing **Trust and Use**.
- In **Settings → Voice**, select a local dictation model, download it if needed and enable **Transcribe raw audio locally**. Send a raw recording with a distinctive word such as “orchard”. Check **Transcript (Excluded from Context)** under the player and search for the word. With the phone build, do this from the paired phone. Report which checks you actually ran.

For updates, quit the patched desktop before rebuilding, update the official Nightly and repeat from step 2. To revert, exit the patched app and open the official Nightly. For a custom frontend, choose **View → Restore Bundled Frontend**. Both options leave existing captions in the desktop profile.
