// Turns one k6 --summary-export file into one CSV row for results/local/latency.csv.
import { readFileSync } from "node:fs";
const [target, profile, version, route, stream, kb, rate, dur, file] = process.argv.slice(2);
let j; try { j = JSON.parse(readFileSync(file, "utf8")); } catch { console.log([target,profile,version,route,stream,kb,rate,dur,"","","","","","","","","","","",file].join(",")); process.exit(0); }
const m = j.metrics || {};
const g = (name, k) => { const v = m[name]?.[k === "p(50)" ? "med" : k]; return v == null ? "" : Number(v).toFixed(2); };
const reqs = m.http_reqs?.count ?? "";
const ok = m.checks ? ((m.checks.passes / (m.checks.passes + m.checks.fails)) * 100).toFixed(2) : "";
console.log([target, profile, version, route, stream, kb, rate, dur, reqs, ok,
  g("proxy_ttfb_ms","p(50)"), g("proxy_ttfb_ms","p(95)"), g("proxy_ttfb_ms","p(99)"),
  g("proxy_e2e_ms","p(50)"), g("proxy_e2e_ms","p(95)"), g("proxy_e2e_ms","p(99)"),
  g("gateway_overhead_ms","p(50)"), g("gateway_overhead_ms","p(95)"), g("gateway_overhead_ms","p(99)"), file].join(","));
