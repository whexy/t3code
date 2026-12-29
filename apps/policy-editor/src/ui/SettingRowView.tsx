import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import { entryIdProblem, type SettingRow } from "../policy/catalog.ts";
import { isRecord } from "../policy/json.ts";
import type { Problem } from "../policy/validate.ts";
import {
  describeValue,
  initialValue,
  JsonEditor,
  ProblemList,
  type SettingState,
  StateToggle,
  ValueControl,
} from "./controls.tsx";
import { SettingsRow } from "./settingsLayout.tsx";

export interface PolicyKey {
  readonly key: string;
  readonly entry: unknown;
  readonly problems: ReadonlyArray<Problem>;
}

export type SetSetting = (
  key: string,
  entry: { value: unknown; locked: boolean } | undefined,
) => void;

export type SetUnparsed = (key: string, text: string | undefined) => void;

export const settingAnchor = (key: string) => `setting:${key}`;

function stateOf(entry: unknown): SettingState {
  if (entry === undefined) return "unset";
  return isRecord(entry) && entry.locked === true ? "locked" : "default";
}

const valueOf = (entry: unknown) => (isRecord(entry) ? entry.value : undefined);

function KeyHeader({
  policyKey,
  onRemove,
  children,
}: {
  readonly policyKey: string;
  readonly onRemove: () => void;
  readonly children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <code className="min-w-0 break-all text-xs text-ink">{policyKey}</code>
      <div className="flex items-center gap-1.5">
        {children}
        <Button
          size="icon-xs"
          variant="ghost-destructive"
          aria-label={`Remove ${policyKey}`}
          onClick={onRemove}
        >
          <Trash2Icon />
        </Button>
      </div>
    </div>
  );
}

/** One entry of a record setting, such as `providerInstances.<id>`, managed on its own. */
function EntryEditor({
  item,
  unparsed,
  setSetting,
  setUnparsed,
}: {
  readonly item: PolicyKey;
  readonly unparsed: string | undefined;
  readonly setSetting: SetSetting;
  readonly setUnparsed: SetUnparsed;
}) {
  const state = stateOf(item.entry);
  return (
    <div
      id={settingAnchor(item.key)}
      className="scroll-mt-10 space-y-2 rounded-xl border border-black/5 p-3"
    >
      <KeyHeader policyKey={item.key} onRemove={() => setSetting(item.key, undefined)}>
        <StateToggle
          label={`${item.key} state`}
          value={state === "unset" ? "default" : state}
          states={["default", "locked"] as const}
          onChange={(next) =>
            setSetting(item.key, { value: valueOf(item.entry), locked: next === "locked" })
          }
        />
      </KeyHeader>
      <JsonEditor
        label={`${item.key} value`}
        value={valueOf(item.entry)}
        unparsed={unparsed}
        onUnparsed={(text) => setUnparsed(item.key, text)}
        onChange={(value) => setSetting(item.key, { value, locked: state === "locked" })}
      />
      <ProblemList problems={item.problems} />
    </div>
  );
}

function AddEntry({
  row,
  taken,
  onAdd,
}: {
  readonly row: SettingRow;
  /** Policy keys of the entries this record already has. */
  readonly taken: ReadonlyArray<string>;
  readonly onAdd: (id: string) => void;
}) {
  const [text, setText] = useState("");
  const id = text.trim();
  const problem = entryIdProblem(row, id, taken);
  const valid = id !== "" && problem === undefined;
  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        onAdd(id);
        setText("");
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          size="sm"
          aria-label={`New ${row.path} entry`}
          placeholder="Entry key"
          spellCheck={false}
          autoCapitalize="none"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit" size="sm" variant="outline" disabled={!valid}>
          <PlusIcon />
          Add entry
        </Button>
      </div>
      {problem === undefined ? null : <p className="text-xs text-ink">{problem}</p>}
    </form>
  );
}

export function SettingRowView({
  row,
  entry,
  problems,
  entries,
  strays,
  unparsed,
  setSetting,
  setUnparsed,
}: {
  readonly row: SettingRow;
  readonly entry: unknown;
  readonly problems: ReadonlyArray<Problem>;
  /** Keys naming one entry of this record setting. */
  readonly entries: ReadonlyArray<PolicyKey>;
  /** Keys the editor does not show whose nearest setting is this one. */
  readonly strays: ReadonlyArray<PolicyKey>;
  /** Text in this setting's JSON fields that does not parse, by key. */
  readonly unparsed: Readonly<Record<string, string>>;
  readonly setSetting: SetSetting;
  readonly setUnparsed: SetUnparsed;
}) {
  const state = stateOf(entry);
  const value = state === "unset" ? row.builtIn : valueOf(entry);
  const { control } = row;
  const setValue = (next: unknown) =>
    setSetting(row.path, { value: next, locked: state === "locked" });
  const changeState = (next: SettingState) =>
    setSetting(
      row.path,
      next === "unset"
        ? undefined
        : {
            value: state === "unset" ? initialValue(control, row.builtIn) : valueOf(entry),
            locked: next === "locked",
          },
    );
  const optionDescription =
    control.kind === "select"
      ? control.options.find((option) => option.value === value)?.description
      : undefined;
  const allProblems = [
    ...problems,
    ...entries.flatMap((item) => item.problems),
    ...strays.flatMap((item) => item.problems),
  ];
  const inline =
    control.kind === "json" ? null : (
      // Unset, the control shows the built-in value and waits for a state to be chosen.
      <div
        inert={state === "unset"}
        className={
          state === "unset"
            ? "flex items-center justify-end gap-2 opacity-70"
            : "flex items-center justify-end gap-2"
        }
      >
        <ValueControl control={control} value={value} onChange={setValue} label={row.title} />
      </div>
    );

  return (
    <SettingsRow
      id={settingAnchor(row.path)}
      invalid={allProblems.some((problem) => problem.severity === "error")}
      stacked={control.kind === "json"}
      title={row.title}
      description={row.description ?? optionDescription}
      status={
        <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <code className="font-mono">{row.path}</code>
          <span aria-hidden>·</span>
          <span>Built-in: {describeValue(control, row.builtIn)}</span>
        </span>
      }
      control={
        <>
          <StateToggle
            label={`${row.title} policy state`}
            value={state}
            states={["unset", "default", "locked"] as const}
            onChange={changeState}
          />
          {inline}
        </>
      }
    >
      {control.kind === "json" && state !== "unset" ? (
        <div className="mt-3">
          <JsonEditor
            label={`${row.title} value`}
            value={value}
            unparsed={unparsed[row.path]}
            onUnparsed={(text) => setUnparsed(row.path, text)}
            onChange={setValue}
          />
        </div>
      ) : null}
      <ProblemList problems={problems} />
      {row.hasEntries ? (
        <div className="mt-3 space-y-2">
          <p className="text-xs text-ink-muted">
            Entries a policy manages one at a time, as <code>{row.path}.&lt;key&gt;</code>. A
            default cannot add an entry, so lock new ones.
          </p>
          {entries.map((item) => (
            <EntryEditor
              key={item.key}
              item={item}
              unparsed={unparsed[item.key]}
              setSetting={setSetting}
              setUnparsed={setUnparsed}
            />
          ))}
          <AddEntry
            row={row}
            taken={entries.map((item) => item.key)}
            onAdd={(id) => setSetting(`${row.path}.${id}`, { value: {}, locked: true })}
          />
        </div>
      ) : null}
      {strays.length > 0 ? (
        <div className="mt-3 space-y-2">
          {strays.map((item) => (
            <div
              key={item.key}
              id={settingAnchor(item.key)}
              className="scroll-mt-10 space-y-2 rounded-xl border border-black/10 p-3"
            >
              <KeyHeader policyKey={item.key} onRemove={() => setSetting(item.key, undefined)} />
              <JsonEditor label={`${item.key} as written`} value={item.entry} readOnly />
              <ProblemList problems={item.problems} />
            </div>
          ))}
        </div>
      ) : null}
    </SettingsRow>
  );
}
