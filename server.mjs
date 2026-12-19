// capivara.gg — intermediário da FACEIT Data API.
// Por quê: a FACEIT bloqueia (erro 1015) chamadas vindas dos endereços compartilhados da Cloudflare,
// onde roda o site. Este servidor tem endereço próprio e repassa só GETs de leitura.
// Variáveis de ambiente (no Render): FACEIT_API_KEY, PROXY_TOKEN. Sem dependências.
import http from "node:http";

const KEY = process.env.FACEIT_API_KEY || "";
const TOKEN = process.env.PROXY_TOKEN || "";
const PORT = Number(process.env.PORT || 10000);
const ALLOWED = /^\/(players|matches|games)(\/|\?|$)/;
const cache = new Map(); // respostas por 8 s: vários pedidos iguais viram 1 chamada à FACEIT

function same(a, b) {
  if (!a || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

http.createServer(async (req, res) => {
  const send = (code, body, type = "application/json") => {
    res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(body);
  };
  if (req.url === "/health") return send(200, '{"ok":true}');
  if (req.method !== "GET" || !req.url.startsWith("/faceit/")) return send(404, '{"error":"not found"}');
  if (!TOKEN || !same(req.headers["x-proxy-token"], TOKEN)) return send(401, '{"error":"unauthorized"}');
  const path = req.url.slice("/faceit".length);
  if (!ALLOWED.test(path)) return send(403, '{"error":"path not allowed"}');

  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < 8000) return send(hit.status, hit.body);
  try {
    const r = await fetch(`https://open.faceit.com/data/v4${path}`, { headers: { Authorization: `Bearer ${KEY}`, Accept: "application/json" } });
    const body = await r.text();
    if (r.status === 429) res.setHeader("Retry-After", r.headers.get("retry-after") || "60");
    if (r.ok) cache.set(path, { status: r.status, body, at: Date.now() });
    if (cache.size > 2000) cache.clear();
    send(r.status, body, r.headers.get("content-type") || "application/json");
  } catch (e) {
    send(502, JSON.stringify({ error: "faceit unreachable" }));
  }
}).listen(PORT, () => console.log(`proxy on ${PORT}`));
