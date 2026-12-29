# shellcheck shell=sh
# TLC runner that each *-model/check.sh sources, then calls start.

start() { # spec output-name
  here=$(cd "$(dirname "$0")" && pwd)
  repo=$(cd "$here/../../.." && pwd)
  spec=$1
  out=$(mktemp -d "${TMPDIR:-/tmp}/$2.XXXXXX")
  # TLC's queue of unexplored states can take many GB; a stopped run must not leave it.
  trap 'rm -rf "$out/states"' EXIT
  trap 'exit 1' HUP INT TERM
  cp "$here/$spec.tla" "$out/"
  failed=0
}

finish() {
  echo "TLC output: $out"
  exit "$failed"
}

run_tlc() { # name cfg [workers]
  [ "$2" = "$out/$1.cfg" ] || cp "$2" "$out/$1.cfg"
  # TLC resolves -config next to the spec, so both live in $out.
  (cd "$out" && nix shell --inputs-from "$repo" nixpkgs#tlaplus -c \
    tlc -workers "${3:-auto}" -metadir states -config "$1.cfg" "$spec.tla") \
    >"$out/$1.out" 2>&1 || true
  rm -rf "$out/states"
}

verdict() { # name -> "pass", "<Rule>", or "error"
  if grep -q "No error has been found" "$out/$1.out"; then
    echo pass
  elif rule=$(sed -n 's/^Error: Invariant \([A-Za-z]*\) is violated\.$/\1/p' "$out/$1.out" | head -n 1) &&
    [ -n "$rule" ]; then
    echo "$rule"
  elif grep -q "Temporal properties were violated" "$out/$1.out"; then
    # TLC does not say which one; the models have no other.
    echo NoDangling
  else
    echo error
  fi
}

# A copy of a config with one constant set and only one rule checked: with several
# broken, TLC's first report depends on its workers.
derive() { # source-cfg constant value rule dest
  sed -e "s/^  $2 = .*$/  $2 = $3/" -e "s/^INVARIANTS .*$/INVARIANTS $4/" "$here/$1.cfg" >"$5"
}

check_design() { # config...
  for config in "$@"; do
    run_tlc "design-$config" "$here/$config.cfg"
    result=$(verdict "design-$config")
    states=$(sed -n 's/^.* \([0-9]*\) distinct states found.*$/\1/p' "$out/design-$config.out" | tail -n 1)
    if [ "$result" = pass ]; then
      echo "ok    design, $config: every rule it lists holds ($states states)"
    else
      echo "FAIL  design, $config: $result (see $out/design-$config.out)"
      failed=1
    fi
  done
}

# Each design choice, turned off, must break the rule it exists for.
check_variants() { # stdin: choice config expected-rule
  while read -r choice config rule; do
    name="without-$choice-$rule"
    derive "$config" "$choice" FALSE "$rule" "$out/$name.cfg"
    run_tlc "$name" "$out/$name.cfg"
    result=$(verdict "$name")
    if [ "$result" = "$rule" ]; then
      echo "ok    without $choice: $rule breaks, as expected"
    else
      echo "FAIL  without $choice: expected $rule to break, got $result (see $out/$name.out)"
      failed=1
    fi
  done
}

# Each open finding must still break its rule on the design, checked alone. A
# finding with a candidate fix must hold with that choice turned on.
check_findings() { # stdin: config rule fix-choice-or-dash
  while read -r config rule fix; do
    name="$config-$rule"
    sed "s/^INVARIANTS .*$/INVARIANTS $rule/" "$here/$config.cfg" >"$out/$name.cfg"
    run_tlc "$name" "$out/$name.cfg"
    result=$(verdict "$name")
    if [ "$result" = "$rule" ]; then
      echo "open  $config: $rule breaks, as the finding says"
    else
      echo "FAIL  $config: expected $rule to break, got $result: is the finding fixed? (see $out/$name.out)"
      failed=1
    fi
    [ "$fix" = - ] && continue
    name="$config-with-$fix"
    derive "$config" "$fix" TRUE "$rule" "$out/$name.cfg"
    run_tlc "$name" "$out/$name.cfg"
    result=$(verdict "$name")
    if [ "$result" = pass ]; then
      echo "ok    $config with $fix: $rule holds"
    else
      echo "FAIL  $config with $fix: expected $rule to hold, got $result (see $out/$name.out)"
      failed=1
    fi
  done
}
