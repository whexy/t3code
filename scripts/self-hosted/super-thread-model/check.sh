#!/bin/sh
# Model-checks the super thread design (SuperThreads.tla, docs/internals/super-threads.md) with
# TLC from the repo flake's pinned nixpkgs.
#
#   check.sh            design configs, each design choice turned off, then the open findings
#   check.sh design     design configs only
#   check.sh variants   design choices turned off only
#   check.sh findings   open findings only
#   check.sh deep       every fault class at once (all-faults.cfg); slower
#
# TLC output for every run stays in the printed directory.
set -eu

mode=${1:-all}

case $mode in
all | design) configs="launch wake" ;;
deep) configs=all-faults ;;
variants | findings) configs= ;;
*) echo "usage: $0 [design|variants|findings|deep]" >&2 && exit 2 ;;
esac

# shellcheck source=scripts/self-hosted/tlc-check.sh
. "$(dirname "$0")/../tlc-check.sh"
start SuperThreads super-thread-check

# shellcheck disable=SC2086
check_design $configs

# Format: choice config expected-rule
if [ "$mode" = all ] || [ "$mode" = variants ]; then
  check_variants <<'EOF'
CreateInGroup launch EveryLaunchJoins
LaunchOnlyMembership launch GroupOnlyByLaunchOrPerson
ExcludeDelegates launch GroupOnlyByLaunchOrPerson
CoordinatorRejoins launch CoordinatorInGroup
ReplayRemoteLaunch launch EveryLaunchJoins
WakeByGroup wake SilencedLocalMemberHeard
WakeSkipsSettled wake WakeNeverReopens
FoldWakes wake OneQueuedWake
AlarmSkipsSettled wake WakeNeverReopens
AlarmWaitsForIdle wake OneQueuedWake
EOF
fi

# None is open; the list is empty until a run finds one.
# Format: config rule fix-choice-or-dash
if [ "$mode" = all ] || [ "$mode" = findings ]; then
  check_findings <<'EOF'
EOF
fi

finish
