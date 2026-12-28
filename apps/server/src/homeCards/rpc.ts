import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { HOME_CARDS_WS_METHODS, type HomeCardsReadInput } from "@t3tools/contracts/homeCards";

import type * as HomeCards from "./HomeCards.ts";

export const HOME_CARDS_RPC_SCOPES = {
  [HOME_CARDS_WS_METHODS.homeCardsRead]: AuthOrchestrationReadScope,
} as const;

export const HOME_CARDS_RPC_SPAN_GROUPS = {
  [HOME_CARDS_WS_METHODS.homeCardsRead]: "server",
} as const;

export const homeCardsRpcHandlers = (homeCards: HomeCards.HomeCards["Service"]) => ({
  [HOME_CARDS_WS_METHODS.homeCardsRead]: (input: HomeCardsReadInput) => homeCards.read(input),
});
