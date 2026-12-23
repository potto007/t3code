# Custom frontends on desktop

Try an agent’s UI changes in your everyday T3 Code window, or use a build of your own fork. Switching frontends reloads the window. Your servers and running agents keep working, and the desktop app keeps its connections and preferences. Save any unsent work first.

> **Only use code you trust.** A custom frontend runs with your desktop permissions. It can read conversations, access connected environments and run commands. That includes changes made later by agents and other contributors. Use custom frontends at your own risk. See the [limits on T3 Tools’ liability](https://t3.codes/terms-of-service#liability).

## Try local captions in this fork

For help from a coding agent, use the [one-line setup prompt](./install-voice-captions.md). To read and search captions on your phone, skip the frontend-only build below and follow [the Linux host instructions](#read-and-search-captions-on-a-paired-phone).

This unofficial frontend adds [local transcripts for sent voice messages](./voice-input.md) to T3 Code Nightly. It leaves the installed app, server and updater in place. The build has been tested on Linux. macOS and Windows support is experimental.

Install [Vite+](https://viteplus.dev/guide/) and Git. The build also uses curl, tar and a headless Chromium download. On Windows, use a short checkout path. From a terminal, run the following once.

```sh
git clone -c core.longpaths=true --single-branch --branch feat/local-voice-captions https://github.com/potto007/t3code.git t3code-captions
cd t3code-captions
vp i --frozen-lockfile --ignore-scripts
vp run t3-captions
```

The command reads the Nightly version from a standard desktop installation, downloads the matching upstream release source, applies the captions patch and checks that the built UI starts. If detection fails, copy the exact version from **About T3 Code** and use `vp run t3-captions --nightly 0.1.17-nightly.20261218.6418`, replacing the example version with yours.

Save your draft. Open **View → Use Custom Frontend…**, paste the printed folder path and choose **Trust and Use** if you trust the code. Under **Settings → Voice**, select a local dictation model, then enable **Raw audio** and **Transcribe raw audio locally**. You can search the captions on this device, including captions for recordings sent from your phone.

After each Nightly update, run `vp run t3-captions` again from the checkout. Keep the same folder selected. No dev server or scheduled job is needed. Use `--rebuild` to force a fresh build of the same version. Choose **View → Restore Bundled Frontend** to use the stock UI.

### If Nightly changes break the patch

Both builds try Git first. If conflicts remain or the patched files fail a source check, the terminal offers **1** for Claude Code, **2** for Codex, or **q** to cancel. Choose an installed CLI you’ve signed into. The selected provider receives the conflicting code or diagnostics and can inspect the downloaded source. One choice covers this build.

The builder applies the suggestions in a temporary copy and checks the result before replacing your build. Cancelling or failing a check leaves your working build in place. The repair applies only to that build. A forced rebuild can ask again.

If you previously cloned with `--depth 1`, run `git fetch --unshallow` and `git pull --ff-only` first. The command needs the caption commits in your local history.

## Watch your agent’s edits live

If your agent is editing T3 Code on the same machine as your desktop app, paste this into its thread.

```text
I want to see your UI edits live in my running T3 Code desktop app.
Reuse the Vite server for the worktree you're editing, or start one
with `vp run dev:web` from that worktree's root. Don't start a backend.
Send me the exact Local URL as soon as Vite is ready, and keep Vite
running while you work.
```

**If you’re an agent following this guide**, send the URL with instructions to open **View → Use Custom Frontend…** in the desktop app, paste the URL, and choose **Trust and Use** if the user trusts the checkout. For [Tailscale or LAN](#connect-over-tailscale-or-a-lan), also send the fingerprint when it appears in the server terminal so the user can compare it before confirming.

## Choose a frontend

Open **View → Use Custom Frontend…** in the desktop app. On Windows and Linux, tap **Alt** to show the menu. Paste a development server URL or a build folder path, then choose **Trust and Use**. T3 Code remembers this choice on this device.

- **Live edits** — In a compatible T3 Code checkout, run `vp run dev:web` and paste the **Local** URL. React and CSS changes usually appear without a page reload. Changes outside a component can reload the whole window.
- **Built files** — Paste the full path to the folder containing `index.html`, such as `~/projects/t3code/apps/web/dist`, or choose **Browse…**. T3 Code watches the folder and reloads when the build changes.

Use a checkout compatible with your desktop app and servers. The URL option requires T3 Code’s Vite plugin. For other build tools, use a build folder.

## Run your own fork

Check **About T3 Code** for your installed version. If there’s a matching release tag, start your branch from that tag. The installed app supplies the desktop bridge and local server, so a newer frontend can expect features they don’t have yet. When the app updates, [bring your fork up to date](#keep-your-fork-up-to-date).

Follow the [development guide](../operations/00_development.md) to set up Vite+. Start the build from the root of your checkout.

```sh
vp i
cd apps/web
vp build --watch
```

After the first build, choose **View → Use Custom Frontend…** and browse to `apps/web/dist` or paste its absolute path. Leave the command running to rebuild on edits. For a one-off build, use `vp build` without `--watch`.

Keep these parts of the web app intact when customizing it.

- Put `index.html` at the root of the build folder and keep asset URLs relative to the origin, such as `/assets/app.js`. Desktop serves the files at its own `t3code://app` address.
- Keep desktop hash routing so reloading a thread returns you to that thread.
- Let the desktop bridge supply the backend address. Leave `VITE_HTTP_URL` and `VITE_WS_URL` unset. Check that the installed app supports any new bridge methods before calling them.

## Keep your fork up to date

Bring your fork up to date whenever T3 Code updates, or when you want upstream changes. Copy the version from **About T3 Code** and paste this into an agent thread in your fork.

```text
Update my T3 Code fork to match the desktop app I have installed,
version <paste version>, following "Keep your fork up to date" in
docs/user/custom-frontends.md. Keep my changes, and tell me about any
conflicts you resolved before I reload.
```

**If you’re an agent following this guide**, work in the fork’s checkout.

1. Add `https://github.com/pingdotgg/t3code.git` as the `upstream` remote if it’s missing, then run `git fetch upstream --tags`.
2. The release tag is `v` followed by the installed version, such as `v0.1.16-nightly.20261208.5905`. If no such tag exists, stop and tell the user. Their app may be a local or preview build.
3. Commit or set aside uncommitted work, then rebase the fork’s branch onto the tag with `git rebase <tag>`. Resolve conflicts by keeping the fork’s intent while adopting upstream’s new APIs. Never push to `upstream`.
4. Run `vp i`, then `vp run check`, and fix any errors the rebase introduced.
5. Rebuild the way the user runs their fork. For a build folder, run `vp build` in `apps/web`, or restart `vp build --watch`. The window reloads when the new `index.html` lands. For `vp run dev:web`, restart Vite. The window reconnects on its own.
6. Report the new tag, the conflicts you resolved and anything left for the user to check.

## Use your existing T3 Connect sign-in

The desktop app keeps your sign-in when you switch frontends. If your frontend has no T3 Connect settings, it uses the public settings bundled with the desktop app. This works with both `vp run dev:web` and a build folder. You can leave `.env` alone.

If your fork configures its own deployment, supply the full set of Clerk and relay settings, and use a desktop build configured for that deployment too. The installed app only allows sign-in scripts from its own Clerk deployment. T3 Code keeps the two deployments separate. Older frontends need a rebuild from a version that supports desktop defaults.

## Connect over Tailscale or a LAN

On the other machine, run `vp run dev:web --share` for Tailscale and use the HTTPS address of the shared web server. For a trusted LAN, run `vp dev --host <LAN-IP>` from `apps/web` and use the **Network** address. Only expose a development server to people you trust. Prefer HTTPS or Tailscale. Plain HTTP leaves source code and hot reload traffic visible to the network.

Paste the server’s root URL, without a path, pairing code or query string. Compare the fingerprint shown by T3 Code with the one printed in the development server’s terminal. Cancel if they differ. A new identity at a saved address needs your approval again.

## Switch back or recover

**View → Restore Bundled Frontend** clears your saved choice. The desktop app owns this menu, so you can use it even if the custom page is blank or stuck.

If the current build disappears, the window reloads when `index.html` returns. You can also choose **Try again** after fixing a failed load. Both the load error page and the app’s crash screen offer **Use bundled frontend** to switch back.

If the development server stops, the window keeps the last page it loaded. T3 Code reloads it when the same checkout's server is back. Restarting Vite therefore doesn't drop you back to the bundled frontend. If the saved source is missing or its identity changes at startup, the app also opens with the bundled frontend. The **View** menu still shows the saved source. Once it’s available, reopen **Use Custom Frontend…** and confirm the prefilled value, or restart T3 Code.

## Read and search captions on a paired phone

For the stock phone app, build a separate copy of the Linux desktop Nightly with the patched server. This option requires a standard Linux Nightly installation under `/opt`. It leaves the installed app in place and uses the same T3 profile when you launch it. Only run one copy at a time.

Use the clone and dependency steps above. If you already have the checkout, run `git pull --ff-only` there first. Build the copy from that folder.

```sh
vp run t3-captions --mobile
```

If you selected a custom frontend before, choose **View → Restore Bundled Frontend** so the new copy uses its matching UI. Save your work and quit Nightly completely, including the tray icon. Launch the patched copy.

```sh
~/.t3-captions/mobile/start
```

Under **Settings → Voice**, select a local dictation model, download it if needed and enable **Transcribe raw audio locally**. Leave the desktop running. Send a raw voice message from your paired phone. Once the desktop finishes transcribing, look for the text below the recording and try searching for a word you said. Reopen the thread on desktop to pick up older recordings.

Anyone with mobile access to the thread can read the captions. The desktop sends a copy to its own server in memory for display and search. The original message and the audio sent to the model stay the same. The mobile app treats the caption as message text, so check the text before copying or resending a message.

After an update, quit the patched copy, update the official Nightly, rerun `vp run t3-captions --mobile`, and use the same launcher. If prompted, [choose a repair agent or cancel](#if-nightly-changes-break-the-patch). To go back, quit the patched copy and open Nightly normally.
