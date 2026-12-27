// A stand-in for an AI model provider, for load tests and for repeating the checks.
//
// It answers in the shapes of the OpenAI (/v1/chat/completions) and Anthropic (/v1/messages) APIs,
// streaming included. Every answer takes a fixed time, so any extra delay comes from the gateway.
//
// No dependencies; Node 24 or later. Run: node server.mjs
//
// Settings (environment variable, query parameter, or x-stub-* header; the request wins):
//   PORT               port to listen on              (default 8080)
//   DELAY_MS           time to answer                 (default 200)
//   COMPLETION_TOKENS  length of the answer           (default 64)
//   STREAM_CHUNKS      pieces in a streamed answer    (default 16)
//   STUB_TOKEN         if set, requests must carry x-stub-token: <value>
//
// To make it answer with a text of your own, for example a patient record for the OUT checks, send
// one of these. The first one found wins:
//   header x-stub-completion-b64: <base64 of the text>
//   header x-stub-completion: <text>                     (one line only)
//   query  ?completion_b64=<base64>  or  ?completion=<text>
//   [[stub-completion-b64:<base64>]] anywhere in a message. Use this when the gateway does not pass
//   client headers on.

import http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const PORT = Number(process.env.PORT ?? 8080);
const DEFAULTS = {
  delay_ms: Number(process.env.DELAY_MS ?? 200),
  completion_tokens: Number(process.env.COMPLETION_TOKENS ?? 64),
  stream_chunks: Number(process.env.STREAM_CHUNKS ?? 16),
};
const STUB_TOKEN = process.env.STUB_TOKEN ?? "";

const WORD = "lorem ";
const MAX_COMPLETION_TOKENS = 32_768;
function completionText(tokens) {
  const n = Math.max(1, tokens);
  if (!(n <= MAX_COMPLETION_TOKENS)) throw new RangeError("completion_tokens out of range");
  return WORD.repeat(n).trim();
}

// Per-request values are caller-controlled, so bound them: an unbounded
// completion_tokens drives WORD.repeat() (memory), stream_chunks drives the SSE
// write loop, and delay_ms holds the socket open. The caps sit well above any
// rate the load test uses.
const LIMITS = {
  delay_ms: { min: 0, max: 60_000 },
  completion_tokens: { min: 1, max: MAX_COMPLETION_TOKENS },
  stream_chunks: { min: 1, max: 4_096 },
};

function cfg(url, headers, body) {
  const q = url.searchParams;
  const pick = (name) => {
    const raw = Number(q.get(name) ?? headers[`x-stub-${name.replace("_", "-")}`] ?? DEFAULTS[name]);
    const v = Number.isFinite(raw) ? Math.trunc(raw) : DEFAULTS[name];
    return Math.min(LIMITS[name].max, Math.max(LIMITS[name].min, v));
  };
  return {
    delay_ms: pick("delay_ms"),
    completion_tokens: pick("completion_tokens"),
    stream_chunks: pick("stream_chunks"),
    completion: completionOverride(url, headers, body),
  };
}

// Bounded so a caller cannot make the stub allocate arbitrarily: the largest
// override we accept is 64 KiB of text.
const MAX_COMPLETION_OVERRIDE_BYTES = 64 * 1024;
const BODY_MARKER = /\[\[stub-completion-b64:([A-Za-z0-9+/=]+)\]\]/;
function decodeB64(v) {
  try {
    const t = Buffer.from(v, "base64").toString("utf8");
    return t.length ? t : undefined;
  } catch {
    return undefined;
  }
}
function completionOverride(url, headers, body) {
  const q = url.searchParams;
  let text;
  if (headers["x-stub-completion-b64"]) text = decodeB64(headers["x-stub-completion-b64"]);
  else if (headers["x-stub-completion"]) text = String(headers["x-stub-completion"]);
  else if (q.get("completion_b64")) text = decodeB64(q.get("completion_b64"));
  else if (q.get("completion")) text = q.get("completion");
  else if (body) {
    const m = JSON.stringify(body.messages ?? body).match(BODY_MARKER);
    if (m) text = decodeB64(m[1]);
  }
  if (text === undefined) return undefined;
  return Buffer.byteLength(text) <= MAX_COMPLETION_OVERRIDE_BYTES ? text : text.slice(0, MAX_COMPLETION_OVERRIDE_BYTES);
}
// The completion the stub returns for this request: the override when one was
// given, else `completion_tokens` words of filler.
function completionFor(c) {
  return c.completion !== undefined ? c.completion : completionText(c.completion_tokens);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(data || "{}"));
      } catch {
        resolve({});
      }
    });
  });
}

const promptTokens = (body) =>
  Math.max(1, Math.round(JSON.stringify(body.messages ?? "").length / 4));

function openaiResponse(body, c) {
  const pt = promptTokens(body);
  return {
    id: `chatcmpl-stub-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: body.model ?? "gpt-4o-mini",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: completionFor(c) },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: pt,
      completion_tokens: c.completion_tokens,
      total_tokens: pt + c.completion_tokens,
    },
  };
}

function anthropicResponse(body, c) {
  const pt = promptTokens(body);
  return {
    id: `msg_stub_${Date.now()}`,
    type: "message",
    role: "assistant",
    model: body.model ?? "claude-sonnet-5",
    content: [{ type: "text", text: completionFor(c) }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: pt, output_tokens: c.completion_tokens },
  };
}

function sseHead(res) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
}

async function streamOpenai(res, body, c) {
  sseHead(res);
  const text = completionFor(c);
  const per = Math.ceil(text.length / c.stream_chunks);
  const base = { id: `chatcmpl-stub-${Date.now()}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: body.model ?? "gpt-4o-mini" };
  for (let i = 0; i < c.stream_chunks; i++) {
    const delta = i === 0 ? { role: "assistant", content: text.slice(0, per) } : { content: text.slice(i * per, (i + 1) * per) };
    res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
    await sleep(c.delay_ms / c.stream_chunks);
  }
  const pt = promptTokens(body);
  res.write(
    `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: pt, completion_tokens: c.completion_tokens, total_tokens: pt + c.completion_tokens } })}\n\n`
  );
  res.write("data: [DONE]\n\n");
  res.end();
}

async function streamAnthropic(res, body, c) {
  sseHead(res);
  const pt = promptTokens(body);
  const text = completionFor(c);
  const per = Math.ceil(text.length / c.stream_chunks);
  const ev = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  ev("message_start", {
    type: "message_start",
    message: { id: `msg_stub_${Date.now()}`, type: "message", role: "assistant", model: body.model ?? "claude-sonnet-5", content: [], stop_reason: null, usage: { input_tokens: pt, output_tokens: 0 } },
  });
  ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  for (let i = 0; i < c.stream_chunks; i++) {
    ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: text.slice(i * per, (i + 1) * per) } });
    await sleep(c.delay_ms / c.stream_chunks);
  }
  ev("content_block_stop", { type: "content_block_stop", index: 0 });
  ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: c.completion_tokens } });
  ev("message_stop", { type: "message_stop" });
  res.end();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/healthz") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end('{"status":"ok","service":"upstream-stub"}');
  }
  if (STUB_TOKEN && req.headers["x-stub-token"] !== STUB_TOKEN) {
    res.writeHead(401);
    return res.end();
  }
  // Tolerant path match: providers may configure base_url with or without /v1.
  const isOpenai = url.pathname.endsWith("/chat/completions");
  const isAnthropic = url.pathname.endsWith("/messages");
  if (req.method !== "POST" || (!isOpenai && !isAnthropic)) {
    res.writeHead(404, { "content-type": "application/json" });
    return res.end('{"error":"unknown route"}');
  }
  const body = await readBody(req);
  const c = cfg(url, req.headers, body);
  if (body.stream === true) {
    // Streaming: first byte after a fraction of the delay, rest spread across chunks.
    await sleep(c.delay_ms / c.stream_chunks);
    return isOpenai ? streamOpenai(res, body, c) : streamAnthropic(res, body, c);
  }
  await sleep(c.delay_ms);
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(isOpenai ? openaiResponse(body, c) : anthropicResponse(body, c)));
});

// Keep idle upstream connections open well past client pool idle times (fasthttp, aiohttp
// default 15 s): with Node's default 5 s the gateway reuses a socket the stub just closed.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;
server.listen(PORT, () => {
  console.log(`upstream-stub listening on :${PORT} (delay=${DEFAULTS.delay_ms}ms, tokens=${DEFAULTS.completion_tokens})`);
});
