import http from "node:http";
import { readFileSync } from "node:fs";
import { createHmac, timingSafeEqual } from "node:crypto";
import { gzipSync } from "node:zlib";
import pg from "pg";

const { DATABASE_URL, CLAVE_ACCESO = "", PORT = 3000 } = process.env;
if (!DATABASE_URL) throw new Error("Falta DATABASE_URL");
// Se guardan nombres de personas: sin clave puesta, la app no entrega ningún dato.
const claveLista = CLAVE_ACCESO.length >= 6;
const PRODUCTOS = ["bolsas", "sacos", "fundas", "bonos"];

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 15_000 });
// Neon cierra conexiones inactivas; sin esto el proceso se caería.
pool.on("error", error => console.error("Conexión perdida:", error.message));

await pool.query(`
  CREATE TABLE IF NOT EXISTS entregas (
    id uuid PRIMARY KEY,
    nombre text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 120),
    zona text NOT NULL CHECK (char_length(zona) BETWEEN 1 AND 80),
    bolsas integer NOT NULL CHECK (bolsas BETWEEN 0 AND 10000),
    sacos integer NOT NULL CHECK (sacos BETWEEN 0 AND 10000),
    fundas integer NOT NULL CHECK (fundas BETWEEN 0 AND 10000),
    bonos integer NOT NULL CHECK (bonos BETWEEN 0 AND 10000),
    creado timestamptz NOT NULL DEFAULT now(),
    anulado timestamptz,
    rev integer NOT NULL DEFAULT 1,
    CHECK (bolsas + sacos + fundas + bonos > 0)
  );
  CREATE TABLE IF NOT EXISTS inventario (
    producto text PRIMARY KEY CHECK (producto IN ('bolsas','sacos','fundas','bonos')),
    cantidad integer CHECK (cantidad BETWEEN 0 AND 1000000),
    rev integer NOT NULL DEFAULT 1
  );
`);

// Cada cambio suma 1 a rev, así que la suma dice si hay algo nuevo sin mandar toda la lista.
async function estado(conocida) {
  const { rows: [{ v }] } = await pool.query(`SELECT ((SELECT coalesce(sum(rev), 0) FROM entregas) + (SELECT coalesce(sum(rev), 0) FROM inventario))::int AS v`);
  if (String(v) === conocida) return { v };
  const [entregas, inventario] = await Promise.all([
    pool.query("SELECT id, nombre, zona, bolsas, sacos, fundas, bonos, creado FROM entregas WHERE anulado IS NULL ORDER BY creado DESC, id"),
    pool.query("SELECT producto, cantidad FROM inventario"),
  ]);
  return { v, entregas: entregas.rows, inventario: Object.fromEntries(inventario.rows.map(x => [x.producto, x.cantidad])) };
}

class Invalido extends Error {}
const exigir = (ok, texto) => { if (!ok) throw new Invalido(texto); };
const esUuid = id => typeof id === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const enRango = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const limpiar = t => typeof t === "string" ? t.normalize("NFC").replace(/[\s\p{Cc}]+/gu, " ").trim() : "";

function valores(d) {
  const nombre = limpiar(d.nombre), zona = limpiar(d.zona), cantidades = PRODUCTOS.map(p => d[p] ?? 0);
  exigir(esUuid(d.id), "Registro no válido");
  exigir(nombre && nombre.length <= 120, "Escribe el nombre");
  exigir(zona && zona.length <= 80, "Elige la zona");
  exigir(cantidades.every(n => enRango(n, 0, 10000)) && cantidades.some(n => n > 0), "Pon al menos una cantidad");
  return [d.id, nombre, zona, ...cantidades];
}

const acciones = {
  // El id lo pone el teléfono: si reintenta por mala señal, la entrega no se duplica.
  "/api/entrega": d => pool.query("INSERT INTO entregas (id, nombre, zona, bolsas, sacos, fundas, bonos) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (id) DO NOTHING", valores(d)),
  "/api/corregir": d => pool.query("UPDATE entregas SET nombre=$2, zona=$3, bolsas=$4, sacos=$5, fundas=$6, bonos=$7, rev=rev+1 WHERE id=$1 AND anulado IS NULL", valores(d)),
  "/api/quitar": d => {
    exigir(esUuid(d.id), "Registro no válido");
    return pool.query("UPDATE entregas SET anulado=now(), rev=rev+1 WHERE id=$1 AND anulado IS NULL", [d.id]);
  },
  "/api/inventario": d => {
    const cantidades = PRODUCTOS.map(p => d[p] ?? null);
    exigir(cantidades.every(n => n === null || enRango(n, 0, 1000000)), "Cantidad no válida");
    return pool.query("INSERT INTO inventario (producto, cantidad) SELECT * FROM unnest($1::text[], $2::int[]) ON CONFLICT (producto) DO UPDATE SET cantidad=excluded.cantidad, rev=inventario.rev+1", [PRODUCTOS, cantidades]);
  },
};

const firmar = texto => createHmac("sha256", CLAVE_ACCESO).update(texto).digest();
const sesion = firmar("sesion:control-entrega");
function conSesion(req) {
  const cookie = /(?:^|;\s*)sesion=([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || "")?.[1];
  return Boolean(cookie) && timingSafeEqual(Buffer.from(cookie, "hex"), sesion);
}
const fallos = new Map();
function entrar(req, clave) {
  const ip = req.headers["cf-connecting-ip"] || req.socket.remoteAddress, ahora = Date.now();
  for (const [k, f] of fallos) if (f.hasta <= ahora) fallos.delete(k);
  const f = fallos.get(ip) || { n: 0 };
  if (f.n >= 10) return 429;
  if (timingSafeEqual(firmar(String(clave)), firmar(CLAVE_ACCESO))) { fallos.delete(ip); return 200; }
  fallos.set(ip, { n: f.n + 1, hasta: ahora + 5 * 60_000 });
  return 401;
}

async function leer(req) {
  let texto = "";
  for await (const parte of req) { texto += parte; exigir(texto.length < 4000, "Demasiados datos"); }
  let datos;
  try { datos = JSON.parse(texto); } catch { /* se rechaza abajo */ }
  exigir(datos && typeof datos === "object", "Datos no válidos");
  return datos;
}

const archivo = (nombre, tipo, cache = "no-cache") => ({ cuerpo: readFileSync(new URL(`./publico/${nombre}`, import.meta.url)), tipo, cache });
const archivos = {
  "/": archivo("index.html", "text/html; charset=utf-8"),
  "/estilo.css": archivo("estilo.css", "text/css; charset=utf-8"),
  "/app.js": archivo("app.js", "text/javascript; charset=utf-8"),
  "/inter.woff2": archivo("inter.woff2", "font/woff2", "public, max-age=31536000, immutable"),
};

const servidor = http.createServer(async (req, res) => {
  const enviar = (codigo, cuerpo, tipo, extra) => {
    const cabeceras = { "content-type": tipo, "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin", "x-robots-tag": "noindex", vary: "accept-encoding", ...extra };
    if (tipo !== "font/woff2" && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) { cuerpo = gzipSync(cuerpo); cabeceras["content-encoding"] = "gzip"; }
    res.writeHead(codigo, cabeceras);
    res.end(cuerpo);
  };
  const json = (codigo, datos, extra) => enviar(codigo, JSON.stringify(datos), "application/json; charset=utf-8", { "cache-control": "no-store", ...extra });
  try {
    const [ruta, consulta = ""] = req.url.split("?");
    if (req.method === "GET" && Object.hasOwn(archivos, ruta)) { const a = archivos[ruta]; return enviar(200, a.cuerpo, a.tipo, { "cache-control": a.cache }); }
    if (ruta === "/api/health") return json(200, { ok: true });
    if (!claveLista) return json(503, { error: "Falta poner CLAVE_ACCESO en Render, de 6 caracteres o más." });
    if (req.method === "POST" && ruta === "/api/entrar") {
      const codigo = entrar(req, (await leer(req)).clave);
      if (codigo !== 200) return json(codigo, { error: codigo === 429 ? "Demasiados intentos. Espera 5 minutos." : "Esa clave no es correcta." });
      const seguro = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
      return json(200, { ok: true }, { "set-cookie": `sesion=${sesion.toString("hex")}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${seguro}` });
    }
    if (!conSesion(req)) return json(401, { error: "Escribe la clave de acceso." });
    if (req.method === "GET" && ruta === "/api/estado") return json(200, await estado(new URLSearchParams(consulta).get("v")));
    if (req.method === "POST" && Object.hasOwn(acciones, ruta)) { await acciones[ruta](await leer(req)); return json(200, await estado()); }
    json(404, { error: "No existe" });
  } catch (error) {
    if (error instanceof Invalido) return json(400, { error: error.message });
    console.error(error);
    json(500, { error: "No se pudo guardar" });
  }
});
servidor.listen(PORT, () => console.log("Listo en el puerto", servidor.address().port));
