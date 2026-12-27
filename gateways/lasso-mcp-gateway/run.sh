#!/usr/bin/env bash
# Lasso MCP Gateway (lasso-security/mcp-gateway @ 7e7f1f6e, PyPI 1.2.1) for ai-gateway-bench.
# The gateway is a stdio MCP proxy with no network listener (gateway.py:618), so nothing "comes up":
# the agent spawns it per session and it spawns the upstream tool servers (server.py:94-101). This
# script prepares the environment and prints the spawn command.
#
#   gateways/lasso-mcp-gateway/run.sh setup              venv (Python 3.12 via uv), pin mcp<2, extras,
#                                                        spaCy model, render .state/mcp.*.json
#   gateways/lasso-mcp-gateway/run.sh smoke [profile]    one tools/call through the gateway to the stub
#   gateways/lasso-mcp-gateway/run.sh cmd [profile]      print the gateway command for mcp-client.mjs --cmd
#   gateways/lasso-mcp-gateway/run.sh docker-build       copy the clone to .state/src and build the image
#                                                        (compose.yaml then uses Dockerfile.bench on top)
#   gateways/lasso-mcp-gateway/run.sh clean              remove .state/
#
# Install source: LASSO_INSTALL_FROM=pypi (default; mcp-gateway==1.2.1, uploaded 2026-01-22, same day
# as HEAD) or LASSO_INSTALL_FROM=clone (copies $LASSO_CLONE, by default ~/lasso-mcp-gateway,
# to .state/src and installs the copy; the clone itself is never built in). `setup` diffs the
set -euo pipefail
cd "$(dirname "$0")"; D=$PWD
CLONE=${LASSO_CLONE:-$HOME/lasso-mcp-gateway}
SHA=7e7f1f6e5314819b3d0928128bb88eaea874b600
VENV=$D/.state/venv
PY=$VENV/bin/python
say() { printf '\n== %s\n' "$*"; }

render() { # render <profile> ; writes .state/mcp.<profile>.json (local) and .state/mcp.docker.<profile>.json
  local p=$1
  sed "s#__TARGET_DIR__#$D#g" "$D/mcp.$p.json" > "$D/.state/mcp.$p.json"
  sed -e "s#__TARGET_DIR__/.state/venv/bin/mcp-gateway#mcp-gateway#g" \
      -e "s#__TARGET_DIR__/.state/mcp.$p.json#/config/mcp.json#g" \
      -e "s#__TARGET_DIR__/mcp-stub#/bench/mcp-stub#g" \
      -e "s#__TARGET_DIR__/.state#/data#g" "$D/mcp.$p.json" > "$D/.state/mcp.docker.$p.json"
}

gateway_cmd() { # gateway_cmd <profile>
  local p=${1:-regulated}
  case $p in
    default)   echo "$VENV/bin/mcp-gateway --mcp-json-path $D/.state/mcp.default.json -p basic" ;;
    regulated) echo "$VENV/bin/mcp-gateway --mcp-json-path $D/.state/mcp.regulated.json -p basic -p presidio -p xetrack -p lasso" ;;
    scan)      echo "$VENV/bin/mcp-gateway --mcp-json-path $D/.state/mcp.regulated.json -p basic -p presidio -p xetrack --scan" ;;
    docker-default)   echo "docker compose -f $D/compose.yaml --profile default run --rm -i -T gateway-default" ;;
    docker-regulated) echo "docker compose -f $D/compose.yaml --profile regulated run --rm -i -T gateway-regulated" ;;
    *) echo "unknown profile $p" >&2; exit 2 ;;
  esac
}

case ${1:-} in
  setup)
    mkdir -p "$D/.state/xetrack-logs"
    say "venv (Python 3.12: pyproject says >=3.10; the vendor Dockerfile and PyPI wheels target 3.12; mcp<2 is required, issue #32)"
    command -v uv >/dev/null || { echo "uv not found (brew install uv)"; exit 1; }
    [ -x "$PY" ] || uv venv --python 3.12 "$VENV"
    if [ "${LASSO_INSTALL_FROM:-pypi}" = clone ]; then
      say "copying the source to .state/src for the build"
      rm -rf "$D/.state/src"; mkdir -p "$D/.state/src"
      (cd "$CLONE" && git archive --format=tar HEAD) | tar -x -C "$D/.state/src"
      SRC_SPEC="$D/.state/src"
    else
      SRC_SPEC="mcp-gateway==1.2.1"
    fi
    say "install $SRC_SPEC + extras (presidio, xetrack) with mcp pinned <2"
    # preshed<3.0.14: with preshed 3.0.14 + spaCy 3.8.16 on this host (macOS arm64, Python 3.12) every
    # spacy.load() raises "OverflowError: Python int too large to convert to C ssize_t" in
    # Environment issue, not the vendor's.
    uv pip install --python "$PY" "$SRC_SPEC" "mcp>=1.6.0,<2" "presidio-analyzer>=2.2.0" "presidio-anonymizer>=2.2.0" "xetrack>=0.3.4" "preshed<3.0.14"
    say "spaCy model for Presidio's default NLP config (en_core_web_lg)"
    # `python -m spacy download` shells out to `uv pip install` without VIRTUAL_ENV and fails in a uv venv;
    # install the matching model wheel directly (spaCy 3.8.x -> en_core_web_lg 3.8.0).
    "$PY" -c "import spacy; spacy.load('en_core_web_lg')" 2>/dev/null || uv pip install --python "$PY" \
      "en_core_web_lg @ https://github.com/explosion/spacy-models/releases/download/en_core_web_lg-3.8.0/en_core_web_lg-3.8.0-py3-none-any.whl"
    say "versions"
    "$PY" - <<'EOF'
import importlib.metadata as m
for p in ("mcp-gateway","mcp","presidio-analyzer","presidio-anonymizer","spacy","xetrack","httpx","pydantic"):
    try: print(f"{p}=={m.version(p)}")
    except m.PackageNotFoundError: print(f"{p}: not installed")
EOF
    say "installed package vs clone @ $SHA (empty diff = PyPI 1.2.1 is byte-identical to HEAD)"
    PKG=$("$PY" -c "import mcp_gateway,os; print(os.path.dirname(mcp_gateway.__file__))")
    diff -r -q -x '__pycache__' "$PKG" "$CLONE/mcp_gateway" && echo "identical" || echo "DIFFERS (note the difference)"
    say "render configs"
    render default; render regulated
    echo "written: $D/.state/mcp.default.json $D/.state/mcp.regulated.json (+ docker variants)"
    say "gateway commands"
    echo "default:   $(gateway_cmd default)"
    echo "regulated: $(gateway_cmd regulated)"
    ;;
  cmd) gateway_cmd "${2:-regulated}" ;;
  smoke)
    P=${2:-regulated}
    export XETRACK_DB_PATH="$D/.state/tracing.$P.db" XETRACK_LOGS_PATH="$D/.state/xetrack-logs"
    say "tools/list + tools/call stub_payments.create through the gateway ($P)"
    ARGS=$(python3 -I -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["arguments"]))' "$D/../../controls/payloads/wire.json")
    node "$D/mcp-client.mjs" --cmd "$(gateway_cmd "$P")" --call stub_payments.create --args "$ARGS" --stderr "$D/.state/smoke.$P.stderr.log"
    echo "-- stub saw:"; tail -n 1 "$D/.state/stub-calls.$P.jsonl" 2>/dev/null || echo "(no stub log line: the call did not reach the stub)"
    ;;
  docker-build)
    say "copy clone to .state/src and build the vendor Dockerfile with INSTALL_EXTRAS=presidio,xetrack (README.md:161-163)"
    rm -rf "$D/.state/src"; mkdir -p "$D/.state/src"
    (cd "$CLONE" && git archive --format=tar HEAD) | tar -x -C "$D/.state/src"
    docker build -t "lasso-mcp-gateway:$SHA" --build-arg INSTALL_EXTRAS=presidio,xetrack "$D/.state/src"
    mkdir -p "$D/.state/docker"; render default; render regulated
    echo "now: docker compose -f $D/compose.yaml --profile regulated build"
    ;;
  clean) rm -rf "$D/.state"; echo "removed $D/.state" ;;
  *) sed -n '2,20p' "$0"; exit 2 ;;
esac
