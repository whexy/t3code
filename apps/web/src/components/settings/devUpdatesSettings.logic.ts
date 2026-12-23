import type { DevBundle, DevUpdatesState } from "@t3tools/shared/devUpdates";

import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import type { DevUpdatesBackendKind } from "~/state/devUpdates";

export interface DevUpdatesView {
  readonly description: string;
  readonly offerReload: boolean;
}

const buildName = (bundle: DevBundle) => bundle.commit?.slice(0, 7) ?? bundle.updateId.slice(0, 8);

/**
 * `enabledBeforeChange` is the switch's value before this page first changed it,
 * or null while it has not. The hub picks a bundle per page load, so only a
 * change made since then calls for a reload.
 */
export function describeDevUpdates(
  input: {
    readonly kind: DevUpdatesBackendKind;
    readonly state: DevUpdatesState;
    readonly enabledBeforeChange: boolean | null;
  },
  resolve: MessageResolver = mSource,
): DevUpdatesView {
  const { state } = input;
  const version = state.runtimeVersion;

  if (input.kind === "hub") {
    const serving = !state.enabled
      ? resolve(msg`This browser gets release ${{ version }}. Turn on to get each build from dev.`)
      : state.running
        ? resolve(
            msg`This browser gets dev ${{ build: buildName(state.running) }}, built for release ${{ version }}.`,
          )
        : resolve(
            msg`No dev build for release ${{ version }} yet, so this browser gets the release.`,
          );
    const changed =
      input.enabledBeforeChange !== null && input.enabledBeforeChange !== state.enabled;
    return {
      description: changed ? `${serving} ${resolve(msg("Reload to apply."))}` : serving,
      offerReload: changed,
    };
  }

  const running = state.running
    ? resolve(msg`Running dev ${{ build: buildName(state.running) }} on release ${{ version }}.`)
    : resolve(msg`Running release ${{ version }}.`);
  const next = !state.enabled
    ? state.running
      ? resolve(msg`The next launch runs release ${{ version }}.`)
      : resolve(msg("Turn on to get each build from dev."))
    : state.pending
      ? resolve(msg`The next launch runs dev ${{ build: buildName(state.pending) }}.`)
      : state.running
        ? null
        : resolve(msg("Dev builds download in the background and apply at the next launch."));
  return {
    description: next === null ? running : `${running} ${next}`,
    offerReload: state.enabled ? state.pending !== null : state.running !== null,
  };
}
