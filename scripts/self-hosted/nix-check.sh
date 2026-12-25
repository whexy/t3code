#!/usr/bin/env bash
# Builds one system's `t3-server` and checks the result runs and honors the
# per-user managed policy path. In GitHub Actions it outputs `out`, the store
# path, and `inputs`, the build inputs worth caching, for the caller to push,
# and writes the closure size to the step summary.
#   scripts/self-hosted/nix-check.sh <system> [flake]
set -euo pipefail

installable="${2:-.}#packages.${1:?usage: nix-check.sh <system> [flake]}.t3-server"
out="$(nix build -L --no-link --print-out-paths "$installable")"
version="$(nix eval --raw "$installable.version")"
"$out/bin/t3" --version | grep -Fx "t3 v$version"

# Resolved, since macOS's temp directory sits behind the /var symlink.
smoke="$(cd "$(mktemp -d)" && pwd -P)"
printf '{"schemaVersion":1,"organization":"Self-hosted CI"}' > "$smoke/policy.json"
T3CODE_DEV_MANAGED_POLICY_PATH="$smoke/policy.json" "$out/bin/t3" policy check "$smoke/policy.json" |
  tee "$smoke/check"
grep -qF "names $smoke/policy.json in place of this machine's policy." "$smoke/check"
HOME="$smoke" T3CODE_DEV_MANAGED_POLICY_PATH="$smoke/policy.json" \
  "$out/bin/t3" policy show --base-dir "$smoke/home" | tee "$smoke/show"
grep -qF "Managed by Self-hosted CI ($smoke/policy.json" "$smoke/show"

if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
  # The server changes with every commit, but these only with a pin or the
  # crate. pnpmDeps is left out: at 700 MB it downloads no faster than pnpm
  # fetches it. An input is absent when the server itself came from the cache.
  inputs=()
  for input in node pnpm resourceMonitor; do
    path="$(nix eval --raw "$installable.$input")"
    if nix path-info "$path" > /dev/null 2>&1; then inputs+=("$path"); fi
  done
  printf 'out=%s\ninputs=%s\n' "$out" "${inputs[*]-}" >> "$GITHUB_OUTPUT"
fi
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  read -r _ closure < <(nix path-info -Sh "$out" | tr -s ' \t' ' ')
  read -r _ own < <(nix path-info -sh "$out" | tr -s ' \t' ' ')
  echo "$1 t3-server: $out, closure $closure, the path itself $own" >> "$GITHUB_STEP_SUMMARY"
fi
