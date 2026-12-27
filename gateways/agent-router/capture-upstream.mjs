// Capturing pass-through in front of the bench stub (never used by the
// latency bench). Listens on CAPTURE_PORT (default 8099), appends one JSON line per request
// (method, path, headers, body) to CAPTURE_FILE, and forwards the request unchanged to the stub
// on STUB_URL (default http://127.0.0.1:8080). This is how the probes see exactly what the
// gateway sent upstream: the stub itself logs nothing per request.
//
// Test hooks (request headers; consumed here, still logged):
//   x-capture-fail: reset    destroy the socket without a response (upstream connection failure)
//   x-capture-status: <code> answer with that status and a provider-shaped error body
// Zero dependencies; Node 20+.
import http from "node:http";
import { appendFileSync } from "node:fs";

const PORT = Number(process.env.CAPTURE_PORT ?? 8099);
const FILE = process.env.CAPTURE_FILE ?? "results/local/agent-router/capture.jsonl";
const STUB = new URL(process.env.STUB_URL ?? "http://127.0.0.1:8080");

http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    appendFileSync(FILE, JSON.stringify({ ts: new Date().toISOString(), method: req.method, path: req.url,
      headers: req.headers, body: body.toString("utf8") }) + "\n");
    if (req.headers["x-capture-fail"] === "reset") { req.socket.destroy(); return; }
    const forced = Number(req.headers["x-capture-status"] ?? 0);
    if (forced) {
      res.writeHead(forced, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "capture-upstream forced error", type: "server_error", code: forced } }));
      return;
    }
    const up = http.request({ host: STUB.hostname, port: STUB.port, method: req.method, path: req.url,
      headers: { ...req.headers, host: `${STUB.hostname}:${STUB.port}` } }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    up.on("error", (e) => { res.writeHead(502); res.end(String(e)); });
    up.end(body);
  });
}).listen(PORT, () => console.log(`capture-upstream on :${PORT} -> ${STUB.href}, logging to ${FILE}`));
