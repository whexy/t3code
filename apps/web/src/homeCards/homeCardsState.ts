import { chooseHomeCardsEnvironment } from "@t3tools/client-runtime/home-cards";
import { createHomeCardsQuery } from "@t3tools/client-runtime/state/home-cards";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { use, useSyncExternalStore } from "react";

import { HiddenThreadContext } from "../components/chat/backgroundThread";
import { connectionAtomRuntime } from "../connection/runtime";
import { getDocumentActivity, subscribeDocumentActivity } from "../lib/documentActivity";
import { environmentPresentations } from "../state/presentation";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";

const homeCardsQuery = createHomeCardsQuery(
  connectionAtomRuntime,
  serverEnvironment.settingsValueAtom,
);

/** The environment whose settings and sources fill the cards, or null when none has a source. */
export const homeCardsEnvironmentIdAtom = Atom.make((get) =>
  chooseHomeCardsEnvironment(
    get(primaryEnvironmentIdAtom),
    [...get(environmentPresentations.presentationsAtom)].map(
      ([environmentId, { connection, serverConfig }]) => ({
        environmentId,
        connected: connection.phase === "connected",
        settings: serverConfig?.settings.homeCards ?? null,
      }),
    ),
  ),
).pipe(Atom.withLabel("web-home-cards-environment-id"));

const isVisible = () => getDocumentActivity().visible;

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Reads the cards while someone can see them; null pauses. */
export function useHomeCardsQuery(environmentId: EnvironmentId | null) {
  const visible = useSyncExternalStore(subscribeDocumentActivity, isVisible, () => true);
  const active = visible && !use(HiddenThreadContext);
  return useEnvironmentQuery(
    active && environmentId !== null
      ? homeCardsQuery({ environmentId, input: { timeZone: timeZone() } })
      : null,
  );
}
