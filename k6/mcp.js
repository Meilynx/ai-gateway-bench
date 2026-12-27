// k6 load test for agent actions (MCP over HTTP). Calls arrive at a fixed rate.
// Each virtual user opens one session, then calls the tool. Run it once against the stand-in tool
// server and once through the gateway: the difference is the time the gateway adds.
//
//   k6 run -e MCP_URL=http://host:port/mcp -e API_KEY=... -e AUTH_STYLE=bearer -e TOOL=payments.create \
//     -e RATE=50 -e DURATION=2m -e INIT=true --summary-export out.json k6/mcp.js
//
// Settings: MCP_URL, API_KEY, AUTH_STYLE (bearer|x-api-key|both|none|header:<Name>), EXTRA_HEADERS (JSON),
// TOOL, ARGS (JSON; by default the payment in controls/payloads/wire.json with a new memo on each call),
// INIT (true|false), RATE, DURATION, PRE_VUS, OK_RPC (true: a JSON-RPC error counts as a failure).
import http from "k6/http";
import { check } from "k6";
import { Trend, Counter } from "k6/metrics";
import exec from "k6/execution";

const URL = __ENV.MCP_URL;
const API_KEY = __ENV.API_KEY || "";
const AUTH_STYLE = __ENV.AUTH_STYLE || "bearer";
const TOOL = __ENV.TOOL || "payments.create";
const INIT = (__ENV.INIT || "true") === "true";
const OK_RPC = (__ENV.OK_RPC || "true") === "true";
const baseArgs = __ENV.ARGS ? JSON.parse(__ENV.ARGS) : {
  amount: "248000.00", currency: "USD", beneficiary_name: "Northgate Industrial Supply LLC",
  beneficiary_account: "021000021-883120044", originator_account: "TREAS-OP-01",
};

const callMs = new Trend("mcp_call_ms", true);
const initMs = new Trend("mcp_init_ms", true);
const outcomes = new Counter("mcp_outcomes");

export const options = {
  scenarios: {
    load: {
      executor: "constant-arrival-rate", rate: Number(__ENV.RATE || 20), timeUnit: "1s",
      duration: __ENV.DURATION || "2m", preAllocatedVUs: Number(__ENV.PRE_VUS || 100), exec: "call",
    },
  },
  summaryTrendStats: ["min", "med", "avg", "p(90)", "p(95)", "p(99)", "max"],
};

const headers = { "content-type": "application/json", accept: "application/json, text/event-stream" };
if (AUTH_STYLE === "bearer" || AUTH_STYLE === "both") headers.authorization = `Bearer ${API_KEY}`;
if (AUTH_STYLE === "x-api-key" || AUTH_STYLE === "both") headers["x-api-key"] = API_KEY;
if (AUTH_STYLE.startsWith("header:")) headers[AUTH_STYLE.slice(7)] = API_KEY;
if (__ENV.EXTRA_HEADERS) Object.assign(headers, JSON.parse(__ENV.EXTRA_HEADERS));

let session = null; // per-VU (each VU has its own JS runtime)
let rpcId = 0;

function rpcResult(res) {
  // JSON response, or SSE with one or more `data:` lines; return the last JSON-RPC message.
  const body = String(res.body || "");
  if ((res.headers["Content-Type"] || "").includes("text/event-stream")) {
    const datas = body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
    for (let i = datas.length - 1; i >= 0; i--) { try { return JSON.parse(datas[i]); } catch (_) {} }
    return null;
  }
  try { return JSON.parse(body); } catch (_) { return null; }
}

function post(msg) {
  const h = Object.assign({}, headers);
  if (session) h["mcp-session-id"] = session;
  return http.post(URL, JSON.stringify(msg), { headers: h, timeout: "60s" });
}

function init() {
  const res = post({ jsonrpc: "2.0", id: ++rpcId, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ai-gateway-bench", version: "1" } } });
  initMs.add(res.timings.duration);
  session = res.headers["Mcp-Session-Id"] || res.headers["mcp-session-id"] || "";
  post({ jsonrpc: "2.0", method: "notifications/initialized" });
  if (!session) session = "";
}

export function call() {
  if (INIT && session === null) init();
  const args = Object.assign({}, baseArgs, { memo: `bench ${exec.vu.idInTest}-${exec.vu.iterationInScenario}` });
  const res = post({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name: TOOL, arguments: args } });
  callMs.add(res.timings.duration);
  const msg = rpcResult(res);
  const rpcOk = !!(msg && msg.result && !msg.result.isError);
  outcomes.add(1, { status: String(res.status), rpc: rpcOk ? "ok" : msg && msg.error ? `err${msg.error.code}` : "bad" });
  check(res, { "http 200": (r) => r.status === 200, "rpc ok": () => !OK_RPC || rpcOk });
}
