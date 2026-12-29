import { SelfHostedPush } from "@t3tools/client-runtime/relay";
import { T3PushConfig } from "app-t3platform";

let resolved: SelfHostedPush.SelfHostedPushConfig | null | undefined;

/** The push service this binary was built with, which replaces T3 Connect's; null without one. */
export function resolveSelfHostedPushConfig(): SelfHostedPush.SelfHostedPushConfig | null {
  if (resolved === undefined) {
    const native = new T3PushConfig();
    resolved = SelfHostedPush.parseSelfHostedPushConfig({
      url: native.url(),
      token: native.token(),
    });
  }
  return resolved;
}
