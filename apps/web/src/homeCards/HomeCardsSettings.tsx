import { useAtomValue } from "@effect/atom-react";
import { homeSectionView } from "@t3tools/client-runtime/home-cards";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { HomeCardsUrl } from "@t3tools/contracts/homeCards";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useState } from "react";

import { EnvironmentMachineIcon } from "../components/EnvironmentMachineIcon";
import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { SettingsScopeProvider } from "../components/settings/SettingsScopeContext";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import {
  useScopedSettings,
  useUpdateScopedSettings,
} from "../components/settings/useScopedSettings";
import { Input } from "../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { type EnvironmentPresentation, useEnvironments } from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { homeCardsEnvironmentIdAtom, useHomeCardsQuery } from "./homeCardsState";

const isHomeCardsUrl = Schema.is(HomeCardsUrl);

/** The page has no machine picker of its own, so this section brings one for its server setting. */
export function AiQuotaSettingsSection() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const supplierId = useAtomValue(homeCardsEnvironmentIdAtom);
  const localId = useAtomValue(localEnvironmentIdAtom);
  const [pickedId, setPickedId] = useState<EnvironmentId | null>(null);
  const connected = environments.filter(
    ({ connection, serverConfig }) => connection.phase === "connected" && serverConfig !== null,
  );
  const selected =
    [pickedId, supplierId, localId]
      .map((id) => connected.find(({ environmentId }) => environmentId === id))
      .find((environment) => environment !== undefined) ?? connected[0];
  if (selected === undefined) return null;
  return (
    <SettingsSection
      title={gt`Limits and usage`}
      headerAction={
        connected.length > 1 ? (
          <MachineSelect machines={connected} selected={selected} onSelect={setPickedId} />
        ) : null
      }
    >
      <SettingsScopeProvider
        key={selected.environmentId}
        singleEnvironment
        search={{ machine: selected.environmentId }}
        onChange={({ machine }) => {
          const next = connected.find(({ environmentId }) => environmentId === machine);
          if (next) setPickedId(next.environmentId);
        }}
      >
        <HomeCardsRows environmentId={selected.environmentId} />
      </SettingsScopeProvider>
    </SettingsSection>
  );
}

function MachineName({ machine }: { readonly machine: EnvironmentPresentation }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <EnvironmentMachineIcon
        kind={resolveEnvironmentMachineKind(machine.serverConfig)}
        className="size-4 shrink-0 opacity-80"
      />
      <span dir="auto" className="min-w-0 truncate">
        {machine.label}
      </span>
    </span>
  );
}

function MachineSelect({
  machines,
  selected,
  onSelect,
}: {
  readonly machines: readonly EnvironmentPresentation[];
  readonly selected: EnvironmentPresentation;
  readonly onSelect: (environmentId: EnvironmentId) => void;
}) {
  const gt = useGT();
  return (
    <Select
      value={selected.environmentId}
      onValueChange={(next) => {
        if (next !== null) onSelect(next);
      }}
    >
      <SelectTrigger size="sm" className="w-44" aria-label={gt`Machine for these settings`}>
        <SelectValue>
          <MachineName machine={selected} />
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {machines.map((machine) => (
          <SelectItem hideIndicator key={machine.environmentId} value={machine.environmentId}>
            <MachineName machine={machine} />
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function HomeCardsRows({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const quotaUrl = useScopedSettings((all) => all.homeCards.quotaUrl);
  const updateSettings = useUpdateScopedSettings();
  const { data } = useHomeCardsQuery(quotaUrl === "" ? null : environmentId);
  const unreachable = quotaUrl !== "" && homeSectionView(data?.limits).state === "failed";
  return (
    <SettingsRow
      {...searchableSetting("ai-quota")}
      serverScoped
      managedPaths={["homeCards.quotaUrl"]}
      status={unreachable ? gt`Could not reach the AI Quota service.` : null}
      control={
        <UrlField
          label={gt`AI Quota address`}
          value={quotaUrl}
          onSave={(next) => updateSettings({ homeCards: { quotaUrl: next } })}
        />
      }
    />
  );
}

/** Saves on Enter or blur. An address the server would refuse stays in the field with the reason. */
function UrlField({
  label,
  value,
  onSave,
}: {
  readonly label: string;
  readonly value: string;
  readonly onSave: (url: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const save = () => {
    if (draft === null) return;
    const next = draft.trim();
    if (!isHomeCardsUrl(next)) {
      setRefused(true);
      return;
    }
    setDraft(null);
    if (next !== value) onSave(next);
  };
  return (
    <div className="flex w-full flex-col gap-1 @min-[32rem]/settings-row:w-72">
      <Input
        size="sm"
        type="url"
        dir="ltr"
        spellCheck={false}
        aria-label={label}
        aria-invalid={refused || undefined}
        placeholder="https://example.com"
        value={draft ?? value}
        onChange={(event) => {
          setDraft(event.target.value);
          setRefused(false);
        }}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) save();
        }}
      />
      {refused ? (
        <p role="alert" className="text-xs text-destructive-foreground">
          {gt`Enter a full http or https address without a password, such as https://example.com.`}
        </p>
      ) : null}
    </div>
  );
}
