// Stand-in for the Helicone control plane (api.helicone.ai), for the `regulated` profile.
//
// The self-hosted gateway cannot authenticate callers or log requests without a control plane:
//   - auth: it opens a websocket to {helicone.websocket-url} with `Authorization: Bearer
//     <HELICONE_CONTROL_PLANE_API_KEY>` and waits for an `Update::Config` message carrying the
//     org/user ids and the SHA-256 hashes of the caller API keys it should accept
//     (ai-gateway/src/control_plane/{websocket,types}.rs at 9649b27b);
//   - observability: per request it POSTs {base-url}/v1/router/control-plane/sign-s3-url,
//     PUTs {request, response} bodies to the URL it gets back, then POSTs the metadata to
//     {base-url}/v1/log/request (src/logger/service.rs, src/store/minio.rs).
// This file implements exactly those four endpoints and writes what it receives to LOG_DIR so
// the teardown can show what leaves the gateway. Zero dependencies; Node 20+.
//
// It is harness scaffolding, like the upstream stub. It is NOT a reimplementation of Helicone.

import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT ?? 8585);
const CP_API_KEY = process.env.CP_API_KEY ?? "sk-helicone-cp-bench-not-a-secret";
const BENCH_API_KEY = process.env.BENCH_API_KEY ?? "sk-helicone-bench-key-not-a-secret";
const LOG_DIR = process.env.LOG_DIR ?? "./cp-logs";
const ORG_ID = "0b3e5f1a-7c2d-4e8f-9a1b-2c3d4e5f6a7b";
const USER_ID = "9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a";

fs.mkdirSync(path.join(LOG_DIR, "bodies"), { recursive: true });
const requestsLog = path.join(LOG_DIR, "requests.jsonl");
const wsLog = path.join(LOG_DIR, "websocket.jsonl");
const log = (line) => console.log(`${new Date().toISOString()} ${line}`);

// control_plane::types::hash_key: sha256 over the literal string "Bearer <key>", hex.
const hashKey = (key) => crypto.createHash("sha256").update(`Bearer ${key}`).digest("hex");

// MessageTypeRX::Update(Update::Config { data: ControlPlaneState }) as serde emits it:
// internally tagged on `_type`, inner enum externally tagged, fields camelCase.
const configUpdate = {
  _type: "Update",
  Config: {
    data: {
      auth: { userId: USER_ID, organizationId: ORG_ID },
      keys: [{ keyHash: hashKey(BENCH_API_KEY), ownerId: USER_ID, organizationId: ORG_ID }],
    },
  },
};

// ---- minimal RFC 6455 server side -------------------------------------------------------
function wsFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) header = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

// Parse as many complete client frames as `buf` holds; returns [frames, rest].
function parseFrames(buf) {
  const frames = [];
  let off = 0;
  while (buf.length - off >= 2) {
    const b0 = buf[off], b1 = buf[off + 1];
    const opcode = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f, hdr = 2;
    if (len === 126) { if (buf.length - off < 4) break; len = buf.readUInt16BE(off + 2); hdr = 4; }
    else if (len === 127) { if (buf.length - off < 10) break; len = Number(buf.readBigUInt64BE(off + 2)); hdr = 10; }
    const total = hdr + (masked ? 4 : 0) + len;
    if (buf.length - off < total) break;
    let payload = buf.subarray(off + hdr + (masked ? 4 : 0), off + total);
    if (masked) {
      const mask = buf.subarray(off + hdr, off + hdr + 4);
      payload = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
    }
    frames.push({ opcode, payload });
    off += total;
  }
  return [frames, buf.subarray(off)];
}

const server = http.createServer();

server.on("upgrade", (req, socket) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const auth = req.headers["authorization"] ?? "";
  const line = { t: new Date().toISOString(), event: "upgrade", path: url.pathname, authorization: auth };
  fs.appendFileSync(wsLog, JSON.stringify(line) + "\n");
  if (url.pathname !== "/ws/v1/router/control-plane") {
    socket.end("HTTP/1.1 404 Not Found\r\n\r\n"); return;
  }
  if (auth !== `Bearer ${CP_API_KEY}`) {
    log(`ws: rejected control-plane key (${auth.slice(0, 16)}...)`);
    socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n"); return;
  }
  const accept = crypto.createHash("sha1")
    .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  // frame immediately after the handshake. Same here.
  socket.write(wsFrame(0x2, Buffer.from(JSON.stringify(configUpdate))));
  log(`ws: gateway connected; pushed Config update with ${configUpdate.Config.data.keys.length} key hash(es)`);
  fs.appendFileSync(wsLog, JSON.stringify({ t: new Date().toISOString(), event: "sent", message: configUpdate }) + "\n");
  let buf = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const [frames, rest] = parseFrames(buf);
    buf = rest;
    for (const f of frames) {
      if (f.opcode === 0x9) socket.write(wsFrame(0xa, f.payload)); // ping -> pong
      else if (f.opcode === 0x8) { socket.write(wsFrame(0x8, f.payload)); socket.end(); }
      const text = f.opcode === 0x1 || f.opcode === 0x2 ? f.payload.toString("utf8") : undefined;
      fs.appendFileSync(wsLog, JSON.stringify({ t: new Date().toISOString(), event: "recv", opcode: f.opcode, text }) + "\n");
    }
  });
  socket.on("error", (e) => log(`ws: socket error ${e.message}`));
  socket.on("close", () => log("ws: gateway disconnected"));
});

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}
const json = (res, status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };

server.on("request", async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (req.method === "GET" && url.pathname === "/healthz") return json(res, 200, { status: "ok", service: "mock-control-plane" });

  const body = await readBody(req);
  const auth = req.headers["authorization"] ?? "";

  // Gateway asks for a presigned PUT URL for this request's bodies (store/minio.rs sidecar path).
  if (req.method === "POST" && url.pathname === "/v1/router/control-plane/sign-s3-url") {
    let id = "unknown";
    try { id = JSON.parse(body.toString() || "{}").requestId ?? id; } catch {}
    log(`sign-s3-url requestId=${id} authorization=${auth.slice(0, 20)}...`);
    return json(res, 200, { data: { url: `http://${req.headers.host}/s3/organizations/${ORG_ID}/requests/${id}/raw_request_response_body` } });
  }
  // Body upload: {"request": "<raw request body>", "response": "<raw response body>"}.
  if (req.method === "PUT" && url.pathname.startsWith("/s3/")) {
    const id = url.pathname.split("/requests/")[1]?.split("/")[0] ?? crypto.randomUUID();
    fs.writeFileSync(path.join(LOG_DIR, "bodies", `${id}.json`), body);
    log(`s3 PUT ${body.length} bytes -> bodies/${id}.json`);
    res.writeHead(200); return res.end();
  }
  // Request metadata (types/logger.rs LogMessage).
  // Written to requests.jsonl as received.
  if (req.method === "POST" && url.pathname === "/v1/log/request") {
    let parsed; try { parsed = JSON.parse(body.toString()); } catch { parsed = { raw: body.toString() }; }
    fs.appendFileSync(requestsLog, JSON.stringify({ t: new Date().toISOString(), authorizationHeader: auth, message: parsed }) + "\n");
    log(`log/request id=${parsed?.log?.request?.id ?? "?"} status=${parsed?.log?.response?.status ?? "?"}`);
    return json(res, 200, { data: null });
  }
  log(`unhandled ${req.method} ${url.pathname}`);
  json(res, 404, { error: "unknown route" });
});

server.listen(PORT, () => log(`mock-control-plane listening on :${PORT}; logs under ${LOG_DIR}`));
