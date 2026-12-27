// k6 load test for prompts and answers. The address, sign-in style and extra headers come from
// gateways/<name>/bench.env; scripts/bench.sh runs it for you.
//
// Requests arrive at a fixed rate whether or not earlier ones have finished, so a slow gateway cannot
// hide its delays by slowing the test down.
//
// To run it by hand:
//   k6 run -e TARGET_URL=http://localhost:8787 -e API_KEY=... -e SCENARIO=steady -e RATE=20 \
//     -e DURATION=2m -e PAYLOAD_KB=12 -e ROUTE=openai -e STREAM=false --summary-export out.json k6/scenario.js
//
// SCENARIO:
//   steady  a constant RATE for DURATION
//   ramp    from 1 request per second to MAX_RATE over DURATION
//   burst   straight to BURST_RATE, hold, drop to idle, repeat
//
// Other settings: ROUTE=openai|anthropic, STREAM=true|false, PAYLOAD_KB, MAX_RATE, BURST_RATE, PRE_VUS.
// PROBE=true also checks the gateway's health page every 15 seconds.

import http from "k6/http";
import { check } from "k6";
import { Trend, Counter } from "k6/metrics";

const TARGET = __ENV.TARGET_URL;
const API_KEY = __ENV.API_KEY || "";
const SCENARIO = __ENV.SCENARIO || "steady";
const ROUTE = __ENV.ROUTE || "anthropic";
const STREAM = (__ENV.STREAM || "false") === "true";
const PAYLOAD_KB = Number(__ENV.PAYLOAD_KB || 1);
const RATE = Number(__ENV.RATE || 10);
const MAX_RATE = Number(__ENV.MAX_RATE || 100);
const BURST_RATE = Number(__ENV.BURST_RATE || 40);
const DURATION = __ENV.DURATION || "5m";
const PRE_VUS = Number(__ENV.PRE_VUS || 200);

const ttfb = new Trend("proxy_ttfb_ms", true); // http_req_waiting = time to first byte
const e2e = new Trend("proxy_e2e_ms", true);
const outcomes = new Counter("outcomes");

const scenarios = {};
if (SCENARIO === "ramp") {
  scenarios.load = {
    executor: "ramping-arrival-rate",
    startRate: 1,
    timeUnit: "1s",
    preAllocatedVUs: PRE_VUS,
    stages: [{ target: MAX_RATE, duration: DURATION }],
    exec: "proxied",
  };
} else if (SCENARIO === "burst") {
  scenarios.load = {
    executor: "ramping-arrival-rate",
    startRate: 0,
    timeUnit: "1s",
    preAllocatedVUs: PRE_VUS,
    stages: [
      { target: BURST_RATE, duration: "0s" },
      { target: BURST_RATE, duration: "2m" },
      { target: 0, duration: "0s" },
      { target: 0, duration: "1m" },
      { target: BURST_RATE, duration: "0s" },
      { target: BURST_RATE, duration: "2m" },
      { target: 0, duration: "0s" },
      { target: 0, duration: "1m" },
    ],
    exec: "proxied",
  };
} else {
  scenarios.load = {
    executor: "constant-arrival-rate",
    rate: RATE,
    timeUnit: "1s",
    duration: DURATION,
    preAllocatedVUs: PRE_VUS,
    exec: "proxied",
  };
}
if ((__ENV.PROBE || "false") === "true") {
  scenarios.probe = {
    executor: "constant-arrival-rate",
    rate: 4,
    timeUnit: "1m",
    duration: DURATION,
    preAllocatedVUs: 2,
    exec: "probe",
  };
}

export const options = {
  scenarios,
  summaryTrendStats: ["min", "med", "avg", "p(90)", "p(95)", "p(99)", "p(99.9)", "max"],
  discardResponseBodies: false,
};

// Deterministic filler so payload size is exact and compresses realistically.
const filler = "The quick brown fox jumps over the lazy governance proxy. ".repeat(
  Math.ceil((PAYLOAD_KB * 1024) / 58)
).slice(0, PAYLOAD_KB * 1024);

function body() {
  if (ROUTE === "openai") {
    return JSON.stringify({
      model: __ENV.MODEL || "gpt-4o-mini",
      stream: STREAM,
      messages: [
        { role: "system", content: "You are a load-test target." },
        { role: "user", content: filler },
      ],
    });
  }
  return JSON.stringify({
    model: __ENV.MODEL || "claude-sonnet-5",
    max_tokens: 128,
    stream: STREAM,
    messages: [{ role: "user", content: filler }],
  });
}

const path =
  ROUTE === "openai"
    ? __ENV.OPENAI_PATH || "/v1/chat/completions"
    : __ENV.ANTHROPIC_PATH || "/v1/messages";
const AUTH_STYLE = __ENV.AUTH_STYLE || "both"; // bearer | x-api-key | both | none | header:<Name>
const OK_STATUSES = (__ENV.OK_STATUSES || "200,201,403")
  .split(",")
  .map((x) => Number(x.trim()));
const headers = { "content-type": "application/json", "anthropic-version": "2023-06-01" };
if (AUTH_STYLE === "bearer" || AUTH_STYLE === "both") headers.authorization = `Bearer ${API_KEY}`;
if (AUTH_STYLE === "x-api-key" || AUTH_STYLE === "both") headers["x-api-key"] = API_KEY;
if (AUTH_STYLE.startsWith("header:")) headers[AUTH_STYLE.slice(7)] = API_KEY;
if (__ENV.EXTRA_HEADERS) Object.assign(headers, JSON.parse(__ENV.EXTRA_HEADERS));
const HEALTH_PATH = __ENV.HEALTH_PATH || "/health";
const STUB_DELAY_MS = Number(__ENV.STUB_DELAY_MS || 200);
const overhead = new Trend("gateway_overhead_ms", true);

export function proxied() {
  const res = http.post(`${TARGET}${path}`, body(), { headers, timeout: "120s" });
  ttfb.add(res.timings.waiting);
  e2e.add(res.timings.duration);
  // Client-side estimate of added latency: E2E minus the stub's configured delay.
  // Cross-check against the gateway's own metrics where it exposes them.
  overhead.add(Math.max(0, res.timings.duration - STUB_DELAY_MS));
  outcomes.add(1, { status: String(res.status) });
  check(res, { "ok status": (r) => OK_STATUSES.includes(r.status) });
}

export function probe() {
  const res = http.get(`${TARGET}${HEALTH_PATH}`, { timeout: "15s" });
  check(res, { "probe 200": (r) => r.status === 200 });
  outcomes.add(1, { status: `probe_${res.status}` });
}
