import { requireOptionalNativeModule } from "expo";

import {
  type NativePushConfig,
  parseSelfHostedPushConfig,
  type SelfHostedPushConfig,
} from "./selfHostedPush.logic";

// The fork's iOS binary carries its t3-push origin and phone token in Info.plist, so OTA
// manifests never publish them. Builds without the module or keys keep upstream behavior.
export function resolveSelfHostedPushConfig(): SelfHostedPushConfig | null {
  return parseSelfHostedPushConfig(requireOptionalNativeModule<NativePushConfig>("T3PushConfig"));
}
