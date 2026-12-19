// capivara.gg — intermediário (FACEIT Data API + Gamers Club).
// FACEIT: a FACEIT bloqueia (erro 1015) os endereços compartilhados da Cloudflare, onde roda o site.
// GC: o perfil e as estatísticas da GC exigem uma sessão logada (conta do sistema, cookie gclubsess).
// Variáveis de ambiente (no Render): FACEIT_API_KEY, PROXY_TOKEN, GC_SESSION. Sem dependências.
import http from "node:http";

const KEY = process.env.FACEIT_API_KEY || "";
const TOKEN = process.env.PROXY_TOKEN || "";
const PORT = Number(process.env.PORT || 10000);
const ALLOWED = /^\/(players|matches|games)(\/|\?|$)/;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const cache = new Map(); // respostas recentes: vários pedidos iguais viram 1 chamada
let gcSession = process.env.GC_SESSION || "";
let gcState = { ok: null, checked_at: 0, renewed_at: 0, expires: null };

function same(a, b) {
  if (!a || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

function cached(key, ms) {
  const hit = cache.get(key);
  return hit && Date.now() - hit.at < ms ? hit : null;
}
function remember(key, status, body) {
  cache.set(key, { status, body, at: Date.now() });
  if (cache.size > 5000) cache.clear();
}

// ---------- Gamers Club ----------
async function gcFetch(path) {
  const r = await fetch(`https://gamersclub.com.br${path}`, {
    redirect: "manual",
    headers: { "User-Agent": UA, Accept: "text/html,application/json", "Accept-Language": "pt-BR", Cookie: `gclubsess=${gcSession}` }
  });
  // a GC pode mandar um cookie novo (sessão renovada): guardamos
  for (const c of r.headers.getSetCookie?.() || []) {
    const m = c.match(/^gclubsess=([^;]+)/);
    if (m && m[1] && m[1] !== "deleted") {
      if (m[1] !== gcSession) gcSession = m[1];
      gcState.renewed_at = Date.now();
      const exp = c.match(/expires=([^;]+)/i);
      if (exp) gcState.expires = new Date(exp[1]).toISOString();
    }
  }
  return r;
}

async function gcLookup(steamid) {
  // a busca da própria GC por SteamID redireciona para /player/<id da GC>
  const r = await gcFetch(`/buscar?busca=${steamid}`);
  if (r.status === 403 || (r.headers.get("location") || "").includes("/auth")) { gcState.ok = false; return { status: 401, body: { error: "gc_session", upstream: r.status, server: r.headers.get("server"), loc: (r.headers.get("location") || "").slice(0, 60) } }; }
  const loc = r.headers.get("location") || "";
  const m = loc.match(/\/player\/(\d+)/);
  return { status: 200, body: { steamid, gc_id: m ? m[1] : null } };
}

async function gcBox(gcId) {
  const r = await gcFetch(`/api/box/init/${gcId}`);
  if (r.status === 401 || r.status === 403) { gcState.ok = false; return { status: 401, body: { error: "gc_session", upstream: r.status, server: r.headers.get("server"), loc: (r.headers.get("location") || "").slice(0, 60) } }; }
  if (!r.ok) return { status: r.status, body: { error: "gc" } };
  const d = await r.json();
  gcState.ok = !!d.loggedUser;
  if (!d.loggedUser) return { status: 401, body: { error: "gc_session" } };
  const p = d.playerInfo || {};
  const stats = Object.fromEntries((d.stats || []).map((s) => [s.stat, s.value]));
  const num = (v) => { const n = parseFloat(String(v ?? "").replace("%", "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
  return {
    status: 200,
    body: {
      gc_id: String(gcId), nick: p.nick || null, level: p.level || null, rating: p.rating || null,
      subscriber: !!p.isSubscriber, kdr: num(stats.KDR), adr: num(stats.ADR), hs: num(stats["HS%"]),
      kast: num(stats["KAST%"]), matches: (d.lastMatches || []).length
    }
  };
}

http.createServer(async (req, res) => {
  const send = (code, body, type = "application/json") => {
    res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  if (req.url === "/health") return send(200, '{"ok":true}');
  if (!TOKEN || !same(req.headers["x-proxy-token"], TOKEN)) return send(401, '{"error":"unauthorized"}');

  try {
    // ---- GC ----
    if (req.method === "GET" && req.url.startsWith("/gc/")) {
      if (!gcSession) return send(503, { error: "gc_session_missing" });
      const u = new URL(req.url, "http://x");
      if (u.pathname === "/gc/status") return send(200, { ...gcState, has_session: !!gcSession });
      if (u.pathname === "/gc/lookup") {
        const sid = u.searchParams.get("steamid") || "";
        if (!/^7656119\d{10}$/.test(sid)) return send(400, { error: "steamid" });
        const k = `lk:${sid}`, hit = cached(k, 12 * 3600e3);
        if (hit) return send(hit.status, hit.body);
        const r = await gcLookup(sid);
        if (r.status === 200) remember(k, r.status, r.body);
        return send(r.status, r.body);
      }
      const bm = u.pathname.match(/^\/gc\/player\/(\d{1,10})$/);
      if (bm) {
        const k = `bx:${bm[1]}`, hit = cached(k, 3 * 3600e3);
        if (hit) return send(hit.status, hit.body);
        const r = await gcBox(bm[1]);
        if (r.status === 200) remember(k, r.status, r.body);
        return send(r.status, r.body);
      }
      if (req.method === "GET" && u.pathname === "/gc/keepalive") {
        const r = await gcBox("251523");
        return send(200, { ok: r.status === 200, ...gcState });
      }
      return send(404, { error: "not found" });
    }
    // troca da sessão da GC pelo painel (sem precisar reiniciar)
    if (req.method === "POST" && req.url === "/gc/session") {
      let raw = "";
      for await (const c of req) raw += c;
      const v = String(JSON.parse(raw || "{}").session || "").trim();
      if (!/^[A-Za-z0-9]{16,128}$/.test(v)) return send(400, { error: "session" });
      gcSession = v; gcState = { ok: null, checked_at: 0, renewed_at: Date.now(), expires: null };
      return send(200, { ok: true });
    }

    // ---- FACEIT ----
    if (req.method !== "GET" || !req.url.startsWith("/faceit/")) return send(404, '{"error":"not found"}');
    const path = req.url.slice("/faceit".length);
    if (!ALLOWED.test(path)) return send(403, '{"error":"path not allowed"}');
    const hit = cached(`f:${path}`, 8000);
    if (hit) return send(hit.status, hit.body);
    const r = await fetch(`https://open.faceit.com/data/v4${path}`, { headers: { Authorization: `Bearer ${KEY}`, Accept: "application/json" } });
    const body = await r.text();
    if (r.status === 429) res.setHeader("Retry-After", r.headers.get("retry-after") || "60");
    if (r.ok) remember(`f:${path}`, r.status, body);
    send(r.status, body, r.headers.get("content-type") || "application/json");
  } catch (e) {
    send(502, { error: "upstream unreachable" });
  }
}).listen(PORT, () => console.log(`proxy on ${PORT}`));
