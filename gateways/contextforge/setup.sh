#!/usr/bin/env bash
# One-time wiring after `docker compose --profile <p> up -d` in this directory:
#   1. mint a platform-admin JWT inside the container        -> .state/token
#   2. register the bench LLM stub as an OpenAI provider + model (gpt-4o-mini)
#   3. register the MCP tool stub as a federated gateway (bearer auth held by ContextForge)
#   4. create a virtual server exposing the discovered tools  -> .state/server_id, .state/tools.json
# Idempotent enough to re-run (409s are tolerated). Zero deps beyond curl, jq, docker.
# Usage: gateways/contextforge/setup.sh [default|regulated]      (run from anywhere)
set -euo pipefail
cd "$(dirname "$0")"
PROFILE=${1:-${PROFILE:-default}}
GW=${GW:-http://localhost:4444}
mkdir -p .state

JWT_SECRET_KEY=$(docker compose --profile "$PROFILE" config | awk '/JWT_SECRET_KEY:/{print $2; exit}')
STUB_OPENAI_KEY=$(docker compose --profile "$PROFILE" config | awk '/BENCH_STUB_OPENAI_KEY:/{print $2; exit}')
MCP_TOKEN=$(docker compose --profile "$PROFILE" config | awk '/BENCH_MCP_STUB_TOKEN:/{print $2; exit}')
SVC=gateway; [ "$PROFILE" = regulated ] && SVC=gateway-regulated

echo "# waiting for $GW/health"
for i in $(seq 1 60); do curl -fsS "$GW/health" >/dev/null 2>&1 && break; sleep 2; done
curl -fsS "$GW/health"; echo

# 1. JWT (vendor README step 7: python3 -m mcpgateway.utils.create_jwt_token --username <admin> --exp 10080 --secret $JWT_SECRET_KEY)
TOKEN=$(docker compose --profile "$PROFILE" exec -T "$SVC" python3 -m mcpgateway.utils.create_jwt_token \
  --username admin@bench.local --exp 10080 --secret "$JWT_SECRET_KEY" | tr -d '\r\n')
printf '%s' "$TOKEN" > .state/token
AUTH=(-H "Authorization: Bearer $TOKEN" -H 'content-type: application/json')
echo "# token minted ($(printf '%s' "$TOKEN" | wc -c | tr -d ' ') bytes); /version:"
curl -fsS "${AUTH[@]}" "$GW/version" | jq -c '{app: .app.name, version: .app.version}' 2>/dev/null || true

# 2. LLM provider + model (routers/llm_config_router.py mounted at /v1/llm by api/v1/__init__.py:275)
PROV=$(curl -s "${AUTH[@]}" "$GW/v1/llm/providers" -d "$(jq -cn --arg k "$STUB_OPENAI_KEY" \
  '{name:"bench-stub-openai", provider_type:"openai", api_base:"http://host.docker.internal:8080/v1", api_key:$k, default_model:"gpt-4o-mini"}')")
PROV_ID=$(echo "$PROV" | jq -r '.id // empty')
if [ -z "$PROV_ID" ]; then PROV_ID=$(curl -s "${AUTH[@]}" "$GW/v1/llm/providers" | jq -r '(.providers // .)[] | select(.name=="bench-stub-openai") | .id' | head -1); fi
echo "# provider id: $PROV_ID"
curl -s "${AUTH[@]}" "$GW/v1/llm/models" -d "$(jq -cn --arg p "$PROV_ID" \
  '{provider_id:$p, model_id:"gpt-4o-mini", model_name:"gpt-4o-mini", supports_chat:true, supports_streaming:true}')" | jq -c '{id, model_id, error: .detail}' 2>/dev/null || true

# 3. MCP gateway (schemas.GatewayCreate: name,url,transport,auth_type,auth_token). Stored encrypted (db.py EncryptedText / auth_value).
GWY=$(curl -s "${AUTH[@]}" "$GW/gateways" -d "$(jq -cn --arg t "$MCP_TOKEN" \
  '{name:"bench-tools", url:"http://mcp-stub:9100/mcp", transport:"STREAMABLEHTTP", auth_type:"bearer", auth_token:$t, visibility:"public"}')")
echo "$GWY" | jq -c '{id, name, auth_type, auth_value, error: .detail}' 2>/dev/null || echo "$GWY" | head -c 400
GWY_ID=$(echo "$GWY" | jq -r '.id // empty')
if [ -z "$GWY_ID" ]; then GWY_ID=$(curl -s "${AUTH[@]}" "$GW/gateways" | jq -r '.[] | select(.name=="bench-tools") | .id' | head -1); fi
printf '%s' "$GWY_ID" > .state/gateway_id

# discovered tools (names are <gateway-slug><GATEWAY_TOOL_NAME_SEPARATOR><tool>, separator default "-", config.py:3295)
curl -s "${AUTH[@]}" "$GW/tools" | jq -c '[.[] | select(.gatewayId==$g or .gateway_id==$g) | {id, name, originalName}]' --arg g "$GWY_ID" > .state/tools.json
cat .state/tools.json
TOOL_IDS=$(jq -c '[.[].id]' .state/tools.json)

# 4. virtual server (schemas.ServerCreate: associated_tools)
# POST /servers takes the ServerCreate under a "server" key (observed 422 'body.server Field required' otherwise)
SRV=$(curl -s "${AUTH[@]}" "$GW/servers" -d "$(jq -cn --argjson t "$TOOL_IDS" '{server:{name:"bench-server", description:"ai-gateway-bench MCP lane", associated_tools:$t, visibility:"public"}}')")
SRV_ID=$(echo "$SRV" | jq -r '.id // empty')
if [ -z "$SRV_ID" ]; then SRV_ID=$(curl -s "${AUTH[@]}" "$GW/servers" | jq -r '.[] | select(.name=="bench-server") | .id' | head -1); fi
printf '%s' "$SRV_ID" > .state/server_id
echo "# server id: $SRV_ID  -> MCP endpoint $GW/servers/$SRV_ID/mcp ; JSON-RPC shortcut $GW/rpc"

# smoke: one LLM request through to the stub
echo "# smoke LLM:"; curl -s -w '\nHTTP %{http_code}\n' "${AUTH[@]}" "$GW/v1/chat/completions" \
  -d '{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hello"}]}' | head -c 600; echo
# smoke MCP: tools/call via /rpc
TN=$(jq -r '.[] | select(.originalName=="payments.create" or (.name|test("payments"))) | .name' .state/tools.json | head -1)
echo "# smoke MCP tools/call $TN:"; curl -s -w '\nHTTP %{http_code}\n' "${AUTH[@]}" "$GW/rpc" \
  -d "$(jq -cn --arg n "$TN" '{jsonrpc:"2.0", id:1, method:"tools/call", params:{name:$n, arguments:{amount:"1.00", currency:"USD", beneficiary_account:"000"}}}')" | head -c 600; echo
