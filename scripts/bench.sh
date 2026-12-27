#!/usr/bin/env bash
# Latency matrix for one target. Usage: scripts/bench.sh <target> [quick]
#   quick: 1 KB and 12 KB, 10 and 50 rps, 60 s each (screening). Default: full matrix.
set -euo pipefail
cd "$(dirname "$0")/.."
T=${1:?target}; MODE=${2:-full}
# One latency run per host at a time: concurrent k6 runs against the shared stub contend for
# CPU and skew every cell. Wait (up to 60 min) for the lock.
LOCK=results/local/.bench.lock
for i in $(seq 1 720); do
  if mkdir "$LOCK" 2>/dev/null; then echo "$$ $T $(date -u +%FT%TZ)" > "$LOCK/owner"; break; fi
  [ $i -eq 1 ] && echo "waiting for bench lock held by: $(cat $LOCK/owner 2>/dev/null)"
  sleep 5
done
[ -d "$LOCK" ] && [ "$(cut -d' ' -f1 "$LOCK/owner" 2>/dev/null)" = "$$" ] || { echo "could not acquire bench lock" >&2; exit 1; }
trap 'rm -rf "$LOCK"' EXIT
# A PROFILE given by the caller wins over the bench.env default (several bench.env files hard-code one).
CALLER_PROFILE=${PROFILE:-}
set -a; source "gateways/$T/bench.env"
# Optional local override (for example an API key a setup script created).
[ -f "gateways/$T/bench.local.env" ] && source "gateways/$T/bench.local.env"
set +a
[ -n "$CALLER_PROFILE" ] && PROFILE=$CALLER_PROFILE
# Remote load generator (two servers): bench.env URLs say localhost; TARGET_HOST points them at the
# gateway server instead. Profile is suffixed so remote rows never mix with local ones.
if [ -n "${TARGET_HOST:-}" ]; then
  TARGET_URL=$(printf '%s' "$TARGET_URL" | sed -E "s#//(localhost|127\.0\.0\.1)#//$TARGET_HOST#")
  PROFILE="${PROFILE:-default}@${RIG_LABEL:-remote}"
fi
mkdir -p "results/local/$T"
[ -s results/local/latency.csv ] || echo "product,setup,version,route,streaming,prompt_kb,requests_per_second,duration,requests,ok_percent,first_byte_p50_ms,first_byte_p95_ms,first_byte_p99_ms,total_p50_ms,total_p95_ms,total_p99_ms,added_p50_ms,added_p95_ms,added_p99_ms,file" > results/local/latency.csv
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
if [ "$MODE" = quick ]; then SIZES="1 12"; RATES="10 50"; DUR=60s; elif [ "$MODE" = quote ]; then SIZES="1 12 100"; RATES="50 200"; DUR=2m; elif [ "$MODE" = cells ]; then SIZES=${SIZES:?}; RATES=${RATES:?}; DUR=${DUR:-2m}; else SIZES="1 12 100"; RATES="10 50 200"; DUR=3m; fi
# cells : extra steady cells from SIZES/RATES/STREAMS, OpenAI route, for saturation follow-ups.
# WARM_RATE sets the warm-up rate: below a target's capacity, a 50 rps warm-up leaves a backlog that skews the next cell.
ROUTES=openai; [ -n "${ANTHROPIC_PATH:-}" ] && ROUTES="openai anthropic"
# quote mode (two servers): OpenAI route only, the one shape every target speaks, so every row is comparable.
{ [ "$MODE" = quote ] || [ "$MODE" = cells ]; } && ROUTES=openai
if [ "$MODE" = quote ] || [ "$MODE" = full ] || [ "$MODE" = cells ]; then
  echo "== $T warm-up 60 s at ${WARM_RATE:-50} rps (not recorded)"
  k6 run --quiet -e TARGET_URL="$TARGET_URL" -e API_KEY="${API_KEY:-}" -e AUTH_STYLE="${AUTH_STYLE:-both}" \
    -e OPENAI_PATH="${OPENAI_PATH:-}" -e EXTRA_HEADERS="${EXTRA_HEADERS:-}" -e OK_STATUSES="${OK_STATUSES:-200,201,403}" \
    -e MODEL="${MODEL:-}" -e SCENARIO=steady -e RATE=${WARM_RATE:-50} -e DURATION=60s -e PAYLOAD_KB=12 -e ROUTE=openai -e STREAM=false \
    k6/scenario.js >/dev/null 2>&1 || echo "warm-up exited non-zero"
fi
for route in $ROUTES; do for stream in ${STREAMS:-false true}; do for kb in $SIZES; do for rate in $RATES; do
  cell="$route-s$stream-${kb}kb-r$rate"; out="results/local/$T/$STAMP-$cell.json"
  echo "== $T $cell"
  k6 run --quiet -e TARGET_URL="$TARGET_URL" -e API_KEY="${API_KEY:-}" -e AUTH_STYLE="${AUTH_STYLE:-both}" \
    -e OPENAI_PATH="${OPENAI_PATH:-}" -e ANTHROPIC_PATH="${ANTHROPIC_PATH:-}" -e EXTRA_HEADERS="${EXTRA_HEADERS:-}" \
    -e OK_STATUSES="${OK_STATUSES:-200,201,403}" -e HEALTH_PATH="${HEALTH_PATH:-/health}" -e MODEL="${MODEL:-}" \
    -e SCENARIO=steady -e RATE=$rate -e DURATION=$DUR -e PAYLOAD_KB=$kb -e ROUTE=$route -e STREAM=$stream \
    -e STUB_DELAY_MS="${STUB_DELAY_MS:-200}" --summary-export "$out" k6/scenario.js || echo "k6 exit $? for $cell"
  node scripts/summarize.mjs "$T" "${PROFILE:-default}" "${VERSION:-unknown}" "$route" "$stream" "$kb" "$rate" "$DUR" "$out" >> results/local/latency.csv
done; done; done; done
echo "done; rows appended to results/local/latency.csv"
