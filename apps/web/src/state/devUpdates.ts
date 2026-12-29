import {
  DEV_UPDATES_DESKTOP_GLOBAL,
  DEV_UPDATES_HUB_PATH,
  type DevUpdatesBridge,
  type DevUpdatesState,
} from "@t3tools/shared/devUpdates";
import { translatableError } from "@t3tools/client-runtime/errors";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-react";

import { appAtomRegistry } from "~/rpc/atomRegistry";

declare global {
  interface Window {
    [DEV_UPDATES_DESKTOP_GLOBAL]?: DevUpdatesBridge;
  }
}

export type DevUpdatesBackendKind = "desktop" | "hub";

interface DevUpdatesBackend {
  readonly kind: DevUpdatesBackendKind;
  /** null when this server has no dev lane. */
  readonly getState: () => Promise<DevUpdatesState | null>;
  readonly setEnabled: (enabled: boolean) => Promise<DevUpdatesState>;
  readonly reload: () => Promise<void>;
}

class DevUpdatesLoadError extends Schema.TaggedError<DevUpdatesLoadError>()("DevUpdatesLoadError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return "Failed to load the dev updates state.";
  }
}

async function hubRequest(init?: RequestInit) {
  // An expired access-proxy session redirects to its login page, which must not read as state.
  const response = await globalThis.fetch(DEV_UPDATES_HUB_PATH, {
    ...init,
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Dev updates: HTTP ${response.status}`);
  return (await response.json()) as DevUpdatesState;
}

const hubBackend: DevUpdatesBackend = {
  kind: "hub",
  getState: () => hubRequest(),
  setEnabled: async (enabled) => {
    const state = await hubRequest({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    });
    if (state === null) throw translatableError(msg("This server has no dev updates."));
    return state;
  },
  reload: async () => window.location.reload(),
};

export function resolveDevUpdatesBackend(): DevUpdatesBackend | null {
  if (typeof window === "undefined") return null;
  const desktop = window[DEV_UPDATES_DESKTOP_GLOBAL];
  if (desktop) {
    return {
      kind: "desktop",
      getState: () => desktop.getState(),
      setEnabled: desktop.setEnabled,
      reload: desktop.reload,
    };
  }
  // Only the hub image (scripts/self-hosted) is built with a shared catalog, so other
  // servers' web UIs never probe a path they do not serve.
  const sharedCatalogPath: unknown = import.meta.env.VITE_SHARED_CATALOG_PATH;
  return typeof sharedCatalogPath === "string" && sharedCatalogPath.trim() !== ""
    ? hubBackend
    : null;
}

/** The state a change returned. The next load takes it instead of asking, which could fail. */
let changedState: DevUpdatesState | null = null;

const loadDevUpdates = Effect.fn("loadDevUpdates")(function* () {
  const backend = resolveDevUpdatesBackend();
  if (backend === null) return null;
  const changed = changedState;
  changedState = null;
  if (changed !== null) return { kind: backend.kind, state: changed };
  const state = yield* Effect.tryPromise({
    try: () => backend.getState(),
    catch: (cause) => new DevUpdatesLoadError({ cause }),
  });
  return state === null ? null : { kind: backend.kind, state };
});

export const devUpdatesAtom = Atom.make(loadDevUpdates()).pipe(
  Atom.keepAlive,
  Atom.swr({ staleTime: 30_000, revalidateOnMount: true }),
  Atom.withLabel("dev-updates:load"),
);

/**
 * The switch's value before this page first changed it, or null while it has not. The page keeps
 * running the bundle it loaded, so this outlives the settings row.
 */
export const devUpdatesEnabledBeforeChangeAtom = Atom.make<boolean | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("dev-updates:enabled-before-change"),
);

export async function setDevUpdatesEnabled(enabled: boolean): Promise<void> {
  const backend = resolveDevUpdatesBackend();
  if (backend === null) return;
  changedState = await backend.setEnabled(enabled);
  appAtomRegistry.refresh(devUpdatesAtom);
}

export async function reloadDevUpdates(): Promise<void> {
  await resolveDevUpdatesBackend()?.reload();
}
