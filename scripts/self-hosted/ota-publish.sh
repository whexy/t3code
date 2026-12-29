#!/usr/bin/env bash
# Publish a dist archive to an ota server in parts, each small enough for a
# proxy that caps request bodies. README.md describes the protocol.
#
#   OTA_URL=https://ota.example OTA_TOKEN=... \
#     ota-publish.sh <app> <channel> <dist.tgz> <runtime-version> <expo-config.json>
#
# OTA_MESSAGE and OTA_GIT_COMMIT are optional, as is OTA_JOBS, the number of
# parts to send at once (3). The upload's ID is kept in <dist.tgz>.upload-id
# until it is published, so running the same command again resumes it. Prints
# the published updates as JSON. Needs bash, curl, jq, head, tail, sha256sum.
set -euo pipefail

if [ $# -ne 5 ]; then
  sed -n '2,/^set/{/^set/d;s/^# \{0,1\}//;p;}' "$0" >&2
  exit 2
fi
app=$1 channel=$2 archive=$3 runtime_version=$4 expo_config=$5
: "${OTA_URL:?}" "${OTA_TOKEN:?}"
api=${OTA_URL%/}/api
jobs=${OTA_JOBS:-3}
id_file=$archive.upload-id
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
size=$(wc -c <"$archive" | tr -d ' ')
sha=$(sha256sum <"$archive" | cut -d' ' -f1)

log() { printf 'ota-publish: %s\n' "$*" >&2; }

# pause <seconds>: OTA_RETRY_DELAY overrides every wait, for tests.
pause() { sleep "${OTA_RETRY_DELAY:-$1}"; }

# request <response-file> <curl args...>: prints the HTTP status, 000 when
# there was no response. The token reaches curl through a pipe, not its
# arguments, which other processes can read.
request() {
  local out=$1
  shift
  : >"$out"
  curl -sS --connect-timeout 20 -o "$out" -w '%{http_code}' \
    -H @<(printf 'Authorization: Bearer %s\n' "$OTA_TOKEN") "$@" || true
}

# field <response-file> <jq filter>: empty when the body is not JSON, as when
# a proxy answered.
field() { jq -r "$2 // empty" "$1" 2>/dev/null || true; }

fail() {
  log "$1: $(head -c 2000 "$2")"
  exit 1
}

# slice <part>: writes the part's bytes, without a copy on disk.
slice() {
  head -c "$part_size" < <(tail -c "+$((($1 - 1) * part_size + 1))" "$archive")
}

# open_upload resumes the upload in $id_file or starts one, and sets id,
# state, part_size, part_count and received.
open_upload() {
  local code r=$tmp/open try
  if [ -s "$id_file" ]; then
    id=$(cat "$id_file")
    for try in 1 2 3 4 5; do
      code=$(request "$r" --max-time 60 "$api/uploads/$id")
      case $code in 200 | 4??) break ;; esac
      pause $((try * 2))
    done
    state=$(field "$r" .state)
    if [ "$code" = 200 ] && [ "$state" = published ]; then return; fi
    if [ "$code" = 200 ] && [ "$(field "$r" .sha256)" = "$sha" ]; then
      log "resuming the upload"
      read_upload "$r"
      return
    fi
    case $code in 200 | 404) rm -f "$id_file" ;; *) fail "reading the upload: HTTP $code" "$r" ;; esac
  fi
  for try in $(seq 20); do
    code=$(jq -n --argjson size "$size" --arg sha256 "$sha" '{$size, $sha256}' |
      request "$r" --max-time 60 -H 'Content-Type: application/json' --data-binary @- "$api/uploads")
    case $code in
      201)
        read_upload "$r"
        printf '%s\n' "$id" >"$id_file"
        return
        ;;
      000 | 429 | 5??) log "the server cannot take an upload now (HTTP $code $(field "$r" .code)); waiting" ;;
      *) break ;;
    esac
    pause 30
  done
  fail "starting an upload: HTTP $code" "$r"
}

read_upload() {
  id=$(field "$1" .uploadId) state=$(field "$1" .state)
  part_size=$(field "$1" .partSize) part_count=$(field "$1" .partCount)
  received=" $(field "$1" '.receivedParts | join(" ")') "
}

send_part() {
  local n=$1 code sum r=$tmp/part-$1 try
  sum=$(slice "$n" | sha256sum | cut -d' ' -f1)
  for try in 1 2 3 4 5; do
    code=$(slice "$n" | request "$r" -T - --speed-limit 1000 --speed-time 60 \
      -H "X-Part-SHA256: $sum" "$api/uploads/$id/parts/$n")
    case $code in
      204) return ;;
      404 | 409) return 1 ;;
    esac
    log "part $n: HTTP $code $(field "$r" .error); try $try"
    pause $((try * 2))
  done
  return 1
}

# send_parts sends what the server lacks, $jobs parts at a time.
send_parts() {
  local w pids=() pid ok=0
  for ((w = 1; w <= jobs; w++)); do
    (
      for ((n = w; n <= part_count; n += jobs)); do
        case $received in *" $n "*) continue ;; esac
        send_part "$n" || exit 1
      done
    ) &
    pids+=($!)
  done
  for pid in "${pids[@]}"; do wait "$pid" || ok=1; done
  return $ok
}

# publish returns 1 when the upload has to be opened again.
publish() {
  local code r=$tmp/publish try=0 errors=0
  local form=(--form-string "uploadId=$id" --form-string "runtimeVersion=$runtime_version"
    -F "expoConfig=<$expo_config")
  [ -z "${OTA_MESSAGE:-}" ] || form+=(--form-string "message=$OTA_MESSAGE")
  [ -z "${OTA_GIT_COMMIT:-}" ] || form+=(--form-string "gitCommit=$OTA_GIT_COMMIT")
  # Repeating the call is always safe: the server publishes an upload once.
  while [ $((try += 1)) -le 60 ]; do
    code=$(request "$r" --max-time 180 "${form[@]}" "$api/apps/$app/channels/$channel/updates")
    case $code in
      201)
        rm -f "$id_file"
        cat "$r"
        return
        ;;
      202) pause 2 ;;
      000 | 429 | 5??)
        log "publishing: HTTP $code $(field "$r" .code); trying again"
        [ $((errors += 1)) -lt 10 ] || break
        pause 10
        ;;
      *)
        case $(field "$r" .code) in unknown_upload | missing_parts) return 1 ;; esac
        case $code in
          400 | 409 | 422)
            # The server refused this archive or these fields for good.
            request "$tmp/abort" --max-time 60 -X DELETE "$api/uploads/$id" >/dev/null
            rm -f "$id_file"
            ;;
        esac
        break
        ;;
    esac
  done
  fail "publishing: HTTP $code" "$r"
}

for round in 1 2 3 4 5; do
  open_upload
  if [ "$state" = uploading ]; then
    log "sending $part_count parts of up to $part_size bytes"
    # Opening the upload again tells whether it is still there.
    send_parts || { log "some parts did not arrive"; continue; }
  fi
  if publish; then exit 0; fi
  log "the server lost the upload or some of its parts; round $round"
done
log "giving up; run the same command again to resume"
exit 1
