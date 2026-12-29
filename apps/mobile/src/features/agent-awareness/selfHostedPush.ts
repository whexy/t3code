import { SelfHostedPush } from "@t3tools/client-runtime/relay";
import { requireOptionalNativeModule } from "expo";

// The fork's iOS binary carries its t3-push origin and phone token in Info.plist, so OTA
// manifests never publish them. Builds without the module or keys keep upstream behavior.
export function resolveSelfHostedPushConfig(): SelfHostedPush.SelfHostedPushConfig | null {
  return SelfHostedPush.parseSelfHostedPushConfig(
    requireOptionalNativeModule<SelfHostedPush.NativePushConfig>("T3PushConfig"),
  );
}
