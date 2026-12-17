# T3 Code MCP bridge

A headless T3 Code client that lets an MCP client such as ChatGPT start coding
sessions, find earlier ones, follow their progress, and send them follow-ups
without a T3 Code window open. One bridge can control several T3 servers. Each
server keeps running the agents; the bridge only asks it to, the same way the
web and mobile apps do.

It exposes these tools:

- `list_projects`: projects on every enabled server, plus the agents and models
  each server offers, with each model's reasoning effort levels. An unreachable
  server is reported with an error, and the other servers still list. See
  [Reasoning effort](#reasoning-effort).
- `inspect_project`: one project's repository identity, settings, checkout,
  branches, and worktrees on every server where it is registered. See
  [Inspecting a project](#inspecting-a-project).
- `create_project`: registers a folder or clones a repository on a selected server,
  returning `server_id` and `project_id` ready for `create_session`. See
  [Creating projects](#creating-projects).
- `get_usage`: read-only historical token and API-equivalent cost analytics,
  with provider/model filters and daily or hourly breakdowns across servers.
  See [Usage analytics](#usage-analytics).
- `list_sessions`: existing sessions, most recently active first, including
  ones started in T3 Code. Filter by server, project, or a query that matches
  titles and message text. See [Finding sessions](#finding-sessions).
- `create_session`: starts a new thread in a project with a task, and
  optionally an agent, model, and reasoning effort. Spoken names such as
  "Claude" or "opus" match. Choose a checkout with the optional `checkout`
  object; see [Session checkouts](#session-checkouts). With `scratch: true`
  instead of a project, the session runs in the server's scratch folder.
- `create_super_thread`: starts a coordinator for one task that spans several
  projects or servers. Its agent launches the threads it needs, which join
  its thread group in the sidebar, and draws a task map. The server needs
  Settings → Labs → Thread groups on. It runs in the server's scratch folder
  unless given a `project_id`, and is followed like any session.
- `send_session_message`: sends a message into an existing session, which
  keeps its thread, history, agent, and model. See
  [Follow-up messages](#follow-up-messages).
- `control_session`: stops running work, resumes a held queue, or drops, edits,
  reorders, or sends queued messages now, as T3 Code's UI does. See
  [Controlling work](#controlling-work).
- `update_session`: renames, pins, settles, snoozes, or archives a session, and
  their reverses, or switches the agent, model, and reasoning effort its next
  turns use. See [Filing sessions](#filing-sessions).
- `get_session_status`: reports state, recent agent messages and tool
  activity, files changed, queued messages, and pending questions or approvals.
  Pass back the returned `cursor` to get only newer updates, and `wait: true`
  to hear when the agent finishes. See
  [Following a session](#following-a-session).
- `read_session_message`: reads the rest of a message that
  `get_session_status` or `read_session_history` cut short.
- `read_session_history`: the conversation, page by page from the newest back
  to the start. See [Reading history](#reading-history).
- `respond_to_session`: submits the user's answers to a pending question, or
  their explicit decision on a pending approval. See
  [Questions and approvals](#questions-and-approvals).

## Finding sessions

`list_sessions` with a `query` lists a session when every word of the query is
in its title, or when the server's message search finds the query in what the
user or the agent wrote. `match` says which: `{"in":"title"}`, or
`user_message`/`assistant_message` with a `snippet`. Message search covers each
session's recent messages, as T3 Code's search does; a server whose search
failed reports `search_error`, and only titles were matched there.

Every session reports how it is filed in T3 Code's sidebar: `settled`,
`pinned`, `snoozed_until` (null when awake), and `archived`. Archived sessions
are listed only with `archived: true`, where `query` matches titles only.

## Filing sessions

`update_session` takes the fields to change and leaves the rest:

```json
{"server_id":"home","session_id":"session-id","settled":true}
{"server_id":"home","session_id":"session-id","snooze_until":"2026-11-04T09:00:00+08:00"}
{"server_id":"home","session_id":"session-id","model":"opus","reasoning_effort":"high"}
```

`title` renames. `pinned`, `settled`, and `archived` take `true` or `false`.
`snooze_until` hides the session until a future time and `snoozed: false`
wakes it. As in T3 Code, settling a session unpins and wakes it and pinning
unsettles and wakes it, so a call takes at most one of `pinned: true`,
`settled: true`, and `snooze_until`. `agent`, `model`, and `reasoning_effort` take the values
`list_projects` reports and switch the model the session's next turns use;
the conversation stays. Each change is its own command, applied in the order
model, title, pinned, snoozed, settled, archived; when one fails, the error
names those already applied. The result reports the session's title, marks,
and model as the server stored them.

## Reading history

`read_session_history` returns the user's and the agent's messages, without
tool activity, oldest first within a page. The first call returns the recent
messages; pass its `older_cursor` as `before` for the page that precedes it,
until `older_cursor` is null at the start of the session. Messages over 4,000
characters are cut as in status; read the rest with `read_session_message`,
passing the page's `history_cursor`.

## Inspecting a project

`list_projects` is the short directory. `inspect_project` looks at one
project closely before `create_session` acts on it. Select it with exactly
one of:

```json
{"server_id":"home","project_id":"project-id"}
{"repository":"github.com/owner/repo"}
{"name":"repo"}
```

The same repository can be registered on several servers, under different
project ids and paths, on different branches. The tool groups those
instances by the repository identity each server derives from Git remotes,
the same key T3 Code's sidebar groups by. A fork counts as its own project,
separate from the upstream it tracks. Projects are never grouped by name,
and a project with no identified repository stands alone.

- `project_id` inspects that instance, marked `selected`, and every other
  instance of its repository. `include_related: false` keeps only the one.
- `repository` takes a remote or web URL, a key such as
  `github.com/owner/repo`, or `owner/repo`. It matches the project's own
  repository first, then a fork's upstream.
- `name` matches a project title or repository name, whole and ignoring
  case. `server_id` limits `repository` and `name` to one server.

When a name or repository fits more than one project, `status` is
`ambiguous`. Nothing is inspected, and `candidates` lists each project with
all of its instances. Ask which one the user means, then call again with its
`project_id`. Each instance keeps its own `server_id`, `project_id`, and
`path`. Pass that instance's ids to `create_session`.

Each instance reports:

- `repository`: `status` is `identified` (with the key, canonical key,
  provider, and identifying remote), `not_git`, `no_remote`, or
  `unidentified`. `unidentified` can mean the server is still resolving the
  identity; retry shortly. Credentials in remote URLs are removed.
- `settings`: default agent, model, and reasoning effort; permission mode;
  whether new sessions in T3 Code start in a worktree (`null` means the
  repository's `t3.json` decides, else local); worktree and auto-pull
  settings; script names; and which settings the project overrides.
- `checkout`: the project checkout's branch, uncommitted changes, open pull
  request, and upstream. `tracking` includes ahead/behind counts. `none` means
  no upstream. `unknown` means the server has not checked the remote recently.
- `branches`: the current and default branch, remote names, and local and
  remote branches. A local branch shows the worktree it is checked out in.
  `session_checkouts` names the `create_session` checkout modes that accept it
  as `branch`. Any branch can be a worktree's `base_branch`.
- `worktrees`: each checkout, starting with the project checkout, plus its
  status and the sessions using it (`active` counts sessions that are
  queued, starting, running, or waiting). Worktrees with a detached HEAD are
  not listed.

Results are bounded. `sections` selects which details to read, and
`["settings"]` reads no Git state at all. `branch_query`, `branch_limit`
(default 10), and `branch_offset` filter and page both branch lists; pass a
list's `next_offset` back as `branch_offset`. `worktree_limit` (default 10)
caps worktrees. At most 20 instances are inspected; `more_instances` counts
the rest. Repositories with over 2,000 local or remote branches report
`truncated`; narrow those with `branch_query`.

The tool only reads. It does not fetch, pull, switch branches, or read file
contents. Remote state, such as ahead/behind counts and remote branches,
reflects each server's last fetch. A server that cannot be reached is
reported in `servers` while the others are inspected.

## Creating projects

Call `list_projects` to discover servers, then `create_project` with the chosen
`server_id` and one of these `source` objects:

```json
{"type":"local","path":"~/projects/my-app"}
{"type":"url","remote_url":"https://github.com/owner/repo.git","destination_path":"~/projects/repo"}
{"type":"github","repository":"owner/repo","destination_path":"~/projects/repo","protocol":"https"}
```

Local folders are created if missing and need not be Git repositories. Clone
URLs also accept SSH, local Git paths, and GitHub `owner/repo` shorthand.
Provider sources are `github`, `gitlab`, `forgejo` (including Gitea), `bitbucket`,
and `azure-devops`; repository lookup uses the selected server's provider
configuration and credentials. Identifiers follow the provider's normal format
(`owner/repo`, GitLab `group/project`, Bitbucket `workspace/repository`, or Azure
DevOps `project/repository`). Azure DevOps uses the organization configured
on the server. Use the `url` source for a clone URL.
Optional `protocol` accepts `https`, `ssh`, or `auto` (SSH). Omit it for the UI's
default: HTTPS for GitHub/Forgejo and SSH for the other providers.

Paths refer to the selected server. Use absolute or `~/` paths; explicit
relative paths require an active project and are rejected by this tool.
`destination_path` is the complete checkout folder, not its parent, and must
be missing or empty. The server rejects duplicate active project paths and
reports filesystem, repository lookup, authentication, and clone errors.

Success returns `server_id`, `project_id`, `name`, and the normalized `path`.
Pass those IDs directly to `create_session`. Repository creation waits up to
ten minutes for clone completion. A failure's `code` and `state` say what
exists on the server:

- `project_not_created` with `state: not_created`: the server refused before
  registering anything, such as a path another project holds or an unusable
  folder or repository. The message names the reason; fix the input and retry.
- `clone_failed` or `clone_unconfirmed` with `state: registered`: the project
  exists, but its clone failed, was cancelled, or stopped reporting and may
  still be running. Retry the clone in T3 Code, or delete the project there
  before reusing the path.
- `project_unconfirmed` with `state: unknown`: the request timed out or the
  connection dropped. Call `list_projects` before retrying.

## Session checkouts

Omit `checkout` (or pass `null`) to keep the existing behavior: run in the
project's current checkout without switching branches, even if project settings
prefer new worktrees. Paths and Git operations belong to the selected server.

`create_session` accepts these checkout choices:

```json
{"mode":"local"}
{"mode":"local","branch":"feature/existing"}
{"mode":"local","branch":"feature/new","create_branch":true}
{"mode":"worktree","base_branch":"main"}
{"mode":"worktree","base_branch":"main","branch":"feature/new","start_from_origin":true}
{"mode":"existing_worktree","branch":"feature/already-checked-out"}
```

`local` optionally switches to an existing ref, or creates and switches to a new
branch from the current HEAD when `create_branch` is true. Creating requires
`branch`. Switching changes the checkout used by every session sharing it;
T3's existing Git validation and conflict errors apply. Remote refs use T3's
normal local tracking-branch behavior. A successful branch change remains if
starting the agent subsequently fails.

`worktree` requires `base_branch`. Omit `branch` to let T3 name the branch, as it
does for new worktrees in the UI. T3 allocates the directory, creates the
branch/worktree, applies the project's submodule configuration, and runs its
configured worktree setup actions. `start_from_origin` defaults to false; when
true, T3 fetches origin and uses its version of the base branch when available,
falling back to the local branch. Existing branch names, invalid refs, checkout
conflicts, and setup failures fail the session's first turn; the error names the
cause, and the session stays in T3 Code, where its preparation can be retried.

`existing_worktree` reuses the given local branch's checkout, discovered from
T3's project ref list; it fails if no such checkout exists. Selecting the main
checkout normalizes to local execution. This does not create a worktree or run
setup actions.

Creation returns `branch` and `worktree_path` as well as the session IDs.
Worktree setup can take minutes; the bridge waits up to ten minutes. A timeout
or lost connection may leave setup running. Check `list_sessions` before
retrying, then monitor `get_session_status` for completion or failure.

## Reasoning effort

`list_projects` reports every model's reasoning effort with the model, under
its agent:

```json
{
  "model": "gpt-6-astra",
  "name": "GPT-6 Astra",
  "reasoning_effort_support": "configurable",
  "reasoning_efforts": [
    { "value": "low", "name": "Low" },
    { "value": "medium", "name": "Medium" },
    { "value": "high", "name": "High" },
    { "value": "xhigh", "name": "Extra High" }
  ],
  "default_reasoning_effort": "medium"
}
```

The levels are the ones the server reports for that model, as in T3 Code's
reasoning picker. `not_configurable` means the model has no effort setting, as
with Antigravity. `unknown` means the server sent no option metadata for the
model. Claude's `ultrathink` is not listed because T3 Code applies it by
writing it into the prompt; write it in the task instead.

Pass a `value` as `create_session`'s `reasoning_effort`, with that model and its
`agent`. Spoken forms of a listed level ("Extra High", "x-high")
also match. Levels the model does not list, and any level for a
`not_configurable` or `unknown` model, are rejected before a session starts.
Omitting `reasoning_effort` keeps the project's default, or the model's.

`create_session`, `list_sessions`, and `get_session_status` report the
session's `reasoning_effort`, or `null` when it uses the model's default. It
follows changes made later in T3 Code.

## Questions and approvals

When `get_session_status` reports `waiting`, inspect `waiting_for`. Pending
requests are returned even when the status cursor filters out older updates.
Present the actual question or complete approval request to the user and obtain
their response before submitting it with `respond_to_session`. Never infer
approval from a task instruction or automatically choose a question's suggested
answer. Pass exactly one of `answers` (for a question) or `decision` (for an
approval); a response of the wrong kind for the request is rejected.

Each entry in `waiting_for.questions` includes `request_id`, `question_id`,
`header`, the question text, `multi_select`, `allow_custom_answer`, and `choices`
with labels, descriptions, and exact values. The existing `options` label list
remains available. A request can contain several questions; submit all of its
answers together, keyed by `question_id`, with no extra IDs:

```json
{
  "server_id": "home",
  "session_id": "session-id",
  "request_id": "question-request-id",
  "answers": {
    "target": "choice-value",
    "features": ["value-a", "value-b"],
    "notes": "The user's exact text"
  }
}
```

Use strings for single selections or supported free text, and arrays of exact
choice values for multiple selections. Preserve IDs, values, and the user's
text, including whitespace. Unsupported custom answers, invalid selections,
missing/extra question IDs, and stale requests fail without dispatching a
response. Both native provider questions and T3's async message-mode questions
are answered through T3's runtime request response, as in the UI.

Each entry in `waiting_for.approvals` includes `request_id`, kind, the complete
available detail, optional application name, and provider-supplied options with
warnings. Explain these to the user, explicitly ask whether they approve or deny,
then call `respond_to_session` with the IDs and their `decision`:

```json
{
  "server_id": "home",
  "session_id": "session-id",
  "request_id": "approval-request-id",
  "decision": "decline"
}
```

`accept` approves once, `decline` denies, and `cancel` cancels the request.
`acceptForSession` and `acceptAlways` broaden permission and require the user's
explicit agreement to that scope. If the request supplies options, only those
decisions are accepted. Older requests without options use T3's defaults:
`accept`, `decline`, `cancel`, and `acceptForSession`; `acceptAlways` must be
explicitly offered. Provider-specific meanings and safeguards remain with T3's
existing approval adapters and authorization.

`respond_to_session` returns `accepted:true` and a status `cursor`. This means T3
accepted the response command, not that the provider has finished resolving it.
Pass the cursor to `get_session_status` and keep monitoring: provider failures,
including a request becoming stale between inspection and submission, appear
through the normal activity stream. Other pending requests can keep the session
waiting. After a failure, inspect current status before retrying.

## Running

```sh
node apps/mcp/src/bin.ts --data-dir /data --host 0.0.0.0 --admin-host 0.0.0.0 \
  --access-team-domain example.cloudflareaccess.com --access-aud <aud-tag>
```

| Flag                   | Environment                 | Default       | Purpose                                    |
| ---------------------- | --------------------------- | ------------- | ------------------------------------------ |
| `--data-dir`           | `T3_MCP_DATA_DIR`           | `t3-mcp-data` | Paired servers and their tokens            |
| `--host`               | `T3_MCP_HOST`               | `127.0.0.1`   | Interface for the MCP endpoint             |
| `--port`               | `T3_MCP_PORT`               | `8787`        | Port for the MCP endpoint                  |
| `--admin-host`         | `T3_MCP_ADMIN_HOST`         | `127.0.0.1`   | Interface for the admin page               |
| `--admin-port`         | `T3_MCP_ADMIN_PORT`         | `8788`        | Port for the admin page                    |
| `--access-team-domain` | `T3_MCP_ACCESS_TEAM_DOMAIN` | required      | Cloudflare Access team domain              |
| `--access-aud`         | `T3_MCP_ACCESS_AUD`         | required      | AUD tag of the Access application in front |

The bridge keeps its state in `<data-dir>/state.json`, readable only by its
owner. It holds a bearer token for every paired server, so back it up like a
secret.

`vp pack` in this directory bundles the bridge into one file, `dist/bin.mjs`,
which needs only Node. `scripts/self-hosted/mcp.Dockerfile` wraps it in an image
that keeps state in `/data` and listens on all interfaces.

The two listeners have different audiences:

- The MCP port is the one to publish, through a Cloudflare tunnel behind a
  Cloudflare Access application with Managed OAuth on. Only `/mcp` answers
  there, and only to requests carrying an Access assertion for that
  application, so a request that reaches the port without passing Access is
  refused. MCP clients that speak OAuth, such as ChatGPT and Claude
  connectors, register with Access and sign you in through its identity
  provider; other clients send an Access service token.
- The admin port must stay private: it can pair servers.
  Reach it over your tailnet or `kubectl port-forward`. It refuses form posts
  from other sites.

## Admin page

Open the admin port in a browser. The sidebar switches between its pages.

- **All servers** lists every paired server with its status and token expiry.
  Open a server to see the permissions its token holds on that server, edit
  its id or name, disable it to hide it from the tools without forgetting its
  token, re-pair it, or remove it. Changes apply to the next tool call,
  without a restart. The id is the `server_id` a chat uses, so renaming breaks
  the session ids it already holds.
- **Pair a server** takes a pairing link. Create one in T3 Code under Settings →
  Connections on that server, or choose **Pair a device** under Settings →
  Environments for one `t3code://pair` link to every server that client
  reaches; the bridge pairs with each server in it. A server it already has
  keeps its id and gets the new token, so pasting a fresh link from Pair a
  device renews every token at once. The bridge takes every permission the
  link grants, so its own links can pair other devices; its tools use only
  viewing and operating tasks, usage (`get_usage`), and source control
  (cloning in `create_project` and branch checkouts). A link that leaves one of
  those out still pairs, but the tools that need it fail and the server's status
  says which permissions are missing. The server lists the bridge as "T3 MCP
  bridge" under its Connections, where you can revoke it.
- **Pair a device** makes one single-use link, shown as QR codes and a link to
  copy, for every enabled server, the way T3 Code's own Pair a device does.
  Scan it with the T3 Code app or paste it into Add environment on another
  computer. The new device gets the permissions the bridge holds on each server,
  so a server paired before the bridge took every permission is left out until
  you re-pair it.
- **MCP endpoint** shows the URL to give your MCP client once you enter the
  public URL the bridge is reached at. In ChatGPT or Claude, add a custom
  connector with that URL and OAuth, leaving the client ID and secret empty.

Tokens from pairing last 30 days. The bridge renews each one about ten days
before it expires by pairing itself again on that server, which replaces the
old token and its entry in the server's Connections settings. Renewal needs the
token to hold every permission (servers paired before the bridge took every
permission cannot renew until re-paired) and the server to be reachable. The
admin page shows how long each token has left, and `list_projects` warns
during the last week, which means renewal has been failing, so the chat can
remind you. Re-pair with a new link from the same server to refresh one by
hand, or to grant permissions a token lacks. Tokens paired before usage and source control had
their own permissions lack them until re-paired.

The bridge needs T3 Code with Orchestrator V2 on each server. A server running
an older version shows "Automatically disabled because the server is too old"
with its version. Its projects and sessions are hidden from the tools, and calls
that name it fail with that reason. Update T3 Code on that server, and the
bridge uses it again on the next call; there is nothing to re-enable.

## Behavior to know

- A session uses the project's default agent, model, reasoning effort, and
  permission mode, as a new thread in the UI would. With full access, the agent can do anything the
  server's account can.
- Sessions start in the project's checkout by default; `checkout` selects a
  branch or worktree explicitly.
- When the agent asks for approval or input, the state is `waiting`. Obtain the
  user's response and submit it with `respond_to_session` or in T3 Code.
- The bridge logs every session it creates, with its server, project, agent,
  model, and reasoning effort, and every message it sends, without the text.

## Following a session

A chat client asks. `get_session_status` with
`wait: true` holds the call until the work underway when it began ends, or
the agent needs an approval or an answer, and then reports. A message queued
after the wait began does not extend it. After about 45 seconds it returns
anyway, with `timed_out: true` and the progress so far; call it again with
the returned `cursor` to keep waiting. ChatGPT drops a tool call after about
a minute and reports that as an error rather than as work still running, so
one call cannot wait for a whole turn. A client that stops asking loses
nothing: the agent keeps working, and the next status reports what happened.

A bot that a webhook can wake, such as an n8n flow or a scheduled routine,
can ask to be called back instead. `set_session_callback` returns at once, and
when the agent's current turn ends or it needs the user, the bridge POSTs the
same result `get_session_status` gives, as JSON, to the bot's `https` URL.
Headers the bot passes, such as its `Authorization` key, go with every POST and
are never shown again.

- Each POST carries an `event_id`. A POST that fails with a network error, 408,
  425, 429 or a 5xx is tried again for up to a day with the same `event_id`.
  Other responses end it.
- A callback is sent once. To hear about the next turn, set a new one. It
  replaces any earlier callback for the session, `callback: null` cancels it,
  and it ends after 24 hours. `get_session_status` shows the armed callback.
- Callbacks are kept in `callbacks.json` in the data directory and survive a
  bridge restart. While a paired server is unreachable, as during its
  restarts, the bridge keeps trying it until the callback expires.
- The bridge does not POST to itself, to link-local addresses, or to cloud
  metadata endpoints. LAN, tailnet, and cluster addresses work.

Every status carries `next_step`, one sentence on what to do with it: wait
again, ask the user, or report the answer. `create_session`,
`send_session_message`, and `respond_to_session` return one too, pointing at
the wait.

Status cuts each message at 4,000 characters, so one call stays small. A cut
message is marked `truncated` and carries `item_id`, its full `length`, and
`next_offset`. Pass `item_id` and `next_offset` as `offset` to
`read_session_message`, which returns up to 12,000 characters and the next
`next_offset`, `null` at the end. Offsets count UTF-16 code units. Only
messages in the session's recent history, roughly its last ten turns, can be
read.

## Follow-up messages

`send_session_message` takes `server_id`, `session_id`, `message`, and an
optional `mode`:

- `steer`: redirect the active turn, like T3 Code's **Send now**. During active
  work, `delivery` is `steered`. Depending on the provider, the turn takes the
  message in place or is interrupted and restarted with it. T3 rejects steering
  while the turn is still starting or when the provider cannot steer.
- `queue`: run the message as the next turn once the active one ends, like T3
  Code's **Queue**. `delivery: queued` means T3 holds it; it never enters the
  current turn. While waiting for approval or input, it waits for that turn to
  end.
- Omit `mode` (or pass `null`) for T3 Code's default send: steer the active turn
  when the provider can (`delivery: during_turn`), and queue it otherwise
  (`delivery: queued`). Like explicit steering, this refuses messages while
  waiting for approval or input.

Both explicit modes and the default return `delivery: new_turn` when the
session is idle, completed, interrupted, or failed. They continue the same
session with its agent and model.

The result includes `message_id` and `cursor`. Pass the cursor to
`get_session_status` to see what happens after the send. Its `queued_messages`
field lists every message on the session still waiting for its turn, whether
queued through the bridge or in T3 Code. Each has `state` `waiting`, to run
after the active turn, or `held` after a stop, until `control_session`
resumes the queue; `control_session` reports the queue the same way. Queued
messages wait on the T3
server, so they survive a bridge restart. Drop them with `control_session`, or
edit or remove them in T3 Code. Once a queued message starts, it leaves the list and appears in the session history. An
archived or deleted session is reported as not found.

## Controlling work

`control_session` takes `server_id`, `session_id`, and an `action`. Each result
reports `result`, `dropped_message_ids`, the observed `state`, the updated
`queued_messages` (each `waiting` to run after the active turn, or `held`), and
a status `cursor`.

- `stop` is T3 Code's Stop. It requests provider interruption, including while
  the session is starting or the agent is waiting for approval or input. As in
  the UI, queued messages are held instead of starting next. The session and
  history remain available; send another message to continue. Providers use
  their existing cancellation behavior for tools and subprocesses; some close
  the provider runtime and reopen it on the next message. `stop_requested`
  confirms command acceptance, and `state` may still be active; use
  `get_session_status` to confirm settlement or see provider errors.
  `already_inactive` means no running work remained when checked. Work that is
  not a run T3 can stop, such as a subagent's own session, returns
  `BridgeError` with `code: interrupt_not_applicable`.
- `resume_queue` releases held messages, as the UI's resume does, so they run
  in order (`queue_resumed`). With nothing held it sends nothing and returns
  `nothing_held`.
- `drop_queued` deletes queued messages: all of them, or only those in
  `message_ids`. Every listed ID must be in `queued_messages`; an unknown ID,
  or one that already started or was dropped, fails the call with
  `code: not_queued` and nothing is dropped. If a message starts while the
  bridge is dropping several, the error names the ones already dropped. Only
  drop messages at the user's request.

Queued messages are listed in the order they will run, each with its first
500 characters of `text`. These actions take exactly one message in
`message_ids`:

- `edit_queued` replaces its text with `text`.
- `move_queued` moves it in front of `before_message_id`, or to the end of the
  queue without one.
- `send_queued_now` sends it into the running turn as steering, like the UI's
  Send now. It needs a running turn; otherwise it fails with
  `code: message_not_applicable`.

A message that already started or was dropped fails with `code: not_queued`
and nothing changes.

Steering over a pending question or approval returns
`code: message_not_applicable` and `state: waiting`.

## Usage analytics

`get_usage` reads the same provider history and prices as **Usage** in T3 Code.
It includes work outside T3. Omit `server_id` to merge all enabled paired
servers, or pass an id from `list_projects` to select one. Shared history
(including the same Cursor account on multiple machines) counts once, using
T3's existing source ownership rules. Errors from individual servers appear
in `servers`; other servers still contribute.

Pass explicit `since_day`, `until_day` and `time_zone`. Daily dates are inclusive
calendar dates in that IANA timezone, regardless of the server's timezone.
For today, pass the same date twice. For this week, pass your intended week's
first date through today. For the last 30 calendar days, start 29 days before
today. This example reports September 2026 usage by provider and model:

```json
{
  "since_day": "2026-09-01",
  "until_day": "2026-09-30",
  "time_zone": "America/Chicago",
  "group_by": ["provider", "model"]
}
```

`providers` filters exact provider kinds: `codex`, `claude`, `grok`, `cursor`,
`opencode`, or `antigravity`. `models` filters exact, case-sensitive model IDs
from the returned groups. Provider means the agent runtime, not a configured
agent/account ID or the company serving the model. Project, thread, individual
agent, and account attribution are not available in the canonical usage data.

Omit `group_by` for totals only, or combine `provider`, `model`, and one of
`day` or `hour`. Use `["day"]` for a trend or `["day", "provider"]` to compare
providers over time. Only periods with observed records have groups. Daily
queries accept up to 3660 calendar days; older history is available only while
its underlying records remain available on the server.

Hourly queries require `resolution: "hour"`, `since_time` and `until_time` as
ISO 8601 instants with `Z` or an explicit offset, spanning at most 24 hours.
The first instant is inclusive and the last is exclusive. The dates must match
these instants in `time_zone`. Buckets are fixed 60-minute periods anchored at
`since_time`, with a potentially shorter last period. Their `hour` labels are
UTC instants, so repeated local hours during daylight-saving transitions stay
distinct. For example, a rolling 24-hour breakdown:

```json
{
  "since_day": "2026-09-28",
  "until_day": "2026-09-29",
  "time_zone": "America/Chicago",
  "resolution": "hour",
  "since_time": "2026-09-28T12:00:00-05:00",
  "until_time": "2026-09-29T12:00:00-05:00",
  "group_by": ["hour", "provider"]
}
```

`totals` always covers the entire filtered window. `groups` returns up to
`limit` entries (default 50, maximum 100), in stable dimension order. Pass
`next_offset` as `offset` with the same query to get the next page. Each call
reads current history; pages are not a frozen snapshot.

Token and cost fields in `totals` and each group's `metrics` mean:

| Field                 | Meaning                                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uncachedInputTokens` | Input processed without reading or creating a cache.                                                                                                     |
| `cachedInputTokens`   | Cache-read input.                                                                                                                                        |
| `cacheCreationTokens` | Cache-write input, disjoint from the other input counts.                                                                                                 |
| `outputTokens`        | Output including reasoning.                                                                                                                              |
| `reasoningTokens`     | Reported reasoning, already included in output; never add it again.                                                                                      |
| `totalTokens`         | All three input counts plus output.                                                                                                                      |
| `costUsd`             | API-equivalent USD, not subscription spending. Server custom prices override automatic pricing; otherwise provider-reported cost or LiteLLM rates apply. |
| `cacheSavingsUsd`     | Cache-read savings compared with full input rates, where rates are available.                                                                            |
| `records`             | Canonical deduplicated usage records; not necessarily turns or messages.                                                                                 |
| `unpricedRecords`     | Records counted in tokens but excluded from cost because rates are unknown. Zero cost can mean unknown.                                                  |
| `sessions`            | Distinct contributing native sessions per source. `null` for model filters or model/time groups, where distinct counts cannot be recovered from buckets. |

A zero token field does not establish whether a provider reported it. Missing
or unrecognized usage is not estimated from conversation text. Inspect each
server's `sources`, `pricing`, `error`, and `contract_version`, plus
`contract_mismatches`, to assess coverage. Sources report missing/partial/failed
reads, scanned and skipped files, and explanatory messages. `malformedRecords`
is currently not a comprehensive count of missing usage. Incompatible server
contracts are excluded; `duplicate_sources` identifies overlap removed from
the merge, and `contributing_servers` identifies servers that supplied records.

The tool does not run agents, change settings, enable provider access, or
explicitly refresh model rates. Normal usage reads may warm the server's
existing scan and pricing caches.
