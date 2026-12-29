# Super threads

A super thread coordinates one task that spans several projects or machines. You describe the goal.
Its agent starts threads where the work belongs and draws its plan as a task map. The super thread
and the threads it starts form one thread group, so they stay together in the sidebar.

## Start one

Super threads need **Settings → Labs → Thread groups** on the machine the super thread runs on. If
it's off, **New super thread** says so and offers a button that turns it on.

Open the command palette and choose **New super thread**. Describe the goal and send. The super
thread runs without a project, and its agent starts threads in your projects, including projects on
linked machines.

Only you can start a super thread. An agent can't turn its own thread into one.

The super thread's agent hands the work to the threads it starts instead of doing it itself. If your
own agent instructions or skills say how a super thread should coordinate, for example that it may
make small changes itself, the agent follows them.

## Hand off an existing group

Choose **New super thread** from the group menu. On web and desktop, choose a member
whose project, model and permissions the new thread should use. On mobile it uses the
first available member. For a group spanning machines, link the other machines to the
coordinator's machine first. Add instructions if you like, then choose **Start**.

If a member already knows the plan, open its menu when it's idle and choose
**Promote to super thread**. It keeps its conversation and workspace. In either case,
the coordinator reads the other threads, builds a task map and reports back to you.
If a thread can't move, for example because its machine is offline, you see an error and it
stays in the old group. Add it to the super thread's group later.

To take over again, choose **Demote to regular thread** on the idle coordinator.
The group and conversations stay together. The task map and alarms go away, and
members notify you directly again. You can now appoint another coordinator. If demoting fails
partway, choose it again to bring the remaining threads along.

## Its group

An existing group keeps its name. A new group takes the super thread's name.
Like any other thread group, you can pin, settle, snooze or reopen it from its heading.
Settling the group settles every thread in it. Settling the super thread's own row
settles only the super thread.

A thread belongs to the super thread while it's in that group. Threads the super thread starts join
it, and so do threads that those threads or their subagents start. Subagents and delegated tasks
stay inside the thread that started them. You can add a thread to the group or take one out like in
any group, and an agent can too. A thread you take out stops reporting to the super thread. If you
move the super thread itself out, it rejoins its group the next time it starts a thread.

A thread on a linked machine joins the group when that machine also has Thread groups on. Otherwise
it lists as a normal thread there, and the super thread still hears when a run it started there
ends.

When a thread in the group finishes, fails, or needs your answer, the super thread's agent picks it
up on its own. Several that change while the agent is busy reach it together. For a thread on a
linked machine, the agent hears about the runs it started or inherited. A settled super thread is
not woken when one of its threads finishes later.

A thread can finish its turn while it still waits on something it started, such as a background
build or CI run. If that work hangs, nothing would ever reach the super thread's agent, so the agent
can set an alarm for itself: it wakes once nothing else has woken it for that long, checks on the
work, and clears the alarm when nothing left can stall. While an alarm is set, the super thread's
details say what the alarm watches and when it next checks. Ask the agent if you want an alarm set
or cleared. Settling the super thread silences it.

## Notifications

Threads in a super thread's group never notify you on the web, desktop or phone; what they do goes
to the super thread's agent instead. The super thread notifies you when its turn ends and none of
its threads are still working, or when one of them is waiting for your answer. While its threads
work, a super thread that has ended its turn still shows as working.

## The goal and the task map

Open the super thread to see its conversation, which works like any other thread. To see the goal
and the task map beside it, select **Super thread** in the header or **Task map** in the thread
details, or choose **Show goal and task map** in the command palette. Select **Super thread** again
to hide them. On iOS, **Super thread** is under the Panels button in the thread's header.

The map shows the agent's plan: each box is a piece of the work, and an arrow means the work on its
right waits for the work on its left. Groups of related work share a lane. A box shows what its
threads are doing right now, such as working or waiting for you, and otherwise what the agent says:
planned, blocked, done or dropped. Hover over a box for its purpose, the agent's latest note and
related work; select it to open its thread. On mobile, drag to move around the map and pinch to
zoom, or choose the full screen button in the panel's header for more room. Tap a box to open its
thread, or touch and hold it to see its details.

The map is read-only. To change the plan, tell the agent in the conversation. When the agent changes
the plan while the map is hidden, the panel lists what changed and marks new boxes the next time you
open it. Threads in the group that aren't on the map are listed under **Not on the map**.

## Super threads from before groups

Super threads started before they used thread groups move into their group, with their threads on
the same machine, once Thread groups is on for that machine. A thread you had put in another group
stays there. Their threads on other machines list as normal threads.
