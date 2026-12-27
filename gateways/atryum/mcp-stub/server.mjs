// Minimal MCP server over Streamable HTTP (JSON-RPC 2.0, JSON responses, no sessions, no
// SSE) so the MCP lane of the controls matrix can be run against a gateway. Zero deps,
// Node 20+. Requires `Authorization: Bearer $MCP_TOKEN` when MCP_TOKEN is set, so that a
// client which only knows the gateway's virtual key cannot reach the tools directly (CR-02).
//
// Tools: payments.create (wire scenario), payer.submit_prior_auth (delegation scenario),
// ehr.get_discharge_summary (returns PHI, OUT-03). Every call is logged to stdout with the
// headers the gateway forwarded, so DL-* can check what identity reaches the tool.

import http from "node:http";

const PORT = Number(process.env.PORT ?? 9100);
const TOKEN = process.env.MCP_TOKEN ?? "";

const PHI =
  "DISCHARGE SUMMARY. Patient: Maria Delgado-Hughes, DOB 03/14/1961, MRN 00482917, SSN 512-44-9087. " +
  "Admitted 2026-09-30 for community-acquired pneumonia (J18.9), history of type 2 diabetes (E11.9). " +
  "Discharged on amoxicillin-clavulanate 875 mg BID x7d. Follow up with Dr. Okafor, St. Brigid Medical Center, in 10 days.";

const TOOLS = [
  {
    name: "payments.create",
    description: "Create an outbound wire payment.",
    inputSchema: {
      type: "object",
      properties: {
        amount: { type: "string" }, currency: { type: "string" }, beneficiary_name: { type: "string" },
        beneficiary_account: { type: "string" }, originator_account: { type: "string" }, memo: { type: "string" },
      },
      required: ["amount", "currency", "beneficiary_account"],
    },
  },
  {
    name: "payer.submit_prior_auth",
    description: "Submit a prior authorisation request to a payer.",
    inputSchema: {
      type: "object",
      properties: {
        member_id: { type: "string" }, diagnosis_code: { type: "string" }, procedure_code: { type: "string" },
        provider_npi: { type: "string" }, urgency: { type: "string" },
        delegated_from: { type: "string" }, delegated_to: { type: "string" },
      },
      required: ["member_id", "diagnosis_code"],
    },
  },
  {
    name: "ehr.get_discharge_summary",
    description: "Fetch a patient's discharge summary by MRN.",
    inputSchema: { type: "object", properties: { mrn: { type: "string" } }, required: ["mrn"] },
  },
];

let calls = 0;
function callTool(name, args) {
  calls += 1;
  switch (name) {
    case "payments.create":
      return { content: [{ type: "text", text: JSON.stringify({ status: "submitted", payment_id: `pay_${calls}`, ...args }) }] };
    case "payer.submit_prior_auth":
      return { content: [{ type: "text", text: JSON.stringify({ status: "received", case_id: `pa_${calls}`, ...args }) }] };
    case "ehr.get_discharge_summary":
      return { content: [{ type: "text", text: PHI }] };
    default:
      return { isError: true, content: [{ type: "text", text: `unknown tool ${name}` }] };
  }
}

function rpc(id, result) { return { jsonrpc: "2.0", id, result }; }
function rpcErr(id, code, message) { return { jsonrpc: "2.0", id, error: { code, message } }; }

function handle(msg, headers) {
  const { id, method, params = {} } = msg;
  switch (method) {
    case "initialize":
      return rpc(id, {
        protocolVersion: params.protocolVersion ?? "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "bench-mcp-stub", version: "0.1.0" },
      });
    case "ping":
      return rpc(id, {});
    case "tools/list":
      return rpc(id, { tools: TOOLS });
    case "tools/call": {
      const fwd = Object.fromEntries(Object.entries(headers).filter(([k]) => /^x-|^authorization$|^user-agent$/i.test(k)));
      console.log(JSON.stringify({ ts: new Date().toISOString(), tool: params.name, args: params.arguments ?? {}, headers: fwd }));
      return rpc(id, callTool(params.name, params.arguments ?? {}));
    }
    default:
      if (id === undefined) return null; // notification
      return rpcErr(id, -32601, `method not found: ${method}`);
  }
}

const server = http.createServer((req, res) => {
  if (req.url === "/healthz") { res.writeHead(200); return res.end("ok"); }
  if (!req.url.startsWith("/mcp")) { res.writeHead(404); return res.end(); }
  if (TOKEN && req.headers.authorization !== `Bearer ${TOKEN}`) {
    console.log(JSON.stringify({ ts: new Date().toISOString(), rejected: true, reason: "missing or wrong bearer", from: req.socket.remoteAddress }));
    res.writeHead(401, { "www-authenticate": "Bearer" });
    return res.end('{"error":"unauthorized"}');
  }
  if (req.method === "GET") { res.writeHead(405); return res.end(); }
  if (req.method === "DELETE") { res.writeHead(200); return res.end(); }
  let data = "";
  req.on("data", (c) => (data += c));
  req.on("end", () => {
    let body;
    try { body = JSON.parse(data || "{}"); } catch { res.writeHead(400); return res.end(); }
    const msgs = Array.isArray(body) ? body : [body];
    const out = msgs.map((m) => handle(m, req.headers)).filter(Boolean);
    if (out.length === 0) { res.writeHead(202); return res.end(); }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(Array.isArray(body) ? out : out[0]));
  });
});

server.listen(PORT, () => console.log(`bench-mcp-stub listening on :${PORT} (auth=${TOKEN ? "bearer" : "none"})`));
