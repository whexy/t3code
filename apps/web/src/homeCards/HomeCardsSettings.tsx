import { useAtomValue } from "@effect/atom-react";
import {
  homeCardOptions,
  homeSectionView,
  type HomeSectionView,
} from "@t3tools/client-runtime/home-cards";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { HomeCardsUrl } from "@t3tools/contracts/homeCards";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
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
import { Switch } from "../components/ui/switch";
import { type EnvironmentPresentation, useEnvironments } from "../state/environments";
import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { HomeCardPicker } from "./HomeCardPicker";
import { limitProvider } from "./homeCardPresentation";
import { homeCardsEnvironmentIdAtom, useHomeCardsQuery } from "./homeCardsState";

type HomeCardsPatch = NonNullable<ServerSettingsPatch["homeCards"]>;

const isHomeCardsUrl = Schema.is(HomeCardsUrl);

/** Appearance has no machine picker of its own, so this section brings one for its server settings. */
export function HomeCardsSettingsSection() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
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
      {...searchableSetting("new-thread-page")}
      description={gt`Limits, usage and status at the bottom of a new thread. Click one for its details. They come from this app's own environment if it has an address below, otherwise from the first connected one that has.`}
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
  const settings = useScopedSettings((all) => all.homeCards);
  const updateSettings = useUpdateScopedSettings();
  const hasQuota = settings.quotaUrl !== "";
  const hasPrometheus = settings.prometheusUrl !== "";
  const { data, error } = useHomeCardsQuery(hasQuota || hasPrometheus ? environmentId : null);
  const update = (homeCards: HomeCardsPatch) => updateSettings({ homeCards });

  const limits = homeSectionView(data?.limits);
  const status = homeSectionView(data?.status);
  const emptyMessage = (view: HomeSectionView<unknown>, unreachable: string) =>
    data === null && error !== null
      ? error
      : view.state === "loading"
        ? gt`Loading…`
        : view.state === "failed"
          ? unreachable
          : gt`Nothing found at this address.`;
  const pools =
    limits.state === "ready"
      ? limits.data.pools.map(({ id, label }) => ({
          id,
          label: limitProvider(id)?.label ?? label,
          group: null,
        }))
      : [];
  const targets = status.state === "ready" ? status.data : { services: [], machines: [] };
  const quotaUnreachable = gt`Could not reach the AI Quota service.`;
  const prometheusUnreachable = gt`Could not reach Prometheus.`;

  return (
    <>
      <SettingsRow
        title={gt`AI Quota address`}
        description={gt`The AI Quota service that supplies limits and usage. Leave it empty to turn them off.`}
        serverScoped
        managedPaths={["homeCards.quotaUrl"]}
        status={hasQuota && limits.state === "failed" ? quotaUnreachable : null}
        control={
          <UrlField
            label={gt`AI Quota address`}
            value={settings.quotaUrl}
            onSave={(quotaUrl) => update({ quotaUrl })}
          />
        }
      />
      <SettingsRow
        title={gt`Limits`}
        description={gt`The providers to show, in the order you tick them.`}
        serverScoped
        managedPaths={["homeCards.limits"]}
        control={
          <HomeCardPicker
            label={gt`Limits`}
            searchPlaceholder={gt`Search providers`}
            options={homeCardOptions(settings.limits, pools).map((option) =>
              option.found
                ? option
                : { ...option, label: limitProvider(option.id)?.label ?? option.label },
            )}
            chosen={settings.limits}
            onChange={(next) => update({ limits: next })}
            empty={emptyMessage(limits, quotaUnreachable)}
            disabled={!hasQuota}
          />
        }
      />
      <SettingsRow
        title={gt({ context: "tokens used" })`Usage`}
        description={gt`Show the tokens of the last 30 days. Details add each day and the estimated cost.`}
        serverScoped
        managedPaths={["homeCards.usage"]}
        control={
          <Switch
            checked={settings.usage}
            onCheckedChange={(checked) => update({ usage: Boolean(checked) })}
            aria-label={gt({ context: "tokens used" })`Usage`}
            disabled={!hasQuota}
          />
        }
      />
      <SettingsRow
        title={gt`Prometheus address`}
        description={gt`The Prometheus server that supplies the status. Leave it empty to turn it off.`}
        serverScoped
        managedPaths={["homeCards.prometheusUrl"]}
        status={hasPrometheus && status.state === "failed" ? prometheusUnreachable : null}
        control={
          <UrlField
            label={gt`Prometheus address`}
            value={settings.prometheusUrl}
            onSave={(prometheusUrl) => update({ prometheusUrl })}
          />
        }
      />
      <SettingsRow
        title={gt`Services`}
        description={gt`The services the status covers.`}
        serverScoped
        managedPaths={["homeCards.services"]}
        control={
          <HomeCardPicker
            label={gt`Services`}
            searchPlaceholder={gt`Search services or namespaces`}
            options={homeCardOptions(settings.services, targets.services)}
            chosen={settings.services}
            onChange={(services) => update({ services })}
            empty={emptyMessage(status, prometheusUnreachable)}
            disabled={!hasPrometheus}
          />
        }
      />
      <SettingsRow
        title={gt`Machines`}
        description={gt`The machines the status covers.`}
        serverScoped
        managedPaths={["homeCards.machines"]}
        control={
          <HomeCardPicker
            label={gt`Machines`}
            searchPlaceholder={gt`Search machines`}
            options={homeCardOptions(settings.machines, targets.machines)}
            chosen={settings.machines}
            onChange={(machines) => update({ machines })}
            empty={emptyMessage(status, prometheusUnreachable)}
            disabled={!hasPrometheus}
          />
        }
      />
    </>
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
