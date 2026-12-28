import { createFileRoute } from "@tanstack/react-router";

import { BottomBarSettingsPanel } from "../homeCards/BottomBarSettingsPanel";

export const Route = createFileRoute("/_chat/settings/bottom-bar")({
  component: BottomBarSettingsPanel,
});
