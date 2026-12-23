import { normalizeSecureRelayUrl } from "@t3tools/shared/relayUrl";

export interface SelfHostedPushConfig {
  readonly url: string;
  readonly token: string;
}

export type NativePushConfig = { readonly url?: string | null; readonly token?: string | null };

export function parseSelfHostedPushConfig(
  native: NativePushConfig | null,
): SelfHostedPushConfig | null {
  const url = native?.url ? normalizeSecureRelayUrl(native.url) : null;
  const token = native?.token?.trim();
  return url && token ? { url, token } : null;
}
