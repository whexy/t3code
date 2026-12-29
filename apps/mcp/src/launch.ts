import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { truncate } from "@t3tools/shared/String";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { applyReasoningEffort, resolveModelSelection } from "./agents.ts";
import { BridgeError, type T3Environment } from "./environment.ts";

/** What a tool that starts a thread returns about it. */
export const LaunchedSession = Schema.Struct({
  server_id: Schema.String,
  session_id: Schema.String,
  project_id: Schema.String,
  title: Schema.String,
  agent: Schema.String,
  model: Schema.String,
  reasoning_effort: Schema.NullOr(Schema.String),
  runtime_mode: Schema.String,
  state: Schema.Literal("queued"),
  next_step: Schema.String,
});

/** The placeholder title a new thread shows until the server generates one. */
export const sessionTitle = (task: string) => truncate(task.replace(/\s+/g, " "), 69);

/** The resolved selection with the asked reasoning effort applied, or the reason either was refused. */
export const withEffort = (
  providers: ReadonlyArray<ServerProvider>,
  selection: Result.Result<ModelSelection, string>,
  reasoningEffort: string | null | undefined,
) =>
  Effect.fromResult(
    reasoningEffort == null
      ? selection
      : Result.flatMap(selection, (resolved) =>
          applyReasoningEffort({ providers, selection: resolved, reasoningEffort }),
        ),
  ).pipe(Effect.mapError((message) => new BridgeError({ message })));

/** The project, model and permission mode a new thread starts with, as a new thread in the UI picks them. */
export const resolveLaunch = Effect.fn("resolveLaunch")(function* (
  environment: T3Environment,
  input: {
    readonly projectId: string | null;
    readonly agent?: string | null | undefined;
    readonly model?: string | null | undefined;
    readonly reasoningEffort?: string | null | undefined;
  },
) {
  const scratch = input.projectId === null;
  // The scratch project must exist before the shell is read, so the shell lists it.
  const projectId = input.projectId ?? (yield* environment.ensureScratchProject).projectId;
  const [shell, config] = yield* Effect.all([environment.shell, environment.serverConfig], {
    concurrency: 2,
  });
  const project = shell.projects.find((candidate) => candidate.id === projectId);
  if (project === undefined) {
    return yield* new BridgeError({
      message: scratch
        ? `T3 server "${environment.id}" prepared its scratch project ${projectId}, but it is no longer available. Try again.`
        : `Project ${projectId} was not found on server "${environment.id}". Call list_projects for current ids.`,
    });
  }
  const settings = resolveProjectSettings(config.settings, project.id, project).settings;
  const selection = resolveModelSelection({
    providers: config.providers,
    projectDefault: settings.defaultModelSelection,
    agent: input.agent ?? undefined,
    model: input.model ?? undefined,
  });
  return {
    project,
    modelSelection: yield* withEffort(config.providers, selection, input.reasoningEffort),
    runtimeMode: settings.defaultRuntimeMode,
  };
});
