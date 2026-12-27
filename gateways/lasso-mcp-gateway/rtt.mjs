#!/usr/bin/env node
// Serial tools/call round-trip timing for the Lasso MCP Gateway: one long-lived stdio session,
// WARM warm-up calls (discarded) then N timed calls, for (a) the gateway command and (b) the stub
// spawned directly. Overhead = gateway percentile minus direct percentile. No k6 cell applies to a
//
//   node rtt.mjs --gw "<gateway cmd>" --direct "node mcp-stub/stdio-server.mjs" --tool <gateway tool name>
//                --direct-tool <stub tool name> --args '<json>' [--n 200] [--warm 20] [--label x]
// Prints one JSON line: {label, n, direct:{p50,p95,p99,mean}, gateway:{...}, overhead:{p50,p95,p99}, errors}.

import { spawn } from "node:child_process";
import readline from "node:readline";

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const N = Number(opt("--n", 200)), WARM = Number(opt("--warm", 20));
const args = JSON.parse(opt("--args", "{}"));

function session(cmd, env) {
  const child = spawn("sh", ["-c", cmd], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...env } });
  child.stderr.on("data", () => {});
  const pending = new Map(); let id = 1;
  readline.createInterface({ input: child.stdout }).on("line", (l) => {
    let m; try { m = JSON.parse(l); } catch { return; }
    if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params) => new Promise((res, rej) => {
    const i = id++; pending.set(i, res);
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n");
    setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error("timeout " + method)); } }, 60000);
  });
  const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params: {} }) + "\n");
  return { child, send, notify };
}

async function measure(cmd, tool, env) {
  const s = session(cmd, env);
  await s.send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "rtt", version: "0" } });
  s.notify("notifications/initialized");
  await s.send("tools/list", {});
  const times = []; let errors = 0;
  for (let i = 0; i < WARM + N; i++) {
    const t0 = process.hrtime.bigint();
    const r = await s.send("tools/call", { name: tool, arguments: args });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (r.error || r.result?.isError) errors++;
    if (i >= WARM) times.push(ms);
  }
  s.child.stdin.end(); setTimeout(() => s.child.kill("SIGTERM"), 300);
  times.sort((a, b) => a - b);
  const p = (q) => times[Math.min(times.length - 1, Math.floor(q * times.length))];
  const r2 = (x) => Math.round(x * 100) / 100;
  return { p50: r2(p(0.5)), p95: r2(p(0.95)), p99: r2(p(0.99)), mean: r2(times.reduce((a, b) => a + b, 0) / times.length), errors };
}

const direct = await measure(opt("--direct"), opt("--direct-tool"), {});
const gateway = await measure(opt("--gw"), opt("--tool"), {});
const r2 = (x) => Math.round(x * 100) / 100;
console.log(JSON.stringify({
  label: opt("--label", ""), n: N, warm: WARM, direct, gateway,
  overhead_ms: { p50: r2(gateway.p50 - direct.p50), p95: r2(gateway.p95 - direct.p95), p99: r2(gateway.p99 - direct.p99) },
}));
process.exit(0);
