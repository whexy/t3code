import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import type { ReactNode } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

/** Replaces the new-task hero for a draft that becomes a super thread when sent. */
export function SuperThreadDraftHero(props: {
  readonly environmentControl: ReactNode;
  readonly environmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const { environmentId } = props;
  const { environments } = useEnvironments();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "Turn on Thread groups",
    reportFailure: true,
  });
  // Its members are its thread group, so the machine it runs on needs Thread groups on.
  const groupsOff =
    environments.find((entry) => entry.environmentId === environmentId)?.serverConfig?.settings
      .threadGroupsEnabled === false;
  return (
    <View className="items-center gap-2 px-6" testID="new-task-hero">
      <Text className="text-center text-2xl font-t3-medium tracking-tight text-foreground">
        {gt`New super thread`}
      </Text>
      <Text className="text-center text-sm leading-normal text-foreground-muted">
        {groupsOff
          ? gt`Super threads need Thread groups on this machine.`
          : gt`Describe the goal. Its agent launches threads across your projects and maps the plan.`}
      </Text>
      {groupsOff && environmentId !== null ? (
        <Button
          label={gt`Turn on Thread groups`}
          tone="secondary"
          size="compact"
          onPress={() =>
            void updateSettings({
              environmentId,
              input: { patch: { threadGroupsEnabled: true } },
            })
          }
        />
      ) : null}
      {props.environmentControl}
    </View>
  );
}
