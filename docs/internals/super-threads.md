# Super threads

A super thread is a coordinator thread that launches threads in many projects and
environments to finish one task. Its threads form an upstream thread group, so
the sidebar keeps them together; the fork adds only the coordinator: the role
prompt, the task map, member wakes and the alarm.

This is a fork-only feature. Its code lives in its own files and touches upstream
files only through short seams, so the nightly rebase rarely conflicts.

## Decisions

- **Only a person appoints a super thread.** The role lives on the thread
  (`superThread`, schema in
  [`superThread.ts`](../../packages/contracts/src/superThread.ts)). Clients and
  the fork's MCP bridge (`apps/mcp`) can create one. No tool on the server's own
  `/mcp` can, so an agent inside T3 never turns into a coordinator by itself. A
  fork or subagent of a super thread is an ordinary thread: `ThreadForkService`
  and `makeSubagentChildThread` drop the field, and every check also requires a
  listed thread (`isSuperThreadCoordinator`), so a copy on an older subagent
  stays inert.
- **Its group is its membership.** The super thread's group id is
  `super-<superThreadId>`, so any server or client tells a member from its own
  row, with no lookup and no second record. Creating a super thread needs Thread
  groups on its machine and an id a group id can hold; `thread.create` refuses it
  otherwise, which also covers the bridge. Clients offer to turn the setting on.
- **A handoff changes the group id.** The coordinator's server locks the local roster in
  thread id order. It commits the role, membership and catch-up turn together. A demotion
  drops the role and gives the group an ordinary id. Group edits across machines are
  separate writes. The client moves linked members after appointment and before demotion
  so a failed move leaves a coordinator for members whose own alerts are suppressed.
- **Launches join the group in the same write.** `t3_thread_launch` and
  `create_threads` by the super thread, a member, or a subagent below either
  create the thread with the group in `thread.create`, so a crash never leaves a
  launch outside it. The group stays flat: a member's launch joins the super
  thread's group, never one of its own. `delegate_task` children and native
  subagents do not join; they stay inside the parent's view. A subagent copies
  its parent's group, so only a listed thread counts as a member
  (`memberSuperThread`). The super thread
  joins its group at its first launch, so the group takes its generated title,
  and rejoins at the next launch if a person moved it out.
- **Membership follows upstream groups.** People and agents add and remove
  threads with upstream's group actions and tools. A thread that leaves stops
  waking the super thread and alerts on its own again.
- **A linked launch joins after it returns.** The linked machine picks the thread
  id, so the super thread writes the launch down as pending before it goes, then
  joins the new thread to its group there with a forwarded `t3_thread_group`.
  A machine with Thread groups off, or too old for the tool, leaves the thread
  ungrouped; that answer is final. A launch or join the link drops stays pending
  and is replayed, after a restart too, with its original `clientRequestId`,
  which the super thread's own linked launch must carry. The linked machine
  scopes that key by this environment's link session, which a restart keeps, so
  it answers with the thread it already made instead of making a second one.
- **A member's outcome wakes the super thread.** When a run in the group completes,
  fails, or starts waiting for the person, and the super thread is on the same
  machine, the server queues one notice on it, as a finished `delegate_task`
  child wakes its parent. The `super_thread.member.wake` command decides it under
  the super thread's command lock, keyed by the outcome so a replay wakes it once.
  An outcome that arrives while a notice is still queued joins that notice, so a
  busy super thread gets one turn for all of them. A settled or archived super
  thread is not woken: settled means done. A run the super thread starts in a
  linked environment (launch or `t3_thread_send`) is recorded on the super thread
  and followed with the same wait `RemoteDelegation` uses, so a restart resumes
  it. That wait returns only when the run ends, so a linked member waiting for
  the person does not wake it.
- **An alarm covers work that can stall without an outcome.** A member can end
  its run while it still waits on background work it started; if that work
  hangs, no outcome ever comes. The super agent can set one alarm on its own
  thread (`super_thread_alarm`), stored on the super thread so it survives
  restarts. It rings once the super thread has been idle for its interval,
  counted from the later of when it was set and when the last run ended.
  `super_thread.alarm.ring` decides under the command lock like a member's wake.
  Settling silences it; only the agent sets or clears it.
- **Only the super thread alerts the person.** A member's outcomes already wake
  the super thread, so a member alerting too repeats news the person has no
  context for. Its own server reads that from the group id
  (`isSuperThreadMember`). The super thread ends its turn while members work, so
  the relay and the web notifier treat that completion as still running until no
  thread in its group is working or one waits for the person
  (`superThreadMembersHoldCompletion`). A linked member counts as working while
  its run is in `following`.
- **The task map is the super agent's, and read-only for people.** Super-thread-only
  MCP tools patch it by node and edge id and read it back. It lives on the thread,
  not in a run's plan artifact, because it must outlive any single run. Each patch
  carries a reason, kept in a short change log so clients can show what changed
  since a person last looked. A node links a thread here only if it is in the
  group; one in a linked environment is taken as given.
- **The agent picks the structure, the system draws it.** The agent chooses the
  nodes, groups, edges and words. Clients own the look and the layout: a lane per
  group, columns from `depends` edges, computed from ids and edges only so a status
  change never moves a node.
- **Threads outrank the agent on a node's state.** A linked thread that is working,
  waiting for the person or failed shows over the agent's status, so a map the agent
  forgot to update can't claim progress that isn't happening.
- **The conversation is the super thread's page.** The goal, the map and the group's
  threads not on the map live in a panel that opens only when the person asks: a
  right-panel surface on the web, the auxiliary pane on mobile. "Since you last
  looked" counts from the previous time that panel was on screen, kept per client.

## Migration and old clients

Super threads from before groups stored a member list. Once Thread groups is on for
a machine (at startup, and whenever the setting turns on), the server moves each
such super thread's recorded members here into its group, then the super thread
itself, and empties the list (`super_thread.members.migrated`) only once every move
landed; otherwise the next run tries again. The super thread moves last because the
group it leaves, which launches after the move to thread groups formed, names the
threads still to move. A member someone put in another group stays there; members
on other machines are left as they are. `superThread.members` stays on the wire,
always empty, because clients from before groups fail to decode a super thread
without it.

## Verification

The launch, membership, wake and settle rules are model-checked with TLA+.
See the `verify-super-threads` skill.
