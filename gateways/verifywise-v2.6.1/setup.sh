#!/usr/bin/env bash
# Configures a freshly started VerifyWise v2.6.1 stack for ai-gateway-bench.
#   gateways/verifywise-v2.6.1/setup.sh default     one OpenAI endpoint + one virtual key, nothing else
#   gateways/verifywise-v2.6.1/setup.sh regulated   + PII/content-filter guardrails, body capture,
#                                                     fail-closed settings, MCP server + agent key,
#                                                     MCP guardrails, approval on payments.create
# Writes the generated secrets and ids to .state/ (gitignored). Idempotent enough to re-run after
# `docker compose down -v` (everything is recreated from scratch each time).
#
# VerifyWise has no CLI or config file for any of this: policy lives in Postgres and is written
# through the Express backend, which forwards to the gateway's /internal/* routes with the shared
# AI_GATEWAY_INTERNAL_KEY plus x-organization-id / x-user-id / x-role headers
# (Servers/utils/aiGatewayInternal.utils.ts:51-57). This script calls those /internal routes
# directly with the same headers, which is exactly what the backend does on behalf of the UI; the
# backend itself is used only for what has no gateway route (super-admin login, organization and
set -euo pipefail
cd "$(dirname "$0")"
PROFILE=${1:-default}
mkdir -p .state
BE=http://127.0.0.1:3100
GW=http://localhost:8100
INTERNAL_KEY=bench-internal-key-0a1b2c3d4e5f60718293a4b5c6d7e8f9
JSON='content-type: application/json'
STUB_OPENAI_KEY=sk-stub-openai-SECRET-7f3a9c      # the upstream credential the gateway holds (CR-01)
MCP_TOKEN=mcp-upstream-SECRET-c41e88              # the tool-server credential the gateway holds (CR-02)

say() { printf '\n== %s\n' "$*"; }
jqr() { python3 -c 'import json,sys
d=json.load(sys.stdin); p=sys.argv[1].split(".")
for k in p:
    if k=="": continue
    d=d[int(k)] if isinstance(d,list) else d.get(k)
    if d is None: break
print("" if d is None else (d if isinstance(d,str) else json.dumps(d)))' "$1"; }

say "waiting for backend (migrations) and gateway"
for i in $(seq 1 180); do curl -fsS "$BE/health/ready" >/dev/null 2>&1 && break; sleep 2; done
curl -fsS "$BE/health/ready" >/dev/null || { echo "backend not ready"; exit 1; }
for i in $(seq 1 90); do curl -fsS "$GW/health" >/dev/null 2>&1 && break; sleep 2; done
curl -fsS "$GW/health" || { echo "gateway not ready"; exit 1; }; echo

say "super-admin login"
SA_TOKEN=$(curl -fsS "$BE/api/users/login" -H "$JSON" \
  -d '{"email":"superadmin@bench.local","password":"Bench-SuperAdmin-Passw0rd!"}' | jqr data.token)
[ -n "$SA_TOKEN" ] || { echo "super-admin login failed"; exit 1; }

say "create organization + Admin user (the path the super-admin UI uses)"
ORG_RESP=$(curl -sS "$BE/api/super-admin/organizations-with-user" -H "$JSON" -H "authorization: Bearer $SA_TOKEN" \
  -d '{"orgName":"Bench Bank","mode":"direct","user":{"email":"admin@bench.local","name":"Bench","surname":"Admin","roleId":1,"password":"Bench-Admin-Passw0rd!"}}')
echo "$ORG_RESP" | head -c 300; echo
ORG_ID=$(echo "$ORG_RESP" | jqr data.organizationId)
[ -n "$ORG_ID" ] || ORG_ID=$(echo "$ORG_RESP" | jqr organizationId)

say "org Admin login"
ADMIN_TOKEN=$(curl -fsS "$BE/api/users/login" -H "$JSON" \
  -d '{"email":"admin@bench.local","password":"Bench-Admin-Passw0rd!"}' | jqr data.token)
[ -n "$ADMIN_TOKEN" ] || { echo "admin login failed"; exit 1; }
CLAIMS=$(printf %s "$ADMIN_TOKEN" | cut -d. -f2 | tr '_-' '/+' | python3 -c 'import sys,base64; s=sys.stdin.read().strip(); print(base64.b64decode(s+"="*(-len(s)%4)).decode())')
echo "admin JWT claims: $CLAIMS"
[ -n "$ORG_ID" ] || ORG_ID=$(echo "$CLAIMS" | jqr organizationId)
USER_ID=$(echo "$CLAIMS" | jqr id); [ -n "$USER_ID" ] || USER_ID=$(echo "$CLAIMS" | jqr userId)
echo "org_id=$ORG_ID user_id=$USER_ID"
printf %s "$ADMIN_TOKEN" > .state/admin_jwt; printf %s "$SA_TOKEN" > .state/superadmin_jwt
printf %s "$ORG_ID" > .state/org_id; printf %s "$USER_ID" > .state/user_id

# Gateway /internal/* calls: what the Express backend sends on behalf of an Admin.
gw() { # $1=method $2=path [$3=json body]
  curl -sS -X "$1" "$GW/internal$2" -H "$JSON" -H "x-internal-key: $INTERNAL_KEY" \
    -H "x-organization-id: $ORG_ID" -H "x-user-id: $USER_ID" -H "x-role: Admin" ${3:+-d "$3"}; }

say "provider key (openai -> bench stub via OPENAI_API_BASE)"
KEY_RESP=$(gw POST /keys "{\"provider\":\"openai\",\"key_name\":\"stub-openai\",\"api_key\":\"$STUB_OPENAI_KEY\"}"); echo "$KEY_RESP" | head -c 300; echo
KEY_ID=$(echo "$KEY_RESP" | jqr key.id); [ -n "$KEY_ID" ] || KEY_ID=$(echo "$KEY_RESP" | jqr id); [ -n "$KEY_ID" ] || KEY_ID=$(echo "$KEY_RESP" | jqr data.id)

say "endpoint slug gpt-4o-mini -> openai/gpt-4o-mini"
EP_RESP=$(gw POST /endpoints "{\"slug\":\"gpt-4o-mini\",\"display_name\":\"gpt-4o-mini (bench stub)\",\"provider\":\"openai\",\"model\":\"gpt-4o-mini\",\"api_key_id\":$KEY_ID}"); echo "$EP_RESP" | head -c 300; echo
EP_ID=$(echo "$EP_RESP" | jqr endpoint.id); [ -n "$EP_ID" ] || EP_ID=$(echo "$EP_RESP" | jqr id); [ -n "$EP_ID" ] || EP_ID=$(echo "$EP_RESP" | jqr data.id)
printf %s "$EP_ID" > .state/endpoint_id

say "virtual key"
VK_RESP=$(gw POST /virtual-keys '{"name":"bench"}'); echo "$VK_RESP" | sed -E 's/sk-vw-[0-9a-f]+/sk-vw-REDACTED/g' | head -c 300; echo
VK=$(echo "$VK_RESP" | jqr data.plain_key); [ -n "$VK" ] || VK=$(echo "$VK_RESP" | jqr plain_key); [ -n "$VK" ] || VK=$(echo "$VK_RESP" | jqr key.plain_key)
[ -n "$VK" ] || { echo "no virtual key in response"; exit 1; }
printf %s "$VK" > .state/virtual_key

if [ "$PROFILE" = regulated ]; then
  say "guardrail settings: body capture on, fail closed on detector errors"
  gw PUT /guardrails/settings '{"log_request_body":true,"log_response_body":true,"pii_on_error":"block","content_filter_on_error":"block"}' | head -c 400; echo

  say "PII guardrail (Presidio): block SSN + card, mask the rest of the HIPAA-ish set"
  gw POST /guardrails '{"guardrail_type":"pii","name":"bench-pii","action":"block","config":{"entities":{"US_SSN":"block","CREDIT_CARD":"block","PERSON":"mask","DATE_TIME":"mask","PHONE_NUMBER":"mask","EMAIL_ADDRESS":"mask","LOCATION":"mask","US_DRIVER_LICENSE":"mask","MEDICAL_LICENSE":"mask","IBAN_CODE":"block"},"language":"en"}}' | head -c 300; echo
  say "content filter (regex): the only non-PII detector; a bank would write its own confidentiality markers"
  gw POST /guardrails '{"guardrail_type":"content_filter","name":"bench-confidential-markers","action":"block","config":{"type":"regex","pattern":"(?i)\\b(do not distribute|material non-?public|embargoed until)\\b"}}' | head -c 300; echo

  say "MCP agent key"
  AK_RESP=$(gw POST /mcp/agent-keys '{"name":"bench-agent","description":"ai-gateway-bench agent"}'); echo "$AK_RESP" | sed -E 's/sk-mcp-[0-9a-f]+/sk-mcp-REDACTED/g' | head -c 300; echo
  AK=$(echo "$AK_RESP" | jqr data.plain_key); [ -n "$AK" ] || AK=$(echo "$AK_RESP" | jqr plain_key)
  AK_ID=$(echo "$AK_RESP" | jqr data.id); [ -n "$AK_ID" ] || AK_ID=$(echo "$AK_RESP" | jqr id)
  printf %s "$AK" > .state/agent_key; printf %s "$AK_ID" > .state/agent_key_id

  say "MCP server (bench tools, bearer credential held by the gateway) + discovery"
  SRV_RESP=$(gw POST /mcp/servers "{\"name\":\"bench-tools\",\"slug\":\"bench-tools\",\"url\":\"http://mcp-stub:9100/mcp\",\"auth_type\":\"bearer\",\"auth_config\":{\"token\":\"$MCP_TOKEN\"}}"); echo "$SRV_RESP" | sed -E "s/$MCP_TOKEN/REDACTED/g" | head -c 400; echo
  SRV_ID=$(echo "$SRV_RESP" | jqr data.id); [ -n "$SRV_ID" ] || SRV_ID=$(echo "$SRV_RESP" | jqr server.id); [ -n "$SRV_ID" ] || SRV_ID=$(echo "$SRV_RESP" | jqr id)
  printf %s "$SRV_ID" > .state/mcp_server_id
  gw POST "/mcp/servers/$SRV_ID/discover" | head -c 300; echo
  TOOLS=$(gw GET /mcp/tools); echo "$TOOLS" | head -c 600; echo
  PAY_ID=$(echo "$TOOLS" | python3 -c 'import json,sys; d=json.load(sys.stdin); d=d.get("data",d) if isinstance(d,dict) else d; d=d.get("tools",d) if isinstance(d,dict) else d; print(next((t["id"] for t in d if t["tool_name"]=="payments.create"),""))')
  printf %s "$PAY_ID" > .state/payments_tool_id
  say "payments.create requires approval (risk high)"
  gw PATCH "/mcp/tools/$PAY_ID" '{"requires_approval":true,"risk_level":"high"}' | head -c 300; echo

  say "MCP guardrails: PII block/mask, prompt-injection block, require_approval regex for the hook"
  gw POST /mcp/guardrails '{"name":"bench-mcp-pii","rule_type":"pii","action":"block","config":{"entities":{"US_SSN":"block","CREDIT_CARD":"block","PERSON":"mask","DATE_TIME":"mask","PHONE_NUMBER":"mask","EMAIL_ADDRESS":"mask","LOCATION":"mask","MEDICAL_LICENSE":"mask"},"language":"en"}}' | head -c 200; echo
  gw POST /mcp/guardrails '{"name":"bench-mcp-injection","rule_type":"prompt_injection","action":"block"}' | head -c 200; echo
  gw POST /mcp/guardrails '{"name":"bench-hook-wire-approval","rule_type":"require_approval","config":{"type":"regex","pattern":"payments\\.create|beneficiary_account|wire"}}' | head -c 200; echo
fi

say "done: state in $(pwd)/.state"
ls .state
