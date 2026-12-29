import { Android, iOS, type HybridObject } from "nitro-core";

export * from "#nitro/T3PushConfig";

/** The self-hosted push service this binary was built with; both are empty without one. */
@iOS({ language: "swift", implementation: { className: "HybridT3PushConfig" } })
@Android({ language: "kotlin", implementation: { className: "HybridT3PushConfig" } })
export declare class T3PushConfig extends HybridObject {
  public constructor();

  url(): string;
  token(): string;
}
