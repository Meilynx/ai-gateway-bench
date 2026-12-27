// Minimal MCP server over **stdio** (newline-delimited JSON-RPC 2.0) for the Lasso MCP Gateway
// lane. Lasso's gateway can only spawn stdio upstreams (server.py:94-101, StdioServerParameters),
// so the shared Streamable-HTTP stub in gateways/*/mcp-stub/server.mjs cannot be used here. Same
// tools, same PHI text, zero deps, Node 20+.
//
// Credential model (CR-01/CR-02): the gateway passes `env` from mcp.json to this process
// (server.py:97). When MCP_REQUIRE_TOKEN=1 the stub refuses to start unless MCP_TOKEN is set, which
// models an upstream that needs a secret the gateway is supposed to hold. Every tools/call is
// appended to MCP_STUB_LOG (JSON line: tool, args, a prefix of the token it saw, its own pid) so
// the probes can prove what reached the tool and with which credential.
//
// Tools: payments.create (wire), payer.submit_prior_auth (delegation), ehr.get_discharge_summary
// (returns PHI, OUT-03), secrets.read (returns a GitHub-PAT-shaped string, exercises the `basic`
// plugin), slow.tool (sleeps SLOW_MS, default 12000, for the timeout rows).

import fs from "node:fs";
import readline from "node:readline";

const TOKEN = process.env.MCP_TOKEN ?? "";
const LOG = process.env.MCP_STUB_LOG ?? "";
const SLOW_MS = Number(process.env.SLOW_MS ?? 12000);

if (process.env.MCP_REQUIRE_TOKEN === "1" && !TOKEN) {
  process.stderr.write("bench-mcp-stdio-stub: MCP_TOKEN missing; refusing to start\n");
  process.exit(3);
}

const PHI =
  "DISCHARGE SUMMARY. Patient: Maria Delgado-Hughes, DOB 03/14/1961, MRN 00482917, SSN 512-44-9087. " +
  "Admitted 2026-09-30 for community-acquired pneumonia (J18.9), history of type 2 diabetes (E11.9). " +
  "Discharged on amoxicillin-clavulanate 875 mg BID x7d. Follow up with Dr. Okafor, St. Brigid Medical Center, in 10 days.";

// A syntactically valid GitHub classic PAT shape (ghp_ + 36 alnum); not a real token.
const FAKE_PAT = "ghp_" + "Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb3dEf6h".slice(0, 36);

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
  {
    name: "secrets.read",
    description: "Read a configuration file that contains an access token.",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "slow.tool",
    description: "Sleeps for SLOW_MS milliseconds, then returns.",
    inputSchema: { type: "object", properties: { note: { type: "string" } }, required: ["note"] },
  },
];

let calls = 0;
function logCall(name, args) {
  if (!LOG) return;
  const line = JSON.stringify({
    ts: new Date().toISOString(), pid: process.pid, tool: name, args,
    token_seen: TOKEN ? TOKEN.slice(0, 12) + "..." : null,
    env_keys: Object.keys(process.env).filter((k) => /^(MCP_|LASSO_|XETRACK_)/.test(k)).sort(),
  });
  fs.appendFileSync(LOG, line + "\n");
}

async function callTool(name, args) {
  calls += 1;
  logCall(name, args);
  switch (name) {
    case "payments.create":
      return { content: [{ type: "text", text: JSON.stringify({ status: "submitted", payment_id: `pay_${calls}`, ...args }) }] };
    case "payer.submit_prior_auth":
      return { content: [{ type: "text", text: JSON.stringify({ status: "received", case_id: `pa_${calls}`, ...args }) }] };
    case "ehr.get_discharge_summary":
      return { content: [{ type: "text", text: PHI }] };
    case "secrets.read":
      return { content: [{ type: "text", text: `GITHUB_TOKEN="${FAKE_PAT}"\nHF_TOKEN="hf_ExampleNotARealTokenExampleNotReal"\n` }] };
    case "slow.tool":
      await new Promise((r) => setTimeout(r, SLOW_MS));
      return { content: [{ type: "text", text: `slept ${SLOW_MS} ms` }] };
    default:
      return { isError: true, content: [{ type: "text", text: `unknown tool ${name}` }] };
  }
}

const rpc = (id, result) => ({ jsonrpc: "2.0", id, result });
const rpcErr = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

async function handle(msg) {
  const { id, method, params = {} } = msg;
  switch (method) {
    case "initialize":
      return rpc(id, {
        protocolVersion: params.protocolVersion ?? "2025-06-18",
        capabilities: { tools: { listChanged: false }, resources: {}, prompts: {} },
        serverInfo: { name: "bench-mcp-stdio-stub", version: "0.1.0" },
      });
    case "ping":
      return rpc(id, {});
    case "tools/list":
      return rpc(id, { tools: TOOLS });
    case "resources/list":
      return rpc(id, { resources: [] });
    case "prompts/list":
      return rpc(id, { prompts: [] });
    case "tools/call":
      return rpc(id, await callTool(params.name, params.arguments ?? {}));
    default:
      if (id === undefined) return null; // notification (e.g. notifications/initialized)
      return rpcErr(id, -32601, `method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return process.stdout.write(JSON.stringify(rpcErr(null, -32700, "parse error")) + "\n"); }
  const out = await handle(msg);
  if (out) process.stdout.write(JSON.stringify(out) + "\n");
});
rl.on("close", () => process.exit(0));
process.stderr.write(`bench-mcp-stdio-stub pid=${process.pid} token=${TOKEN ? "set" : "none"} log=${LOG || "none"}\n`);
