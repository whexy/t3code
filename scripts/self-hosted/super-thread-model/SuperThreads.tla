----------------------------- MODULE SuperThreads -----------------------------
(***************************************************************************)
(* Super threads (docs/internals/super-threads.md). A super thread S on    *)
(* environment E1 is an upstream thread group, SG (id super-<S>), plus S   *)
(* as its coordinator. Membership is each thread's own group field, on the *)
(* thread's own environment; nothing else records it. A launch in the      *)
(* group (t3_thread_launch here or in a linked environment E2, and         *)
(* create_threads, by S, a member, or a subagent below either) puts the    *)
(* new thread in SG. The model plays each such launch as S's own, since    *)
(* the steps are the same. Upstream's sidebar shows the group; settling    *)
(* its heading settles the threads under it one by one.                    *)
(*                                                                         *)
(* Threads: S, the super thread on E1. L, a child S launches locally, and  *)
(* L2, the thread a retry of that launch starts after an E1 crash (the     *)
(* launch id derives from the provider session, which a restart replaces). *)
(* R, a child S launches in E2, and R2, the thread the agent's retry       *)
(* starts there after an E1 crash. D, a subagent (delegate_task or native) *)
(* of S. O, an outside thread on E1 that a person may add to the group.    *)
(*                                                                         *)
(* People (and agents, through upstream's group tools) can add a thread to *)
(* SG, take one out, or move S out; the ghost `touched` marks threads      *)
(* whose group a person decided.                                           *)
(*                                                                         *)
(* A member's run finishing or starting to wait for the person wakes S:    *)
(* the report waits in owed until E1 hears it (a remote one only while E2  *)
(* is reachable), then starts a run on an idle S, queues one behind a busy *)
(* S, or joins the wake still queued. Any settle of S cancels a queued     *)
(* wake. S's agent can also set an alarm on S, which rings at any time     *)
(* while set (the server times it; the model lets it ring whenever).      *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    MaxCrashes,     \* E1 server crashes (a launch handler in flight dies)
    MaxRetries,     \* launch retries by the agent, with the same clientRequestId
    MaxMessages,    \* messages to threads: each starts a run and unsettles the thread
    MaxOutages,     \* times E2 becomes unreachable from E1 and the client
    MaxCascades,    \* times the person settles the group's heading
    MaxWakes,       \* member outcomes that report a wake to S
    MaxRings,       \* times S's alarm comes due
    MaxMoves,       \* group changes a person makes (add O, take a member out, move S out)
    E2GroupsOn,              \* Thread groups is on in E2 (E1 must have it for a super thread)
    CreateInGroup,           \* a local launch creates the thread already in SG (thread.create's group)
    LaunchOnlyMembership,    \* no fork code but a launch in the group writes SG on a thread
    ExcludeDelegates,        \* subagents never join
    CoordinatorRejoins,      \* a launch by the group puts S back in SG before it creates the thread
    ReplayRemoteLaunch,      \* a remote launch is written down before it goes; E1 replays it, and its join, until it lands
    WakeByGroup,             \* SuperThreadMemberWatch finds the super thread from the member's group id
    WakeSkipsSettled,        \* the wake command checks S's settled state under S's command lock
    FoldWakes,               \* an outcome while a wake is queued joins it instead of queuing another
    AlarmSkipsSettled,       \* the alarm's ring checks S's settled state under S's command lock
    AlarmWaitsForIdle        \* the alarm rings only while S has no unfinished run, queued ones included

Threads  == {"S", "L", "L2", "R", "R2", "D", "O"}
Locals   == {"L", "L2"}               \* launched here: t3_thread_launch or create_threads
Remotes  == {"R", "R2"}               \* launched in E2 through a forwarded t3_thread_launch
Children == Locals \cup Remotes       \* what the group launches
Active   == {"S", "L", "L2", "R", "R2", "D", "O"} \* threads whose runs the model plays out
Env(t)   == IF t \in Remotes THEN "E2" ELSE "E1"
GroupsOn(e) == e = "E1" \/ E2GroupsOn
\* The thread an agent's retry starts after an E1 crash replaced its provider session.
Successor(c) == IF c = "L" THEN "L2" ELSE "R2"
Phases   == {"idle", "working", "input"}   \* idle with a run behind it is done
\* "SG": the super thread's group. "G": any other group (one a person made, or upstream's new one).
Groups   == {"none", "SG", "G"}

VARIABLES
    exists,     \* the thread row exists on its environment
    settled,    \* settledOverride = "settled"
    phase,      \* the latest run's state
    group,      \* each thread's group, kept on its own environment
    lpc,        \* each launch call: none, step1, step2, step3, failed, crashed, done, abandoned, replaced
    pending,    \* remote launches written down on S and not yet ended (pendingLaunches)
    rpc,        \* E1's replay of each pending launch: none, or join once E2 answered
    retries, crashes, msgs, outages, adopts, cascades, moves,
    reach2,     \* E2 reachable from E1 and from the client
    cstate,     \* the client's heading settle: idle or sending
    targets,    \* threads the heading settle still has to settle
    touched,    \* ghost: threads whose group a person decided
    launched,   \* ghost: S has started a launch
    coordOut,   \* ghost: a person moved S out of SG and no launch has put it back since
    headerTouched, \* ghost: unsettling S changed a member
    owed,       \* members whose outcome E1 has yet to turn into a wake of S
    queuedWake, \* wake runs queued on S behind its current run
    wakes,      \* member outcomes reported so far
    badWake,    \* ghost: a member's outcome or the alarm reopened a settled S or started work on it
    unheard,    \* ghost: a silenced local member's outcome reached nobody
    alarm,      \* S's alarm is set
    rings       \* times the alarm came due so far

vars == <<exists, settled, phase, group, lpc, pending, rpc, retries, crashes, msgs, outages,
          adopts, cascades, moves, reach2, cstate, targets, touched, launched, coordOut,
          headerTouched, owed, queuedWake, wakes, badWake, unheard, alarm, rings>>

TypeOK ==
    /\ exists \in [Threads -> BOOLEAN]
    /\ settled \in [Threads -> BOOLEAN]
    /\ phase \in [Threads -> Phases]
    /\ group \in [Threads -> Groups]
    /\ lpc \in [Children -> {"none", "step1", "step2", "step3", "failed", "crashed", "done",
                              "abandoned", "replaced"}]
    /\ pending \subseteq Remotes /\ rpc \in [Remotes -> {"none", "join"}]
    /\ cstate \in {"idle", "sending"}
    /\ targets \subseteq Threads /\ touched \subseteq Threads
    /\ owed \subseteq Threads /\ queuedWake \in Nat /\ wakes \in Nat
    /\ alarm \in BOOLEAN /\ rings \in Nat

Init ==
    /\ exists = [t \in Threads |-> t \in {"S", "O"}]
    /\ settled = [t \in Threads |-> FALSE]
    \* A super thread starts with its first message (draft send or the bridge's task).
    /\ phase = [t \in Threads |-> IF t = "S" THEN "working" ELSE "idle"]
    \* S joins its group at its first launch, so the group takes its generated title.
    /\ group = [t \in Threads |-> "none"]
    /\ lpc = [c \in Children |-> "none"]
    /\ pending = {} /\ rpc = [c \in Remotes |-> "none"]
    /\ retries = 0 /\ crashes = 0 /\ msgs = 0 /\ outages = 0 /\ adopts = 0 /\ cascades = 0
    /\ moves = 0
    /\ reach2 = TRUE
    /\ cstate = "idle" /\ targets = {}
    /\ touched = {} /\ launched = FALSE /\ coordOut = FALSE
    /\ headerTouched = FALSE
    /\ owed = {} /\ queuedWake = 0 /\ wakes = 0 /\ badWake = FALSE /\ unheard = FALSE
    /\ alarm = FALSE /\ rings = 0

Held(t) == exists[t] /\ (Env(t) = "E1" \/ reach2)

\* A member never alerts the person itself: it is in a super group, is not the coordinator, and its
\* machine has Thread groups on (isSuperThreadMember).
Silenced(t) == group[t] = "SG" /\ t # "S" /\ GroupsOn(Env(t))

\* ---------------------------------------------------------------------------
\* Launches (apps/server/src/mcp/toolkits/project/handlers.ts t3_thread_launch,
\* McpToolAccess.afterForwarding for a forwarded launch, delegate_task).
\* ---------------------------------------------------------------------------
\* A launch may carry no first message (t3_thread_launch without message, create_threads without
\* prompt): the thread then exists with no run. A replayed launch changes nothing.
Create(c, g) ==
    IF exists[c]
      THEN UNCHANGED <<exists, phase, group>>
      ELSE /\ exists' = [exists EXCEPT ![c] = TRUE]
           /\ group' = [group EXCEPT ![c] = g]
           /\ \/ phase' = [phase EXCEPT ![c] = "working"]
              \/ UNCHANGED phase

wvars == <<owed, queuedWake, wakes, badWake, unheard, alarm, rings>>
cvars == <<cascades, cstate, targets, headerTouched, wvars>>
rvars == <<pending, rpc>>
pvars == <<moves, touched, coordOut>>

\* superThreadLaunchGroup: S rejoins SG (expectedGroup: its current group) before the launch.
StartLaunch(c) ==
    /\ c \in {"L", "R"} /\ lpc[c] = "none"
    /\ lpc' = [lpc EXCEPT ![c] = "step1"]
    /\ launched' = TRUE
    /\ IF CoordinatorRejoins
         THEN /\ group' = [group EXCEPT !["S"] = "SG"] /\ coordOut' = FALSE
         ELSE UNCHANGED <<group, coordOut>>
    /\ UNCHANGED <<exists, settled, phase, retries, crashes, msgs, outages, adopts, reach2,
                   moves, touched>>
    /\ UNCHANGED cvars /\ UNCHANGED rvars

\* A retry after a failed call goes through the same rejoin; so does L2's or R2's first step.
LocalStep1(c) ==
    /\ c \in Locals /\ lpc[c] = "step1"
    /\ Create(c, IF CreateInGroup THEN "SG" ELSE "none")
    /\ lpc' = [lpc EXCEPT ![c] = "step2"]
    /\ UNCHANGED <<settled, retries, crashes, msgs, outages, adopts, reach2, launched>>
    /\ UNCHANGED pvars /\ UNCHANGED cvars /\ UNCHANGED rvars

\* SpawnGroup.groupSpawnedThread: upstream joins the child to its launcher's group, with
\* expectedGroup null, so a child already in a group stays there. A child that follows S into a
\* group a person chose follows that person's decision.
UpstreamJoin(c) ==
    IF group[c] = "none" /\ group["S"] # "none" /\ GroupsOn(Env(c)) /\ (Env(c) = "E1" \/ reach2)
      THEN /\ group' = [group EXCEPT ![c] = group["S"]]
           /\ touched' = IF group["S"] = "SG" THEN touched ELSE touched \cup {c}
      ELSE UNCHANGED <<group, touched>>

LocalStep2(c) ==
    /\ c \in Locals /\ lpc[c] = "step2"
    /\ UpstreamJoin(c)
    /\ lpc' = [lpc EXCEPT ![c] = "done"]
    /\ UNCHANGED <<exists, settled, phase, retries, crashes, msgs, outages, adopts, reach2,
                   launched, moves, coordOut>>
    /\ UNCHANGED cvars /\ UNCHANGED rvars

\* With ReplayRemoteLaunch, S writes the launch down before it forwards it.
RemotePending(c) ==
    /\ ReplayRemoteLaunch /\ c \in Remotes /\ lpc[c] = "step1" /\ c \notin pending
    /\ pending' = pending \cup {c}
    /\ UNCHANGED <<exists, settled, phase, group, lpc, rpc, retries, crashes, msgs, outages,
                   adopts, reach2, launched>> /\ UNCHANGED pvars /\ UNCHANGED cvars

\* The forwarded launch runs on E2, which creates the thread ungrouped; E1 learns its id only from
\* the result. A call that fails may still have made the thread there, so its pending launch stays.
RemoteLaunch(c) ==
    /\ c \in Remotes /\ lpc[c] = "step1" /\ (ReplayRemoteLaunch => c \in pending)
    /\ IF reach2
         THEN /\ Create(c, "none") /\ lpc' = [lpc EXCEPT ![c] = "step2"]
         ELSE /\ lpc' = [lpc EXCEPT ![c] = "failed"]
              /\ \/ Create(c, "none")
                 \/ UNCHANGED <<exists, phase, group>>
    /\ UNCHANGED <<settled, pending, rpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched>> /\ UNCHANGED pvars
    /\ UNCHANGED cvars

\* recordForwardedLaunch: joins the thread to SG there (t3_thread_group, refused for a thread
\* already in a group or while Thread groups is off there), then ends the pending launch. A join
\* that cannot reach E2 leaves the launch pending, and E1 replays it until E2 answers.
RemoteJoin(c) ==
    /\ c \in Remotes /\ lpc[c] = "step2"
    /\ IF reach2
         THEN /\ group' = IF group[c] = "none" /\ E2GroupsOn
                            THEN [group EXCEPT ![c] = "SG"] ELSE group
              /\ pending' = pending \ {c}
         ELSE UNCHANGED <<group, pending>>
    /\ lpc' = [lpc EXCEPT ![c] = "step3"]
    /\ UNCHANGED <<exists, settled, phase, rpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched>> /\ UNCHANGED pvars /\ UNCHANGED cvars

\* afterForwarding's upstream join, after the fork's.
RemoteStep3(c) ==
    /\ c \in Remotes /\ lpc[c] = "step3"
    /\ UpstreamJoin(c)
    /\ lpc' = [lpc EXCEPT ![c] = "done"]
    /\ UNCHANGED <<exists, settled, phase, rvars, retries, crashes, msgs, outages, adopts,
                   reach2, launched, moves, coordOut>> /\ UNCHANGED cvars

\* replayPendingLaunches: for a pending launch whose handler is gone (a restart, or a join that
\* could not reach E2), E1 resends it with the same scoped request id; E2 answers with the thread
\* it already created, or creates it now. E2 may refuse a launch it never accepted, which ends it.
ReplayLaunch(c) ==
    /\ c \in pending /\ rpc[c] = "none" /\ lpc[c] \notin {"step1", "step2"} /\ reach2
    /\ \/ Create(c, "none") /\ rpc' = [rpc EXCEPT ![c] = "join"] /\ UNCHANGED pending
       \/ ~exists[c] /\ pending' = pending \ {c} /\ UNCHANGED <<exists, phase, group, rpc>>
    /\ UNCHANGED <<settled, lpc, retries, crashes, msgs, outages, adopts, reach2, launched>>
    /\ UNCHANGED pvars /\ UNCHANGED cvars

ReplayJoin(c) ==
    /\ rpc[c] = "join" /\ reach2
    /\ group' = IF group[c] = "none" /\ E2GroupsOn THEN [group EXCEPT ![c] = "SG"] ELSE group
    /\ pending' = pending \ {c}
    /\ rpc' = [rpc EXCEPT ![c] = "none"]
    /\ UNCHANGED <<exists, settled, phase, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched>> /\ UNCHANGED pvars /\ UNCHANGED cvars

\* E1 restarts: every launch handler and replay in flight on it dies, and the agent's call fails.
CrashE1 ==
    /\ crashes < MaxCrashes
    /\ \/ \E c \in Children : lpc[c] \in {"step1", "step2", "step3"}
       \/ \E c \in Remotes : rpc[c] # "none"
    /\ crashes' = crashes + 1
    /\ lpc' = [c \in Children |-> IF lpc[c] \in {"step1", "step2", "step3"} THEN "crashed"
                                   ELSE lpc[c]]
    /\ rpc' = [c \in Remotes |-> "none"]
    /\ UNCHANGED <<exists, settled, phase, group, pending, retries, msgs, outages, adopts,
                   reach2, launched>> /\ UNCHANGED pvars /\ UNCHANGED cvars

\* A retry with the same clientRequestId. After an E2 outage the agent's provider session is the
\* same, so E2 replays the same launch. After an E1 crash the resumed agent has a new provider
\* session, which scopes both a local launch id and a forwarded request id, so the retry is a new
\* thread: L2 or R2.
Retry(c) ==
    /\ retries < MaxRetries
    /\ retries' = retries + 1
    /\ \/ /\ lpc[c] = "failed"
          /\ lpc' = [lpc EXCEPT ![c] = "step1"]
       \/ /\ lpc[c] = "crashed" /\ c \in {"L", "R"} /\ lpc[Successor(c)] = "none"
          /\ lpc' = [lpc EXCEPT ![c] = "replaced", ![Successor(c)] = "step1"]
    /\ IF CoordinatorRejoins
         THEN /\ group' = [group EXCEPT !["S"] = "SG"] /\ coordOut' = FALSE
         ELSE UNCHANGED <<group, coordOut>>
    /\ UNCHANGED <<exists, settled, phase, crashes, msgs, outages, adopts, reach2, launched,
                   moves, touched>> /\ UNCHANGED cvars /\ UNCHANGED rvars

GiveUp(c) ==
    /\ lpc[c] \in {"failed", "crashed"}
    /\ lpc' = [lpc EXCEPT ![c] = "abandoned"]
    /\ UNCHANGED <<exists, settled, phase, group, retries, crashes, msgs, outages, adopts,
                   reach2, launched>> /\ UNCHANGED pvars /\ UNCHANGED cvars /\ UNCHANGED rvars

DelegateTask ==
    /\ ~exists["D"]
    /\ exists' = [exists EXCEPT !["D"] = TRUE]
    /\ phase' = [phase EXCEPT !["D"] = "working"]
    /\ group' = IF ExcludeDelegates THEN group ELSE [group EXCEPT !["D"] = "SG"]
    /\ UNCHANGED <<settled, lpc, retries, crashes, msgs, outages, adopts, reach2, launched>>
    /\ UNCHANGED pvars /\ UNCHANGED cvars /\ UNCHANGED rvars

\* Only possible without LaunchOnlyMembership: fork code that writes SG on a thread no launch made.
Adopt ==
    /\ ~LaunchOnlyMembership /\ adopts < 1 /\ group["O"] = "none"
    /\ adopts' = adopts + 1
    /\ group' = [group EXCEPT !["O"] = "SG"]
    /\ UNCHANGED <<exists, settled, phase, lpc, retries, crashes, msgs, outages, reach2,
                   launched>> /\ UNCHANGED pvars /\ UNCHANGED cvars /\ UNCHANGED rvars

\* ---------------------------------------------------------------------------
\* A person's group actions (upstream's dialog, drag, heading menu, or an agent's group tool).
\* ---------------------------------------------------------------------------
PersonAdd ==
    /\ moves < MaxMoves /\ group["O"] = "none"
    /\ moves' = moves + 1
    /\ group' = [group EXCEPT !["O"] = "SG"]
    /\ touched' = touched \cup {"O"}
    /\ UNCHANGED <<exists, settled, phase, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched, coordOut>> /\ UNCHANGED cvars /\ UNCHANGED rvars

PersonRemove(t) ==
    /\ moves < MaxMoves /\ t \in Children \cup {"O"} /\ Held(t) /\ group[t] = "SG"
    /\ moves' = moves + 1
    /\ group' = [group EXCEPT ![t] = "none"]
    /\ touched' = touched \cup {t}
    /\ UNCHANGED <<exists, settled, phase, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched, coordOut>> /\ UNCHANGED cvars /\ UNCHANGED rvars

MoveCoordinator ==
    /\ moves < MaxMoves /\ group["S"] = "SG"
    /\ moves' = moves + 1
    /\ \E g \in {"none", "G"} : group' = [group EXCEPT !["S"] = g]
    /\ coordOut' = TRUE
    /\ UNCHANGED <<exists, settled, phase, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched, touched>> /\ UNCHANGED cvars /\ UNCHANGED rvars

\* ---------------------------------------------------------------------------
\* Runs and settlement on the servers (Orchestrator dispatchMessage clears
\* settledOverride; ThreadSettlementService auto-settles idle threads).
\* ---------------------------------------------------------------------------
Message(t) ==
    /\ t \in Active /\ exists[t] /\ msgs < MaxMessages
    /\ msgs' = msgs + 1
    /\ phase' = [phase EXCEPT ![t] = "working"]
    /\ settled' = [settled EXCEPT ![t] = FALSE]
    /\ UNCHANGED <<exists, group, lpc, retries, crashes, outages, adopts, reach2,
                   launched, cascades, cstate, targets, headerTouched>>
    /\ UNCHANGED pvars /\ UNCHANGED wvars /\ UNCHANGED rvars

\* Who hears a member's outcome. Here: with WakeByGroup, the watch reads the member's group;
\* otherwise it knows only the threads S launched. In E2: the runs S started there, which it
\* follows (the model lets any of them report, a superset).
Heard(t) ==
    IF Env(t) = "E2"
      THEN t \in Remotes
      ELSE IF WakeByGroup THEN group[t] = "SG" /\ t # "S" ELSE t \in Locals

\* A member's run starting to wait for the person, or finishing, reports a wake of S
\* (SuperThreadMemberWatch: its event here, or its follower there).
Report(t) ==
    IF Heard(t)
      THEN /\ IF wakes < MaxWakes
                THEN owed' = owed \cup {t} /\ wakes' = wakes + 1
                ELSE UNCHANGED <<owed, wakes>>
           /\ UNCHANGED unheard
      ELSE /\ unheard' = (unheard \/ (Silenced(t) /\ Env(t) = "E1"))
           /\ UNCHANGED <<owed, wakes>>

Progress(t) ==
    /\ t \in Active /\ exists[t] /\ phase[t] # "idle"
    /\ phase' = [phase EXCEPT ![t] = IF @ = "input" THEN "working" ELSE "input"]
    /\ IF phase[t] = "working" THEN Report(t) ELSE UNCHANGED <<owed, wakes, unheard>>
    /\ UNCHANGED <<exists, settled, group, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched, queuedWake, badWake, alarm, rings>>
    /\ UNCHANGED <<cascades, cstate, targets, headerTouched>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars

Finish(t) ==
    /\ t \in Active /\ exists[t] /\ phase[t] = "working"
    /\ phase' = [phase EXCEPT ![t] = "idle"]
    /\ Report(t)
    /\ UNCHANGED <<exists, settled, group, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched, queuedWake, badWake, alarm, rings>>
    /\ UNCHANGED <<cascades, cstate, targets, headerTouched>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars

\* Settling S, by hand or automatically, cancels its queued automatic runs (thread.settle).
AutoSettle(t) ==
    /\ t \in Active \ {"O"} /\ exists[t] /\ phase[t] = "idle" /\ ~settled[t]
    /\ settled' = [settled EXCEPT ![t] = TRUE]
    /\ queuedWake' = IF t = "S" THEN 0 ELSE queuedWake
    /\ UNCHANGED <<exists, phase, group, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched, owed, wakes, badWake, unheard, alarm, rings>>
    /\ UNCHANGED <<cascades, cstate, targets, headerTouched>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars

\* E1 turns a reported outcome into the super_thread.member.wake command, which the orchestrator
\* decides under S's lock: nothing on a settled S, a line added to a queued wake, or a new wake
\* that dispatchMessage starts on an idle S or queues behind a busy one.
Deliver(m) ==
    /\ m \in owed /\ (Env(m) = "E1" \/ reach2)
    /\ owed' = owed \ {m}
    /\ IF settled["S"] /\ WakeSkipsSettled
         THEN UNCHANGED <<settled, phase, queuedWake, badWake>>
       ELSE IF queuedWake > 0 /\ FoldWakes
         THEN UNCHANGED <<settled, phase, queuedWake, badWake>>
       ELSE /\ settled' = [settled EXCEPT !["S"] = FALSE]
            /\ badWake' = (badWake \/ settled["S"])
            /\ IF phase["S"] = "idle" /\ queuedWake = 0
                 THEN /\ phase' = [phase EXCEPT !["S"] = "working"] /\ UNCHANGED queuedWake
                 ELSE /\ queuedWake' = queuedWake + 1 /\ UNCHANGED phase
    /\ UNCHANGED <<exists, group, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched, wakes, unheard, alarm, rings>>
    /\ UNCHANGED <<cascades, cstate, targets, headerTouched>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars

\* S's agent sets or clears its alarm during one of its turns (super_thread_alarm).
ToggleAlarm ==
    /\ phase["S"] = "working"
    /\ alarm' = ~alarm
    /\ UNCHANGED <<exists, settled, phase, group, lpc, retries, crashes, msgs, outages, adopts,
                   reach2, launched, owed, queuedWake, wakes, badWake, unheard, rings>>
    /\ UNCHANGED <<cascades, cstate, targets, headerTouched>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars

\* The alarm comes due and E1 sends super_thread.alarm.ring, which planAlarmRing decides under S's
\* lock: nothing on a settled S or one with an unfinished run, otherwise a wake started on S.
Ring ==
    /\ alarm /\ rings < MaxRings
    /\ rings' = rings + 1
    /\ IF \/ settled["S"] /\ AlarmSkipsSettled
          \/ (phase["S"] # "idle" \/ queuedWake > 0) /\ AlarmWaitsForIdle
         THEN UNCHANGED <<settled, phase, queuedWake, badWake>>
       ELSE /\ settled' = [settled EXCEPT !["S"] = FALSE]
            /\ badWake' = (badWake \/ settled["S"])
            /\ IF phase["S"] = "idle" /\ queuedWake = 0
                 THEN /\ phase' = [phase EXCEPT !["S"] = "working"] /\ UNCHANGED queuedWake
                 ELSE /\ queuedWake' = queuedWake + 1 /\ UNCHANGED phase
    /\ UNCHANGED <<exists, group, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched, owed, wakes, unheard, alarm>>
    /\ UNCHANGED <<cascades, cstate, targets, headerTouched>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars

\* S's run ends and its next queued run starts.
StartQueued ==
    /\ queuedWake > 0 /\ phase["S"] = "idle"
    /\ queuedWake' = queuedWake - 1
    /\ phase' = [phase EXCEPT !["S"] = "working"]
    /\ badWake' = (badWake \/ settled["S"])
    /\ UNCHANGED <<exists, settled, group, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched, owed, wakes, unheard, alarm, rings>>
    /\ UNCHANGED <<cascades, cstate, targets, headerTouched>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars

\* The person settles or unsettles one launched thread's row by hand. The coordinator's row
\* settles like AutoSettle and unsettles like UnsettleHeader.
ToggleRow(t) ==
    /\ t \in Children \cup {"D"} /\ Held(t)
    /\ settled' = [settled EXCEPT ![t] = ~@]
    /\ UNCHANGED <<exists, phase, group, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched, cascades, cstate, targets, headerTouched, wvars>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars

Outage ==
    /\ \/ reach2 /\ outages < MaxOutages /\ outages' = outages + 1 /\ reach2' = FALSE
       \/ ~reach2 /\ reach2' = TRUE /\ UNCHANGED outages
    /\ UNCHANGED <<exists, settled, phase, group, lpc, retries, crashes, msgs, adopts,
                   launched>> /\ UNCHANGED pvars /\ UNCHANGED cvars /\ UNCHANGED rvars

\* ---------------------------------------------------------------------------
\* Upstream's heading settle: the client settles every unsettled thread it holds under the group's
\* heading, one thread.settle each, with no confirmation.
\* ---------------------------------------------------------------------------
UnderHeading(t) == Held(t) /\ group[t] = "SG" /\ GroupsOn(Env(t)) /\ ~settled[t]

PlanSettle ==
    /\ cstate = "idle" /\ cascades < MaxCascades /\ \E t \in Threads : UnderHeading(t)
    /\ cascades' = cascades + 1
    /\ targets' = {t \in Threads : UnderHeading(t)}
    /\ cstate' = "sending"
    /\ UNCHANGED <<exists, settled, phase, group, lpc, retries, crashes, msgs, outages, adopts,
                   reach2, launched, headerTouched>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars /\ UNCHANGED wvars

\* The client goes away mid-way.
StopCascade ==
    /\ cstate # "idle"
    /\ cstate' = "idle" /\ targets' = {}
    /\ UNCHANGED <<exists, settled, phase, group, lpc, retries, crashes, msgs, outages, adopts,
                   cascades, reach2, launched, headerTouched>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars /\ UNCHANGED wvars

\* The model lets it settle a busy thread too, a superset of the server, which refuses one.
SendSettle(t) ==
    /\ cstate = "sending" /\ t \in targets
    /\ targets' = targets \ {t}
    /\ cstate' = IF targets' = {} THEN "idle" ELSE "sending"
    /\ IF Env(t) = "E2" /\ ~reach2
         THEN UNCHANGED <<settled, queuedWake>>
         ELSE /\ settled' = [settled EXCEPT ![t] = TRUE]
              /\ queuedWake' = IF t = "S" THEN 0 ELSE queuedWake
    /\ UNCHANGED <<exists, phase, group, lpc, retries, crashes, msgs, outages, adopts, cascades,
                   reach2, launched, headerTouched, owed, wakes, badWake, unheard, alarm, rings>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars

\* Unsettling S by hand or with a message touches S alone; the ghost records any member it changed.
UnsettleHeader ==
    /\ settled["S"]
    /\ settled' = [settled EXCEPT !["S"] = FALSE]
    /\ headerTouched' = (headerTouched \/ \E m \in Threads \ {"S"} : settled'[m] # settled[m])
    /\ UNCHANGED <<exists, phase, group, lpc, retries, crashes, msgs, outages, adopts, reach2,
                   launched, cascades, cstate, targets>>
    /\ UNCHANGED pvars /\ UNCHANGED rvars /\ UNCHANGED wvars

Next ==
    \/ \E c \in Children : StartLaunch(c) \/ Retry(c) \/ GiveUp(c)
                           \/ LocalStep1(c) \/ LocalStep2(c)
    \/ \E c \in Remotes : RemotePending(c) \/ RemoteLaunch(c) \/ RemoteJoin(c) \/ RemoteStep3(c)
                          \/ ReplayLaunch(c) \/ ReplayJoin(c)
    \/ CrashE1
    \/ DelegateTask \/ Adopt
    \/ PersonAdd \/ MoveCoordinator \/ \E t \in Threads : PersonRemove(t)
    \/ \E t \in Threads : Message(t) \/ Progress(t) \/ Finish(t) \/ AutoSettle(t)
                          \/ ToggleRow(t) \/ SendSettle(t)
    \/ UnsettleHeader \/ Outage \/ PlanSettle \/ StopCascade
    \/ \E m \in Threads : Deliver(m)
    \/ StartQueued
    \/ ToggleAlarm \/ Ring

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------------------
\* Rules
\* ---------------------------------------------------------------------------
Quiescent ==
    /\ \A c \in Children : lpc[c] \in {"none", "done", "abandoned", "replaced"}
    /\ pending = {}
    /\ cstate = "idle"

\* A thread is in the super thread's group only as the coordinator, as a thread the group launched,
\* or because a person put it there. Subagents never are.
GroupOnlyByLaunchOrPerson ==
    \A t \in Threads : group[t] = "SG" => t = "S" \/ t \in Children \/ t \in touched

\* After the group launches, the coordinator is in its own group, unless a person has moved it out
\* since its last launch.
CoordinatorInGroup == (launched /\ ~coordOut) => group["S"] = "SG"

\* Unsettling the super thread never changes a member.
HeaderUnsettleKeepsMembers == ~headerTouched

\* Neither a member's outcome nor the alarm reopens a settled super thread or starts work on it; an
\* outcome shows in the sidebar instead.
WakeNeverReopens == ~badWake

\* Outcomes that arrive while S is busy reach it together, and the alarm adds none to a busy S: at
\* most one wake waits in its queue.
OneQueuedWake == queuedWake <= 1

\* A member on S's machine that does not alert the person reports to S instead.
SilencedLocalMemberHeard == ~unheard

\* Once nothing is in flight, every thread S launched is in its group, including a launch in the
\* linked environment that E1 crashed before joining, unless a person decided its group or its
\* machine has Thread groups off.
EveryLaunchJoins ==
    Quiescent =>
      \A c \in Children :
        (exists[c] /\ c \notin touched /\ GroupsOn(Env(c))) => group[c] = "SG"
=============================================================================
