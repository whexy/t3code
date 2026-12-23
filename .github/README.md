# whexy/t3code

An unofficial, experimental fork of [T3 Code](https://github.com/pingdotgg/t3code)
that follows upstream's stable releases.
For T3 Code itself (install, docs, issues), go to [pingdotgg/t3code](https://github.com/pingdotgg/t3code).

Upstream T3 Code serves one person with a few machines well. I run a dozen
environments (machines running a T3 server), mostly from a phone, and without
T3 Connect. The fork adds what that takes, and ships it to every machine and
device I use.

## What the fork adds

### Super threads

A super thread coordinates one task that spans several projects or machines.
You describe the goal; its agent works out which repositories the task touches,
starts a thread for each piece, and draws its plan as a task map beside the
conversation. Upstream's
[multi-repo projects](https://github.com/pingdotgg/t3code/blob/main/docs/user/multi-repo-projects.md)
fit a set of repositories that stays the same from task to task. A super thread
picks the set for each task.

The super thread and the threads it starts share one thread group in the
sidebar, ordered by which need you first. Its agent wakes when one of them
finishes, fails, or asks a question, and it can set an alarm to check on work
that could hang. Threads in the group stay quiet; the super thread alone
notifies you. An existing group can appoint a coordinator, and an idle
coordinator can step down again. See [Super threads](../docs/user/super-threads.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/super-thread-dark.webp">
  <img src="assets/super-thread-light.webp" alt="A super thread on desktop: its section in the sidebar lists the threads it started with their status, the conversation is in the middle, and the goal and task map are in a panel on the right">
</picture>

<img src="assets/super-thread-iphone.webp" width="300" alt="The same super thread on iPhone, listing its seven threads with the one that needs input first">

### Pinned tips

An agent can pin one reminder to its thread with the `t3_thread_tip` tool and
keep it current across turns: uncommitted changes, a pull request waiting on
CI, what remains before the thread can be settled. On web and desktop the tip
sits under the thread details; when they are closed it moves above the
composer. iOS shows it above the composer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pinned-tip-dark.webp">
  <img src="assets/pinned-tip-light.webp" alt="A thread with a pinned tip card under the thread details: the build carrying both signing fixes is running, and two checks remain before settling">
</picture>

### Pair a device with every environment

Without T3 Connect, each client pairs with each environment by its own link:
48 pairings for 12 environments and 4 clients. **Pair a device** in
**Settings → Environments** turns a client that already reaches the fleet into
one link, or a set of QR codes, that pairs a new client with every environment
at once. See [Pair a device](../docs/user/fleet-pairing.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/pair-device-dark.webp">
  <img src="assets/pair-device-light.webp" width="420" alt="The Pair a device dialog: one QR code that pairs a new device with the environments deimos and sheridan">
</picture>

### Notifications on the phone

Upstream's iOS notifications and Live Activity come through T3 Connect, because
only the app's own Apple team can push to it. The fork signs the iOS app with
my own team and runs its own push relay, [`apps/push`](../apps/push), so every
host's agent activity reaches the phone as notifications and a Live Activity
card. Completions ring with a short two-note chime on web and iOS.

### Dictation through your own Whisper endpoint

**Settings → Voice → Transcribe with → Whisper-compatible** sends dictation to
any service that accepts OpenAI's `/v1/audio/transcriptions` request. Give it a
`wss://` streaming URL as well, and the text appears while you speak, on web,
desktop and mobile. Mobile can also clean up transcripts like web does. See
[Voice input](../docs/user/voice-input.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/whisper-dark.webp">
  <img src="assets/whisper-light.webp" width="380" alt="The Whisper-compatible endpoint dialog, with its endpoint URL, model and streaming URL managed by the fleet policy">
</picture>

### One policy for the whole fleet

Upstream reads a [managed policy](../docs/user/managed-policy.md) from a file
on each machine. The fork adds a policy editor, [`apps/policy-editor`](../apps/policy-editor),
that keeps named policies, checks them with the server's own code, and serves
them read-only to hosts. Each host's Nix configuration names the policy it
follows, so a new environment starts with my settings, and a change reaches
every host within about two minutes. The endpoint above is locked this way.

<img src="assets/policy-editor.webp" alt="The policy editor's Voice section for the dotfiles policy: the Whisper endpoint URL, model and streaming URL are locked">

### An MCP bridge that acts as a client

Each T3 server has its own MCP endpoint, but my environments can go offline at
any time, and an outside agent would need permissions on each one. The fork's
MCP bridge, [`apps/mcp`](../apps/mcp), is a headless T3 Code client on the
cluster instead. It pairs with every environment the way an app does and does
what I could do from an app: start, follow, answer, search and file threads in
any project, start super threads, and pair other devices. It renews its own
tokens, and it can call a bot back when a turn ends, which is how my Grok bot
drives T3 Code. Its admin page is a dashboard of the paired servers.

### Open in Rex

**Open in… → Rex** in the desktop app opens a thread's folder in
[Rex](https://www.superlogical.com/rex/docs) on the Mac, with the shell running
on the machine that hosts the project, local or remote. Each folder keeps one
Rex session that any Mac returns to. See [Open in Rex](../docs/user/open-in-rex.md).

### Smaller changes

- The new-thread project picker sits under the composer, with **No project**,
  **Super thread** and **Add project** pinned below the list.
- The issue and pull request lists of a fork project include the fork's own
  repository, with a filter to hide or show only upstream's.
- On mobile, a **Panels** menu in the thread header opens Files and Side
  chats, and starts side chats.
- A thread whose run failed on a Cloudflare 524 timeout continues by itself,
  up to three times in a row.
- `T3CODE_PUBLIC_URL` makes MCP and webhook URLs use the server's own public
  address, and `T3CODE_TAILNET_URL` advertises a tailnet route without
  `tailscaled` on the host.
- A **Machine load warnings** switch hides the memory, disk and CPU notices on
  shared machines.
- `t3_thread_wait_any` lets an agent wait on several threads at once.
- The app is branded W4 Code, as upstream's [trademark policy](../TRADEMARK.md)
  asks of forks.

## What runs where

- **Server** ([`nix`](../nix)): the `t3` server as a Nix package, with a
  managed policy file per user. Runs on every dotfiles host (x86_64-linux,
  aarch64-darwin).
- **Web hub** ([`scripts/self-hosted`](../scripts/self-hosted)): the web
  client, keeping connections in a shared catalog instead of one browser. At
  `https://t3.clusters.work`.
- **MCP bridge** ([`apps/mcp`](../apps/mcp)): at `https://t3-mcp.clusters.work/mcp`.
- **Policy editor** ([`apps/policy-editor`](../apps/policy-editor)): edits
  named policies on the tailnet at `t3-policy.at-basking.ts.net`, and serves
  them at `https://t3-policy.clusters.work/<name>.json`.
- **Push relay** ([`apps/push`](../apps/push)): at `https://t3-push.clusters.work`.
- **iOS app**: signed for my Apple team as `dev.whexy.t3code` and wired to the
  push relay. On TestFlight.
- **Desktop app**: the nightly desktop app for Linux, macOS and Windows,
  updating from this repository's releases.

## How a build reaches each device

![How a commit is checked, published, and delivered](assets/self-hosted-pipeline.svg)

When upstream publishes a stable release, the rebase puts `dev` on top of it
and moves `self-hosted-nightly` to `dev`, which starts the build. A build
publishes only while its commit is still the branch head; otherwise the newer
push publishes instead. From there:

| Destination         | Gets                                    | How                                                                                                               | When                                                           |
| ------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Cluster             | Hub, MCP, policy editor and push images | The build writes the `1.2.<run>` tag into clusters-work, and Argo CD rolls the apps                               | Minutes after the build                                        |
| Every dotfiles host | `t3-server`                             | dotfiles' pin lane pins the commit once Cachix has both builds; hosts switch to it and restart the server         | After dotfiles CI                                              |
| iPhone              | The app                                 | TestFlight `1.2.<run>`; client-only changes on `dev` also go [over the air](#trying-dev-before-it-ships)          | Every build                                                    |
| Desktops            | The app                                 | Mac and Windows apps update themselves from this repository's prereleases; Linux takes the AppImage dotfiles pins | Once per upstream nightly; later commits wait for the next one |

When the rebase or the build fails, nothing is published, so the last good
build keeps serving, and T3 Code starts an agent run that repairs `dev`.

## Shipping a change

Open pull requests against `dev`, the default branch. They run the checks
without the macOS leg and the desktop builds, publish nothing, and are
rebase-merged.

A merged pull request ships with the next upstream stable release. To ship it
sooner, merge the open "chore(release): promote dev to self-hosted-nightly"
pull request with a merge commit, or run
[`self-hosted-rebase.yml`](workflows/self-hosted-rebase.yml) by hand. Nobody
commits to `self-hosted-nightly` directly.

`dev` is the nightly tag upstream cut its latest stable release from, then the
fork's commits, then one `chore(nix): pin sources for <tag>` commit, then any
pull requests merged since. Every rebase replays it onto the new tag and
force-pushes, so a `pin/<sha12>` tag keeps each commit the build published
fetchable.

## Trying `dev` before it ships

Each push to `dev`, and each release build, runs
[`self-hosted-dev-ota.yml`](workflows/self-hosted-dev-ota.yml). It publishes
`dev`'s client bundles to channel `dev` of the
[OTA server](https://github.com/whexy/ota) (app `t3code`). Turn on
**Settings → About → Dev updates** on a client to load them:

| Client   | Bundle               | Built for the release from     | Takes effect                                         |
| -------- | -------------------- | ------------------------------ | ---------------------------------------------------- |
| iPhone   | The app's JavaScript | The newest `ios/1.2.<run>` tag | After the reload the app offers                      |
| Desktops | The renderer         | The newest desktop prerelease  | The windows reload; the bundled server keeps running |
| Web hub  | The web client       | The newest promoted hub image  | After a page reload                                  |

A bundle runs on its release's servers and native code, so it is published
only when `dev` differs from that release's commit in client code alone: no
change to `packages/contracts`, and none to the iOS native fingerprint, the
desktop app's main and preload (`apps/desktop/src`), or the hub's
`server.ts` and Dockerfile. Anything else waits for the next release build;
the run summary's `dev-ota:` line says which client was skipped and why.

The workflow uploads each archive to the `ota-incoming` bucket on
`s3.clusters.work` with the `OTA_INCOMING_ACCESS_KEY_ID` and
`OTA_INCOMING_SECRET_ACCESS_KEY` key pair, which can only write, then
publishes it by that `distKey` through the OTA server's public API with
`OTA_PUBLISH_TOKEN`. It skips until all three repository secrets are set
(clusters-work `docs/ota.md`).

## Using it outside the fleet

The server, from the public cache:

```sh
nix run \
  --option extra-substituters https://whexy-t3code.cachix.org \
  --option extra-trusted-public-keys 'whexy-t3code.cachix.org-1:/pDSZMaQ8YHPw/og8nsuwxiYCAAcRB8JYEcmNd2Czyg=' \
  'github:whexy/t3code/<commit>#t3-server' -- --version
```

Pin a commit, not a branch, since both are force-pushed. As a flake input, do
not make it follow your `nixpkgs`: the cache holds only the paths built from
the fork's own lock.

The hub, MCP and push images are public at `ghcr.io/whexy/t3code-<name>`;
take a `1.2.<run>` tag. The policy editor's image is private.

## Operating it

[operations.md](operations.md) covers over-the-air iOS updates, iOS and macOS
signing, certificate renewal dates, and why upstream's workflows are disabled.
