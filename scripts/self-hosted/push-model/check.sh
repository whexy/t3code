#!/bin/sh
# Model-checks the self-hosted push design (SelfHostedPush.tla) with TLC from
# the repo flake's pinned nixpkgs. Usage and meaning of each result:
# .agents/skills/verify-self-hosted-push/SKILL.md.
#
#   check.sh            design configs, each design choice turned off, then the open findings
#   check.sh design     design configs only
#   check.sh variants   design choices turned off only
#   check.sh findings   open findings only
#   check.sh deep       every fault class at once (all-faults.cfg); much slower
#
# TLC output for every run stays in the printed directory.
set -eu

mode=${1:-all}

case $mode in
all | design) configs="crash apns timeout notes-crash notes-apns notes-touches modes modes-crash" ;;
deep) configs=all-faults ;;
variants | findings) configs= ;;
*) echo "usage: $0 [design|variants|findings|deep]" >&2 && exit 2 ;;
esac

# shellcheck source=scripts/self-hosted/tlc-check.sh
. "$(dirname "$0")/../tlc-check.sh"
start SelfHostedPush self-hosted-push-check

# shellcheck disable=SC2086
check_design $configs

# Format: choice config expected-rule
if [ "$mode" = all ] || [ "$mode" = variants ]; then
  check_variants <<'EOF'
SerializeDelivery apns NoMissedAlert
ReplyAfterDelivery notes-crash NoMissedNotification
RetryForever crash PushKnowsTruth
ForgetOnFailure timeout PushKnowsTruth
WriteAheadSend crash CardShowsTruth
NotifyFromPublishedThread notes-apns NoMissedNotification
HonorLiveActivitiesOff modes CardEndsWhenLiveActivitiesOff
HonorLiveActivitiesOff modes OnlyEndWhenBothOff
AlertsNeedNotifications modes SilentWhenNotificationsOff
NotifyOncePerPhase notes-touches NoDuplicateNotification
RingPerRequest notes-apns NoMissedNotification
StartupReconcile modes-crash CardEndsWhenLiveActivitiesOff
EndIsFinal apns NoMissedNotification
ReplayAlertsFromBaseline modes-crash NoMissedAlert
AlertEveryEnteringRow apns NoMissedAlert
AlertEveryEnteringRow apns NoMissedNotification
EOF
fi

# None is open; the list is empty until a run finds one.
# Format: config rule fix-choice-or-dash
if [ "$mode" = all ] || [ "$mode" = findings ]; then
  check_findings <<'EOF'
EOF
fi

finish
