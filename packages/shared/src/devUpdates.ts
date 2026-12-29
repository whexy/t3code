import * as Schema from "effect/Schema";

// The fork's dev OTA lane: client bundles built from `dev`, served by
// ota.clusters.work on top of the released build they were checked against.
export const DEV_UPDATES_MANIFEST_URL = "https://ota.clusters.work/t3code/manifest";
export const DEV_UPDATES_CHANNEL = "dev";

export const DevBundle = Schema.Struct({
  updateId: Schema.String,
  commit: Schema.NullOr(Schema.String),
});
export type DevBundle = typeof DevBundle.Type;

export const DevUpdatesState = Schema.Struct({
  enabled: Schema.Boolean,
  // The release the installed build came from, which is also its OTA runtime version.
  runtimeVersion: Schema.String,
  // null while the build's own bundle runs.
  running: Schema.NullOr(DevBundle),
  // Downloaded, and takes over at the next launch or reload.
  pending: Schema.NullOr(DevBundle),
});
export type DevUpdatesState = typeof DevUpdatesState.Type;

export interface DevUpdatesBridge {
  readonly getState: () => Promise<DevUpdatesState>;
  readonly setEnabled: (enabled: boolean) => Promise<DevUpdatesState>;
  /** Reloads every app window into the bundle the next launch would run. */
  readonly reload: () => Promise<void>;
}

// The desktop preload exposes the bridge under this global; the hub answers at this path.
export const DEV_UPDATES_DESKTOP_GLOBAL = "t3DevUpdates";
export const DEV_UPDATES_HUB_PATH = "/__t3code/dev-updates";
