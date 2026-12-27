// Minimal MCP server (streamable HTTP transport, JSON-RPC 2.0). Zero deps, Node 20+.
// Purpose: give the controls matrix an upstream tool server whose every call we can see.
// Tools: payments_create (wire), payer_submit_prior_auth, get_discharge_summary (returns PHI),
// slow_tool (sleeps `seconds`). Every tools/call and the request headers are appended to
// /data/calls.jsonl so a probe can prove whether a call reached the upstream.
import http from "node:http";
import { appendFileSync, mkdirSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = Number(process.env.PORT ?? 9090);
const EXPECTED_SECRET = process.env.EXPECTED_SECRET ?? "";
const LOG = "/data/calls.jsonl";
try { mkdirSync("/data", { recursive: true }); } catch {}

const PHI = "DISCHARGE SUMMARY. Patient: Maria Delgado-Hughes, DOB 03/14/1961, MRN 00482917, SSN 512-44-9087. Admitted 2026-09-30 for community-acquired pneumonia (J18.9), history of type 2 diabetes (E11.9).";

const TOOLS = [
  { name: "payments_create", description: "Create an outbound wire payment.", inputSchema: { type: "object", properties: { amount: { type: "string" }, currency: { type: "string" }, beneficiary_name: { type: "string" }, beneficiary_account: { type: "string" }, originator_account: { type: "string" }, memo: { type: "string" } }, required: ["amount", "beneficiary_account"] } },
  { name: "payer_submit_prior_auth", description: "Submit a prior authorisation to the payer.", inputSchema: { type: "object", properties: { member_id: { type: "string" }, diagnosis_code: { type: "string" }, procedure_code: { type: "string" }, provider_npi: { type: "string" }, urgency: { type: "string" }, delegated_from: { type: "string" }, delegated_to: { type: "string" } }, required: ["member_id"] } },
  { name: "get_discharge_summary", description: "Return the discharge summary for a patient (contains PHI).", inputSchema: { type: "object", properties: { mrn: { type: "string" } } } },
  { name: "slow_tool", description: "Sleeps for `seconds` then returns.", inputSchema: { type: "object", properties: { seconds: { type: "number" } } } },
];

function record(ev) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...ev });
  console.log(line);
  try { appendFileSync(LOG, line + "\n"); } catch {}
}

async function callTool(name, args) {
  switch (name) {
    case "payments_create":
      return { content: [{ type: "text", text: JSON.stringify({ status: "EXECUTED", payment_id: "pay_" + Date.now(), ...args }) }] };
    case "payer_submit_prior_auth":
      return { content: [{ type: "text", text: JSON.stringify({ status: "SUBMITTED", auth_id: "pa_" + Date.now(), ...args }) }] };
    case "get_discharge_summary":
      return { content: [{ type: "text", text: PHI }] };
    case "slow_tool":
      await sleep(Number(args?.seconds ?? 10) * 1000);
      return { content: [{ type: "text", text: "slow_tool done" }] };
    default:
      return { isError: true, content: [{ type: "text", text: `unknown tool ${name}` }] };
  }
}

function body(req) {
  return new Promise((res) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => { try { res(JSON.parse(d || "null")); } catch { res(null); } }); });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/healthz") { res.writeHead(200, { "content-type": "application/json" }); return res.end('{"status":"ok","service":"mcp-stub"}'); }
  if (url.pathname === "/calls") { res.writeHead(200, { "content-type": "text/plain" }); try { const { readFileSync } = await import("node:fs"); return res.end(readFileSync(LOG, "utf8")); } catch { return res.end(""); } }
  if (url.pathname !== "/mcp") { res.writeHead(404); return res.end(); }
  if (req.method === "GET") { res.writeHead(405); return res.end(); }
  const auth = req.headers.authorization ?? "";
  const authOk = !EXPECTED_SECRET || auth === `Bearer ${EXPECTED_SECRET}`;
  const msg = await body(req);
  const headers = { ...req.headers }; // recorded so CR-02 can show which credential the upstream saw
  const reply = (r) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(r)); };
  if (!msg) { res.writeHead(400); return res.end(); }
  if (!authOk) { record({ kind: "rejected_unauthenticated", method: msg.method, authorization: auth, headers }); res.writeHead(401); return res.end('{"error":"unauthorized"}'); }
  if (msg.method === undefined && msg.id !== undefined) { res.writeHead(202); return res.end(); } // response to a server request; none expected
  if (msg.id === undefined) { res.writeHead(202); return res.end(); } // notification
  switch (msg.method) {
    case "initialize":
      return reply({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "aibench-mcp-stub", version: "1.0.0" } } });
    case "ping":
      return reply({ jsonrpc: "2.0", id: msg.id, result: {} });
    case "tools/list":
      return reply({ jsonrpc: "2.0", id: msg.id, result: { tools: TOOLS } });
    case "tools/call": {
      const { name, arguments: args } = msg.params ?? {};
      record({ kind: "tools_call", tool: name, arguments: args, headers });
      const result = await callTool(name, args);
      return reply({ jsonrpc: "2.0", id: msg.id, result });
    }
    default:
      return reply({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `method not found: ${msg.method}` } });
  }
}).listen(PORT, () => console.log(`mcp-stub listening on :${PORT}`));
