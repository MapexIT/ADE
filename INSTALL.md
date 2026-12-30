# Installing ADE on your machine

ADE has no published releases yet, so you build the installer from this repository and run it. This gives you
the same app a release would: an installed program with a Start menu or app-menu entry, not the development
build that `pnpm dev` runs.

| Platform | What you get | Where it ends up |
|---|---|---|
| Windows (x64) | `ADE-Setup-<version>.exe`, a per-user NSIS installer (no admin rights needed) | `apps/desktop/release/<version>/` |
| Linux (x64) | `ADE-<version>-x86_64.AppImage` and `ADE-<version>-amd64.deb` | `apps/desktop/release/<version>/` |

macOS builds (`pnpm --filter @ade/desktop dist:mac`) are for v1 and need an Apple silicon Mac; this guide covers
Windows and Linux.

## 1. What you need

- **Git**
- **Node.js 24** (22.12 is the minimum the repository accepts; CI uses 24)
- **pnpm 10**: run `corepack enable` once and the version pinned in `package.json` (`pnpm@10.32.1`) is used
  automatically
- **Linux only**: if building the `.deb` fails, install `fakeroot` and `dpkg` (`sudo apt install fakeroot dpkg`).
  To run an AppImage on Ubuntu 22.04 or later you also need `libfuse2`
  (`sudo apt install libfuse2`, or `libfuse2t64` on 24.04).
- **The agents themselves**: ADE launches Claude Code, Codex and OpenCode, but does not sign you in to them.
  Install and sign in to each agent through its own tools first; ADE never touches agent credentials.

## 2. Build the installer

From the repository root:

```sh
git pull                        # the commit you build is the version you install
pnpm install --frozen-lockfile
pnpm dist
```

`pnpm dist` builds the app and packages it for the operating system you run it on. Linux packages cannot be built
on Windows, and the reverse. The first run downloads the Electron binary for packaging, so it takes a few minutes.

When it finishes, the files are in `apps/desktop/release/<version>/`. The version is the one in
`apps/desktop/package.json`; `CHANGELOG.md` says what each version changed.

Optional: check the build before you install it with `pnpm typecheck && pnpm lint && pnpm test`.

## 3. Install

### Windows

1. Open `apps\desktop\release\<version>\` and run `ADE-Setup-<version>.exe`.
2. The installer is not code-signed yet, so Windows SmartScreen may say "Windows protected your PC". Choose
   **More info**, then **Run anyway**. You built it yourself from this repository, so that is expected.
3. Choose "Only for me" and keep or change the install folder (the default is under
   `%LOCALAPPDATA%\Programs\ADE`).
4. Start ADE from the Start menu or the desktop shortcut.

Silent install, for example from a script (use a full path for `/D`, not an 8.3 short path):

```powershell
$setup = Get-ChildItem apps\desktop\release -Recurse -Filter 'ADE-Setup-*.exe' | Select-Object -First 1
Start-Process $setup.FullName -ArgumentList '/S', '/currentuser' -Wait
```

### Linux: .deb (Debian, Ubuntu and derivatives)

```sh
sudo apt install ./apps/desktop/release/<version>/ADE-<version>-amd64.deb
```

`apt` installs Git as a dependency. Start ADE from the app menu, or run `ade` in a terminal.

### Linux: AppImage (any distribution)

```sh
mkdir -p ~/Applications
cp apps/desktop/release/<version>/ADE-<version>-x86_64.AppImage ~/Applications/
chmod +x ~/Applications/ADE-<version>-x86_64.AppImage
~/Applications/ADE-<version>-x86_64.AppImage
```

### The host sandbox (optional)

Sessions can run in ADE's host sandbox. On Linux that needs bubblewrap (`sudo apt install bubblewrap`). On Windows
it needs WSL2 with bubblewrap and the agent's ACP adapter inside it. If the sandbox is not available, the New
session dialog shows "How to turn on the sandbox" with the steps and commands for your platform.

## 4. Updating to a newer version

Self-update is built in, but it has no release server yet (`publish.url` in `apps/desktop/electron-builder.yml` is
still a placeholder). Until there is one, update the same way you installed:

```sh
git pull
pnpm install --frozen-lockfile
pnpm dist
```

Then run the new installer. On Windows it replaces the installed version; with the `.deb`, use the same
`sudo apt install ./…deb`; with the AppImage, replace the file. Your workspaces, sessions and settings are kept.

Electron-updater only offers an update when the version number goes up, so bump `version` in
`apps/desktop/package.json` when you want a build to count as newer.

## 5. Where your data lives

| Platform | Folder |
|---|---|
| Windows | `%APPDATA%\ADE` |
| Linux | `~/.config/ADE` |

This folder holds the session database, settings, the workspace list and the session worktrees (`worktrees/`). Connector tokens are kept in the operating
system's credential store through Electron `safeStorage`, never in plain files.

**The installed app and `pnpm dev` use the same folder.** They see the same workspaces and sessions, so do not run
both at the same time. To keep a development build apart from your installed one, start it with a different
folder:

```powershell
$env:ADE_USER_DATA_DIR = "$env:TEMP\ade-dev"; pnpm dev      # Windows (PowerShell)
```

```sh
ADE_USER_DATA_DIR=/tmp/ade-dev pnpm dev                      # Linux
```

## 6. Uninstall

- **Windows**: Settings, then Apps, then Installed apps, then ADE, then Uninstall. Or run
  `Uninstall ADE.exe` in the install folder (`/S /currentuser` for a silent uninstall).
- **Linux .deb**: `sudo apt remove ade`
- **AppImage**: delete the file.

Uninstalling keeps your data folder (section 5), including session worktrees. Land or discard the sessions you
care about first, then delete the folder if you want a clean start.

## Troubleshooting

- **`pnpm dist` fails with a native module error**: run `pnpm install --frozen-lockfile` again on the same
  machine and Node version you package with. node-pty ships prebuilt binaries, and the app uses Node's built-in
  SQLite, so no compiler is normally needed.
- **An agent shows as "not installed" or asks you to sign in**: install or sign in to that agent with its own
  CLI, then reopen the New session dialog. ADE only detects agents; it never signs in for you.
- **Check that the installed app starts**: CI does this with a smoke test. Run it locally on Windows with:

  ```powershell
  $env:ADE_ENABLE_FAKE_AGENT = '1'
  $env:ADE_SMOKE_TEST_RESULT = "$env:TEMP\ade-smoke.json"
  $env:ADE_USER_DATA_DIR = "$env:TEMP\ade-smoke-data"
  & "$env:LOCALAPPDATA\Programs\ADE\ADE.exe"; Get-Content $env:ADE_SMOKE_TEST_RESULT
  ```
