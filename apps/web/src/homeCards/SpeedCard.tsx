import type { TurnSpeed } from "@t3tools/client-runtime/bottom-bar";
import { formatWholeSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { T, useGT, useLocale, useMessages } from "gt-react";

import { useSpeedText } from "./bottomBarItems";
import { HomeCard } from "./HomeCard";

export function SpeedCard({ speed, now }: { readonly speed: TurnSpeed; readonly now: number }) {
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const speedText = useSpeedText();
  const rows = [
    { label: gt`Output tokens`, value: formatTokens(speed.outputTokens, locale) },
    { label: gt`Model time`, value: formatWholeSecondsDuration(speed.modelTimeMs, m) },
    { label: gt`Tools and waiting`, value: formatWholeSecondsDuration(speed.waitMs, m) },
  ];
  return (
    <HomeCard
      title={gt({ context: "how fast a model writes" })`Speed`}
      aside={<T>Last turn</T>}
      now={now}
    >
      <span className="text-2xl font-semibold text-foreground tabular-nums">
        {speedText(speed.tokensPerSecond)}
      </span>
      <dl className="flex flex-col gap-1 text-xs">
        {rows.map(({ label, value }) => (
          <div key={label} className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </HomeCard>
  );
}
