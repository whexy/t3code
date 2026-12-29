# T3 Code MCP bridge

A headless T3 Code client that lets an MCP client such as ChatGPT start coding
sessions, find earlier ones, follow their progress, and send them follow-ups
without a T3 Code window open. One bridge can control several T3 servers. Each
server keeps running the agents; the bridge only asks it to, the same way the
web and mobile apps do.

It exposes these tools. The descriptions and input schemas that MCP clients
read, in [`src/tools.ts`](src/tools.ts), [`src/inspect.ts`](src/inspect.ts), and
[`src/usage.ts`](src/usage.ts), are the reference for each one.

- `list_projects`: projects on every enabled server, plus the agents and models
  each server offers, with each model's reasoning effort levels. An unreachable
  server is reported with an error, and the other servers still list.
- `inspect_project`: one project's repository identity, settings, checkout,
  branches, and worktrees on every server where it is registered.
- `create_project`: registers a folder or clones a repository on a selected server,
  returning `server_id` and `project_id` ready for `create_session`.
- `get_usage`: read-only historical token and API-equivalent cost analytics,
  with provider/model filters and daily or hourly breakdowns across servers.
  See [Usage analytics](#usage-analytics).
- `list_sessions`: existing sessions, most recently active first, including
  ones started in T3 Code. Filter by server, project, or a query that matches
  titles and message text.
- `create_session`: starts a new thread in a project with a task, and
  optionally an agent, model, and reasoning effort. Spoken names such as
  "Claude" or "opus" match. The optional `checkout` object chooses a branch or
  worktree. With `scratch: true` instead of a project, the session runs in the
  server's scratch folder.
- `create_super_thread`: starts a coordinator for one task that spans several
  projects or servers. Its agent launches the threads it needs, which join
  its thread group in the sidebar, and draws a task map. The server needs
  Settings → Labs → Thread groups on. It runs in the server's scratch folder
  unless given a `project_id`, and is followed like any session.
- `send_session_message`: sends a message into an existing session, which
  keeps its thread, history, agent, and model.
- `control_session`: stops the session's work (the turn, and any background
  commands and pull request watches left after it), resumes a held queue, or
  drops, edits, reorders, or sends queued messages now, as T3 Code's UI does.
- `update_session`: renames, pins, settles, snoozes, or archives a session, and
  their reverses, or switches the agent, model, and reasoning effort its next
  turns use.
- `get_session_status`: reports state, recent agent messages and tool
  activity, files changed, queued messages, and pending questions or approvals.
  Pass back the returned `cursor` to get only newer updates, and `wait: true`
  to hear when the agent finishes. See
  [Following a session](#following-a-session).
- `set_session_callback`: has the bridge POST a session's status to a URL when
  the agent's turn ends or it needs the user. See
  [Following a session](#following-a-session).
- `read_session_message`: reads the rest of a message that
  `get_session_status` or `read_session_history` cut short.
- `read_session_history`: the conversation, page by page from the newest back
  to the start.
- `respond_to_session`: submits the user's answers to a pending question, or
  their explicit decision on a pending approval.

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

`vp pack` in this directory bundles the bridge into `dist/`, entry `bin.mjs`,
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
  and a server whose token lacks the permission to manage access is left out
  until you re-pair it.
- **MCP endpoint** shows the URL to give your MCP client once you enter the
  public URL the bridge is reached at. In ChatGPT or Claude, add a custom
  connector with that URL and OAuth, leaving the client ID and secret empty.

Tokens from pairing last 30 days. The bridge renews each one about ten days
before it expires by pairing itself again on that server, which replaces the
old token and its entry in the server's Connections settings. The old entry
stays 15 minutes longer, so tool calls still using it can finish. The new token
keeps the permissions the old one held. Renewal needs the server to be
reachable and the token to hold the permission to manage access; a server whose
token lacks it cannot renew until re-paired. The admin page shows how long each
token has left, and `list_projects` warns during the last week, which means
renewal has been failing, so the chat can remind you. Re-pair with a new link
from the same server to refresh one by hand, or to grant permissions a token
lacks.

The bridge needs T3 Code with Orchestrator V2 on each server. A server running
an older version shows "Automatically disabled because the server is too old"
with its version. Its projects and sessions are hidden from the tools, and calls
that name it fail with that reason. Update T3 Code on that server, and the
bridge uses it again on the next call; there is nothing to re-enable. A server
too new for the bridge is hidden the same way until you update the bridge.

## Behavior to know

- A session uses the project's default agent, model, reasoning effort, and
  permission mode, as a new thread in the UI would. With full access, the agent can do anything the
  server's account can.
- Claude's `ultrathink` is not among the reasoning effort levels, because T3 Code
  applies it by writing it into the prompt. Write it in the task instead.
- `create_project` waits up to ten minutes for a clone, and `create_session` as
  long for a new worktree's setup. A timeout or lost connection may leave either
  running on the server.
- When `create_session` switches the project checkout to another branch, the
  switch stays even if the agent then fails to start.
- `update_session` applies its changes one at a time, in the order unarchive,
  model, title, pinned, snoozed, settled, archive. When one fails, the earlier
  ones stay. Unarchiving a session that is not archived counts as already done.
- An error with state `applied` or `registered` means the change went through and
  only a later step failed; `unknown` means the server did not confirm it. Check
  the session or project before repeating such a call.
- `inspect_project` matches a `repository` against each project's own repository
  first, then against a fork's upstream. It inspects at most 20 instances, reads
  at most 2,000 local and 2,000 remote branches of each, and removes credentials
  from remote URLs. `branch_query` also finds branches beyond the first 2,000.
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
  restarts, the bridge keeps trying it until the callback expires. If you remove
  the server or change its id, the bridge POSTs an `error` instead of a status.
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

## Usage analytics

`get_usage` reads the same provider history and prices as **Usage** in T3 Code,
including work outside T3. Without a `server_id` it merges every enabled server
and counts shared history, such as the same Cursor account on several machines,
once. The period is inclusive calendar dates in the time zone you pass, or an
exact hourly period of up to 24 hours. The tool's input schema lists the
providers it can filter by.

Costs are API-equivalent estimates, not subscription spending. Usage cannot be
split by project, thread, or account. When history looks incomplete, check each
server's `sources`, `pricing`, and `error`. The bridge waits up to 30 seconds
for sources that are still loading, such as a Cursor account; one that still
says `refreshing` did not finish in time, so its usage may be missing or
outdated. Ask again to get the rest.
