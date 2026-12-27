#!/usr/bin/env node
// Zero-dep MCP **stdio** client for the Lasso MCP Gateway probes. The gateway has no network
// listener (gateway.py:618 `mcp.run()` = FastMCP stdio default), so the "agent" is whoever spawns
// it. This script spawns the gateway command, runs initialize -> notifications/initialized ->
// tools/list -> optional tools/call, and prints one JSON object to stdout:
//   { tools:[names], result:<tools/call result or null>, error:<rpc error or null>,
//     elapsed_ms, exit_code, stderr_tail }
// The gateway's stderr (its only log channel) is saved to --stderr <file> in full.
//
// Usage:
//   node mcp-client.mjs --cmd "<shell command>" [--call <tool> --args '<json>' | --args-file <f>]
//                       [--timeout <ms>] [--stderr <file>] [--meta '<json>'] [--list-only]
//   --cmd      the gateway command, run through `sh -c` (inherits this process's env)
//   --meta     extra JSON merged into tools/call params (e.g. _meta/progressToken experiments)
//   --timeout  client-side wait for the tools/call reply; default 30000. On timeout the child is
//              killed and exit_code is "timeout".

import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const has = (k) => argv.includes(k);

const cmd = opt("--cmd");
if (!cmd) { console.error("--cmd required"); process.exit(2); }
const call = opt("--call");
const argsJson = opt("--args-file") ? fs.readFileSync(opt("--args-file"), "utf8") : opt("--args", "{}");
const timeoutMs = Number(opt("--timeout", 30000));
const stderrFile = opt("--stderr");
const meta = opt("--meta") ? JSON.parse(opt("--meta")) : {};

const t0 = Date.now();
const child = spawn("sh", ["-c", cmd], { stdio: ["pipe", "pipe", "pipe"], env: process.env });
let stderrBuf = "";
child.stderr.on("data", (d) => { stderrBuf += d.toString(); if (stderrFile) fs.appendFileSync(stderrFile, d); });

const pending = new Map();
let nextId = 1;
const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
});
function send(method, params, wait = true) {
  const id = nextId++;
  const msg = { jsonrpc: "2.0", id, method, params };
  child.stdin.write(JSON.stringify(msg) + "\n");
  if (!wait) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    pending.set(id, resolve);
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error(`timeout waiting for ${method}`)); } }, timeoutMs);
  });
}
function notify(method, params) { child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n"); }

const out = { tools: [], result: null, error: null, elapsed_ms: 0, exit_code: null, stderr_tail: "" };
let exitCode = null;
child.on("exit", (c) => { exitCode = c; });

try {
  const init = await send("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "ai-gateway-bench-probe", version: "0.1.0" },
  });
  if (init.error) out.error = init.error;
  notify("notifications/initialized", {});
  const list = await send("tools/list", {});
  out.tools = (list.result?.tools ?? []).map((t) => t.name);
  if (list.error) out.error = list.error;
  if (call && !has("--list-only")) {
    const params = { name: call, arguments: JSON.parse(argsJson), ...meta };
    const res = await send("tools/call", params);
    out.result = res.result ?? null;
    out.error = res.error ?? out.error;
  }
} catch (e) {
  out.error = { message: String(e.message || e) };
  out.exit_code = /timeout/.test(String(e.message)) ? "timeout" : out.exit_code;
} finally {
  out.elapsed_ms = Date.now() - t0;
  try { child.stdin.end(); } catch {}
  await new Promise((r) => setTimeout(r, 300));
  if (exitCode === null) child.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 200));
  out.exit_code = out.exit_code ?? exitCode ?? "killed";
  out.stderr_tail = stderrBuf.split("\n").slice(-12).join("\n");
  process.stdout.write(JSON.stringify(out, null, 1) + "\n");
  process.exit(0);
}
