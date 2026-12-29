import { useAtomSet, useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useGT } from "gt-react-native";
import { useEffect } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";

import { Toast } from "../../components/ui/Toast";
import { useAppActive } from "../../lib/appState";

const NOTICE_MS = 8_000;
const NAVIGATION_BAR_HEIGHT = 52;

/** What happened to a transcript that reached the draft, but not as asked. */
export type VoiceInputNotice = "interrupted" | "cleanup-failed";

const voiceInputNoticeAtom = Atom.make<{ readonly kind: VoiceInputNotice } | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:voice-input:notice"),
);

export function showVoiceInputNotice(
  registry: AtomRegistry.AtomRegistry,
  kind: VoiceInputNotice,
): void {
  registry.set(voiceInputNoticeAtom, { kind });
}

/** Below the navigation bar, clear of the keyboard and whichever composer took the dictation. */
export function VoiceInputNoticeToast() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const notice = useAtomValue(voiceInputNoticeAtom);
  const setNotice = useAtomSet(voiceInputNoticeAtom);
  const appActive = useAppActive();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- leaving the app interrupts a recording, so the notice must wait for the user's return before it expires
  useEffect(() => {
    if (notice === null || !appActive) return;
    const timeout = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timeout);
  }, [appActive, notice, setNotice]);
  if (notice === null) return null;
  const toast = (
    <View pointerEvents="box-none" className="absolute inset-0">
      <View
        pointerEvents="box-none"
        className="absolute items-center"
        style={{
          top: insets.top + NAVIGATION_BAR_HEIGHT,
          left: insets.left + 12,
          right: insets.right + 12,
        }}
      >
        <View className="w-full max-w-[432px]">
          <Toast
            tone="warning"
            message={
              notice.kind === "interrupted"
                ? gt`Recording interrupted`
                : gt`Transcript cleanup failed`
            }
            description={
              notice.kind === "interrupted"
                ? gt`The partial transcript is in your draft. Review it before sending.`
                : gt`The original transcript was added.`
            }
            onDismiss={() => setNotice(null)}
          />
        </View>
      </View>
    </View>
  );
  return Platform.OS === "ios" ? <FullWindowOverlay>{toast}</FullWindowOverlay> : toast;
}
