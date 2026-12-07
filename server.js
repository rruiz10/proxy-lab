import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createHmac, timingSafeEqual } from "node:crypto";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import { server as wisp, logging } from "@mercuryworkshop/wisp-js/server";
import { scramjetPath } from "@mercuryworkshop/scramjet/path";
import { controllerPath } from "@mercuryworkshop/scramjet-controller/path";

const root = fileURLToPath(new URL(".", import.meta.url));
const epoxyPath = join(root, "node_modules/@mercuryworkshop/epoxy-transport/dist");
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || "0.0.0.0";

// Optional password. When ACCESS_PASSWORD is set, every page, file and relay connection
// needs a login cookie. Leave it unset for local use.
const PASSWORD = process.env.ACCESS_PASSWORD || "";
const COOKIE = "proxylab_auth";
const token = PASSWORD && createHmac("sha256", PASSWORD).update("proxy-lab-session").digest("hex");

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

function isAuthed(req) {
  if (!PASSWORD) return true;
  const cookies = Object.fromEntries(
    (req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).filter((c) => c[0])
  );
  return safeEqual(cookies[COOKIE] || "", token);
}

const loginPage = (error) => `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Proxy Lab · Sign in</title>
<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#0f1115;color:#e6e8ee;
font-family:system-ui,sans-serif}form{display:flex;flex-direction:column;gap:12px;width:min(320px,90vw)}
h1{margin:0 0 8px;font-size:32px;text-align:center}h1 span{color:#7c9cff}input,button{font:inherit;
padding:12px 16px;border-radius:10px;border:1px solid #2c313c;background:#171a21;color:inherit}
button{background:#7c9cff;color:#0f1115;border:0;font-weight:600;cursor:pointer}p{color:#f87171;margin:0;
font-size:14px;text-align:center}</style></head><body><form method="post" action="/login">
<h1>Proxy<span>Lab</span></h1><input type="password" name="password" placeholder="Password" autofocus required>
<button>Sign in</button>${error ? "<p>Wrong password</p>" : ""}</form></body></html>`;

// Wisp relay: tunnels TCP from the browser to the open internet.
// Private/loopback addresses stay blocked so the relay can't reach your own network.
logging.set_level(logging.WARN);
Object.assign(wisp.options, {
  allow_private_ips: false,
  allow_loopback_ips: false,
  allow_udp_streams: false,
  stream_limit_per_host: 64,
  stream_limit_total: 512,
});

const app = Fastify({
  serverFactory: (handler) =>
    createServer(handler).on("upgrade", (req, socket, head) => {
      if (req.url.startsWith("/wisp/") && isAuthed(req)) wisp.routeRequest(req, socket, head);
      else socket.destroy();
    }),
});

app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 4096 },
  (req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body))));

app.get("/login", (req, reply) => reply.type("text/html").send(loginPage(false)));
app.post("/login", (req, reply) => {
  if (!PASSWORD) return reply.redirect("/");
  if (!safeEqual(req.body?.password || "", PASSWORD)) {
    return reply.code(401).type("text/html").send(loginPage(true));
  }
  const secure = req.headers["x-forwarded-proto"] === "https" || req.protocol === "https";
  reply.header("Set-Cookie",
    `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 30}${secure ? "; Secure" : ""}`);
  return reply.redirect("/");
});
app.addHook("onRequest", (req, reply, done) => {
  if (req.url.startsWith("/login") || isAuthed(req)) return done();
  if (req.method === "GET" && (req.url === "/" || req.url.startsWith("/?"))) return reply.redirect("/login");
  reply.code(401).send("Sign in first");
});

app.register(fastifyStatic, { root: join(root, "public") });
app.register(fastifyStatic, { root: scramjetPath, prefix: "/scramjet/", decorateReply: false });
app.register(fastifyStatic, { root: controllerPath, prefix: "/controller/", decorateReply: false });
app.register(fastifyStatic, { root: epoxyPath, prefix: "/epoxy/", decorateReply: false });

app.listen({ port: PORT, host: HOST }).then(() => {
  console.log(`Proxy Lab running on http://localhost:${PORT}`);
  console.log(PASSWORD ? "Password protection is ON" : "Password protection is off (set ACCESS_PASSWORD to turn it on)");
});
