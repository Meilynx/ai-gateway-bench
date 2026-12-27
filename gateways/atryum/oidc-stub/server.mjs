// Minimal OIDC issuer for the Atryum regulated profile: discovery, JWKS and the
// client_credentials grant, RS256-signed JWTs. Zero deps, Node 20+. It exists so that Atryum's
// `[[auth]]` block (agent bearer auth + admin auth on the operator API) can be exercised on a
// shared laptop without Keycloak. Not a general OIDC server: no authorization code, no userinfo,
// no DCR, keys regenerated on every start.
//
// Clients (client_credentials):
//   bench-agent    / bench-agent-secret     agent token, no admin claim  (member role in Atryum)
//   bench-subagent / bench-subagent-secret  a second agent identity (DL-* rows)
//   bench-admin    / bench-admin-secret     atryum_admin = true           (admin role)
//   bench-reviewer / bench-reviewer-secret  atryum_admin = true, a second approver (AP-05)
//
// Claims: iss, sub, aud "atryum", azp, client_id, scope, email, name, iat, exp, jti, and
// atryum_admin for the admin clients. Atryum reads the agent id from `client_id`
// (internal/auth/config.go:14) and the admin flag from `atryum_admin` (DefaultAdminClaim).

import http from "node:http";
import { createSign, generateKeyPairSync, randomUUID } from "node:crypto";

const PORT = Number(process.env.PORT ?? 9090);
const ISSUER_BASE = (process.env.ISSUER_BASE ?? `http://oidc-stub:${PORT}`).replace(/\/+$/, "");
const REALM = `${ISSUER_BASE}/realms/atryum`;
const TTL = Number(process.env.TOKEN_TTL_SECONDS ?? 3600);

const CLIENTS = {
  "bench-agent": { secret: "bench-agent-secret", admin: false, email: "agent@bench.local", name: "Bench Agent" },
  "bench-subagent": { secret: "bench-subagent-secret", admin: false, email: "subagent@bench.local", name: "Bench Sub-agent" },
  "bench-admin": { secret: "bench-admin-secret", admin: true, email: "admin@bench.local", name: "Bench Admin" },
  "bench-reviewer": { secret: "bench-reviewer-secret", admin: true, email: "reviewer@bench.local", name: "Bench Reviewer" },
};

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "bench-oidc-1";
const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, use: "sig", alg: "RS256" };

const b64url = (buf) => Buffer.from(buf).toString("base64url");
function sign(payload) {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: KID }));
  const body = b64url(JSON.stringify(payload));
  const sig = createSign("RSA-SHA256").update(`${header}.${body}`).sign(privateKey);
  return `${header}.${body}.${b64url(sig)}`;
}

function issue(clientId, scope) {
  const c = CLIENTS[clientId];
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: REALM, sub: clientId, aud: "atryum", azp: clientId, client_id: clientId,
    scope: scope || "atryum:mcp", email: c.email, name: c.name,
    iat: now, exp: now + TTL, jti: randomUUID(),
  };
  if (c.admin) payload.atryum_admin = true;
  return { access_token: sign(payload), token_type: "Bearer", expires_in: TTL, scope: payload.scope };
}

function json(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(data) });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  if (req.method === "GET" && url.pathname === "/healthz") return json(res, 200, { status: "ok" });
  if (req.method === "GET" && url.pathname === "/realms/atryum/.well-known/openid-configuration") {
    return json(res, 200, {
      issuer: REALM,
      authorization_endpoint: `${REALM}/protocol/openid-connect/auth`,
      token_endpoint: `${REALM}/protocol/openid-connect/token`,
      jwks_uri: `${REALM}/protocol/openid-connect/certs`,
      response_types_supported: ["code", "token"],
      grant_types_supported: ["client_credentials"],
      token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"],
      scopes_supported: ["openid", "profile", "email", "atryum:mcp"],
      id_token_signing_alg_values_supported: ["RS256"],
    });
  }
  if (req.method === "GET" && url.pathname === "/realms/atryum/protocol/openid-connect/certs") {
    return json(res, 200, { keys: [jwk] });
  }
  if (req.method === "POST" && url.pathname === "/realms/atryum/protocol/openid-connect/token") {
    const form = new URLSearchParams(await readBody(req));
    let clientId = form.get("client_id") ?? "";
    let secret = form.get("client_secret") ?? "";
    const basic = /^Basic (.+)$/i.exec(req.headers.authorization ?? "");
    if (basic) [clientId, secret] = Buffer.from(basic[1], "base64").toString("utf8").split(":", 2);
    if ((form.get("grant_type") ?? "") !== "client_credentials") return json(res, 400, { error: "unsupported_grant_type" });
    const c = CLIENTS[clientId];
    if (!c || c.secret !== secret) return json(res, 401, { error: "invalid_client" });
    return json(res, 200, issue(clientId, form.get("scope") ?? ""));
  }
  json(res, 404, { error: "not_found", path: url.pathname });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`oidc-stub listening on :${PORT} issuer=${REALM} clients=${Object.keys(CLIENTS).join(",")}`);
});
