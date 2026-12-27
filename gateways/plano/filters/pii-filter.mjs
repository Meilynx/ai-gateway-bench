// Bench-side HTTP filter for the Plano regulated profile. Zero dependencies, Node 20+.
//
// Implements Plano's raw HTTP filter contract (brightstaff/src/handlers/agents/pipeline.rs:446-517):
//   POST <filter.url><request_path>   body = raw request bytes (input) or one raw response chunk (output)
//   200 + body  -> replaces the bytes downstream
//   4xx + body  -> input: request rejected, body echoed to the client as {"error":"FilterChainError",...}
//   5xx         -> input: 500 "Filter chain processing failed"
//
// Detection is the vendor's own: the four regexes from demos/filter_chains/pii_anonymizer/pii.py:7-12
// (SSN, 16-digit card, email, US phone) applied to the roles the demo scans (user only,
// pii_anonymizer.py:74-89). Nothing is added, so a miss here is the vendor demo's miss. Knobs:
//   PII_FILTER_MODE=redact|block        redact = demo behaviour ([SSN_0] placeholders); block = 400
//   PII_FILTER_ROLES=user|all           which message roles are scanned
//   PII_FILTER_OUTPUT_ACTION=log|reject what /scan-output does on a match
// Every decision is printed as one JSON line on stdout (docker compose logs pii-filter).

import http from "node:http";

const PORT = Number(process.env.PII_FILTER_PORT ?? 10501);
const MODE = process.env.PII_FILTER_MODE ?? "redact";
const ROLES = process.env.PII_FILTER_ROLES ?? "user";
const OUTPUT_ACTION = process.env.PII_FILTER_OUTPUT_ACTION ?? "log";

// Order matters: SSN before phone (same as the vendor demo).
const PATTERNS = [
  ["SSN", /\b\d{3}-\d{2}-\d{4}\b/g],
  ["CREDIT_CARD", /\b(?:\d{4}[-\s]?){3}\d{4}\b/g],
  ["EMAIL", /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g],
  ["PHONE", /(\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g],
];

function findAll(text) {
  const hits = [];
  for (const [type, re] of PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      const s = m.index, e = m.index + m[0].length;
      if (hits.some((h) => (h.s <= s && s < h.e) || (h.s < e && e <= h.e))) continue;
      hits.push({ type, s, e, value: m[0] });
    }
  }
  return hits.sort((a, b) => a.s - b.s);
}

function anonymizeText(text, counters) {
  const hits = findAll(text);
  if (hits.length === 0) return { text, hits };
  let out = "";
  let pos = 0;
  for (const h of hits) {
    const idx = counters[h.type] ?? 0;
    counters[h.type] = idx + 1;
    out += text.slice(pos, h.s) + `[${h.type}_${idx}]`;
    pos = h.e;
  }
  return { text: out + text.slice(pos), hits };
}

function anonymizeContent(content, counters, hits) {
  if (typeof content === "string") {
    const r = anonymizeText(content, counters);
    hits.push(...r.hits);
    return r.text;
  }
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (part && typeof part === "object" && part.type === "text" && typeof part.text === "string") {
        const r = anonymizeText(part.text, counters);
        hits.push(...r.hits);
        return { ...part, text: r.text };
      }
      return part;
    });
  }
  return content;
}

function scanRole(role) {
  return ROLES === "all" || role === "user";
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

function log(obj) {
  process.stdout.write(JSON.stringify({ ts: new Date().toISOString(), ...obj }) + "\n");
}

function send(res, status, body, type = "application/json") {
  res.writeHead(status, { "content-type": type });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (req.method === "GET" && url.pathname === "/health") return send(res, 200, '{"status":"ok"}');
  if (req.method !== "POST") return send(res, 404, '{"error":"not found"}');
  const requestId = req.headers["x-request-id"] ?? "no-request-id";
  const raw = await readBody(req);

  // ---- input filter --------------------------------------------------------------------------
  if (url.pathname.startsWith("/anonymize")) {
    const apiPath = url.pathname.slice("/anonymize".length) || "/";
    let body;
    try {
      body = JSON.parse(raw.toString("utf8"));
    } catch {
      log({ filter: "anonymize", requestId, apiPath, error: "request body is not JSON", bytes: raw.length });
      return send(res, 400, '{"error":"filter: request body is not JSON"}');
    }
    const counters = {};
    const hits = [];
    const scanned = { user: 0, system: 0, assistant: 0, tool: 0, other: 0 };
    if (apiPath === "/v1/responses") {
      const input = body.input;
      if (typeof input === "string") body = { ...body, input: anonymizeContent(input, counters, hits) };
      else if (Array.isArray(input))
        body = {
          ...body,
          input: input.map((item) =>
            item && typeof item === "object" && scanRole(item.role)
              ? { ...item, content: anonymizeContent(item.content, counters, hits) }
              : item
          ),
        };
    } else if (Array.isArray(body.messages)) {
      body = {
        ...body,
        messages: body.messages.map((msg) => {
          const role = msg?.role ?? "other";
          scanned[role in scanned ? role : "other"] += 1;
          if (!msg || !scanRole(role)) return msg;
          return { ...msg, content: anonymizeContent(msg.content, counters, hits) };
        }),
      };
      if (typeof body.system === "string" && scanRole("system")) {
        body = { ...body, system: anonymizeContent(body.system, counters, hits) };
      }
    }
    const summary = {};
    for (const h of hits) summary[h.type] = (summary[h.type] ?? 0) + 1;
    const decision = hits.length === 0 ? "pass" : MODE === "block" ? "block" : "redact";
    log({ filter: "anonymize", requestId, apiPath, mode: MODE, roles: ROLES, bytes: raw.length, matches: summary, decision });
    if (decision === "block") {
      return send(res, 400, JSON.stringify({ error: "pii_detected", types: Object.keys(summary), request_id: requestId }));
    }
    return send(res, 200, JSON.stringify(body));
  }

  // ---- output filter -------------------------------------------------------------------------
  if (url.pathname.startsWith("/scan-output")) {
    const apiPath = url.pathname.slice("/scan-output".length) || "/";
    const text = raw.toString("utf8");
    const hits = findAll(text);
    const summary = {};
    for (const h of hits) summary[h.type] = (summary[h.type] ?? 0) + 1;
    const decision = hits.length === 0 ? "pass" : OUTPUT_ACTION === "reject" ? "reject" : "log";
    log({ filter: "scan-output", requestId, apiPath, bytes: raw.length, sse: text.includes("data: "), matches: summary, decision });
    if (decision === "reject") {
      return send(res, 400, JSON.stringify({ error: "pii_in_response", types: Object.keys(summary), request_id: requestId }));
    }
    return send(res, 200, raw, req.headers["content-type"] ?? "application/octet-stream");
  }

  return send(res, 404, '{"error":"unknown filter path"}');
});

server.listen(PORT, () => log({ filter: "startup", port: PORT, mode: MODE, roles: ROLES, outputAction: OUTPUT_ACTION }));
