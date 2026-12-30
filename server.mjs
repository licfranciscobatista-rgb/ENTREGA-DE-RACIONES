import http from "node:http";
import { readFileSync } from "node:fs";
import { createHmac, timingSafeEqual } from "node:crypto";
import { gzipSync } from "node:zlib";
import pg from "pg";

const { DATABASE_URL, CLAVE_ACCESO = "", PORT = 3000 } = process.env;
if (!DATABASE_URL) throw new Error("Falta DATABASE_URL");
// Se guardan nombres y teléfonos: sin clave puesta, la app no entrega ningún dato.
const claveLista = CLAVE_ACCESO.length >= 6;
const PRODUCTOS = ["sacos", "fundas", "bonos"];
const COLUMNAS = PRODUCTOS.join(", ");
const TOPE_PERSONAS = 10000;

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 15_000 });
// Neon cierra conexiones inactivas; sin esto el proceso se caería.
pool.on("error", error => console.error("Conexión perdida:", error.message));

const cantidadesSql = PRODUCTOS.map(p => `${p} integer NOT NULL DEFAULT 0 CHECK (${p} BETWEEN 0 AND 10000)`).join(", ");
// personas: la lista con lo que le toca a cada una. entregas: lo que de verdad se dio.
// inventario: lo que entra; al contar de nuevo, la diferencia. Lo que queda es la suma menos lo entregado.
await pool.query(`
  SELECT pg_advisory_xact_lock(7301); -- si arrancan dos servidores a la vez, crean las tablas por turno
  CREATE SEQUENCE IF NOT EXISTS cambios;
  CREATE TABLE IF NOT EXISTS personas (
    id uuid PRIMARY KEY,
    nombre text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 120),
    nota text NOT NULL DEFAULT '' CHECK (char_length(nota) <= 160),
    telefono text NOT NULL DEFAULT '' CHECK (char_length(telefono) <= 60),
    zona text NOT NULL CHECK (char_length(zona) BETWEEN 1 AND 80),
    ${cantidadesSql},
    orden integer NOT NULL DEFAULT 0,
    quitada timestamptz,
    cambio bigint NOT NULL
  );
  CREATE TABLE IF NOT EXISTS entregas (
    id uuid PRIMARY KEY,
    persona_id uuid,
    nombre text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 120),
    zona text NOT NULL CHECK (char_length(zona) BETWEEN 1 AND 80),
    ${cantidadesSql},
    creado timestamptz NOT NULL DEFAULT now(),
    quitada timestamptz,
    cambio bigint NOT NULL,
    CHECK (${PRODUCTOS.join(" + ")} > 0)
  );
  CREATE TABLE IF NOT EXISTS inventario (
    id uuid PRIMARY KEY,
    ${PRODUCTOS.map(p => `${p} integer NOT NULL DEFAULT 0 CHECK (${p} BETWEEN -100000 AND 100000)`).join(", ")},
    creado timestamptz NOT NULL DEFAULT now(),
    cambio bigint NOT NULL
  );
  CREATE INDEX IF NOT EXISTS personas_cambio ON personas (cambio);
  CREATE INDEX IF NOT EXISTS entregas_cambio ON entregas (cambio);
`);

// Cada teléfono pide solo lo que cambió después del último número que vio.
const SQL_ESTADO = `SELECT
  greatest((SELECT coalesce(max(cambio), 0) FROM personas), (SELECT coalesce(max(cambio), 0) FROM entregas), (SELECT coalesce(max(cambio), 0) FROM inventario))::int AS hasta,
  (SELECT coalesce(json_agg(x), '[]') FROM (
    SELECT id, nombre, nota, telefono, zona, ${COLUMNAS}, orden, quitada IS NOT NULL AS quitada
    FROM personas WHERE cambio > $1::bigint AND ($1::bigint > 0 OR quitada IS NULL)) x) AS personas,
  (SELECT coalesce(json_agg(x), '[]') FROM (
    SELECT id, persona_id, nombre, zona, ${COLUMNAS}, to_char(creado AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS creado, quitada IS NOT NULL AS quitada
    FROM entregas WHERE cambio > $1::bigint AND ($1::bigint > 0 OR quitada IS NULL)) x) AS entregas,
  (SELECT coalesce(json_agg(x), '[]') FROM (SELECT id, ${COLUMNAS} FROM inventario WHERE cambio > $1::bigint) x) AS inventario`;
const estado = async desde => (await pool.query(SQL_ESTADO, [desde])).rows[0];

// Los cambios se guardan de uno en uno: así su número sigue el orden real y ningún teléfono se salta uno.
async function guardar(accion, datos) {
  const c = await pool.connect();
  let rota = false;
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(7301)");
    await accion(c, datos);
    await c.query("COMMIT");
  } catch (error) {
    await c.query("ROLLBACK").catch(() => { rota = true; });
    throw error;
  } finally { c.release(rota); }
}

class Invalido extends Error {}
const exigir = (ok, texto) => { if (!ok) throw new Invalido(texto); };
const esUuid = id => typeof id === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const limpiar = t => typeof t === "string" ? t.normalize("NFC").replace(/[\s\p{Cc}]+/gu, " ").trim() : "";
function comunes(d) {
  const nombre = limpiar(d?.nombre), zona = limpiar(d?.zona), cantidades = PRODUCTOS.map(p => d?.[p] ?? 0);
  exigir(esUuid(d?.id), "Registro no válido");
  exigir(nombre && nombre.length <= 120, "Escribe el nombre");
  exigir(zona && zona.length <= 80, "Elige la zona");
  exigir(cantidades.every(n => Number.isInteger(n) && n >= 0 && n <= 10000), "Hay una cantidad no válida");
  return { nombre, zona, cantidades };
}
function valoresEntrega(d) {
  const { nombre, zona, cantidades } = comunes(d);
  exigir(cantidades.some(n => n > 0), "Pon al menos una cantidad");
  return [d.id, nombre, zona, ...cantidades];
}
function valoresPersona(d) {
  const { nombre, zona, cantidades } = comunes(d), nota = limpiar(d.nota), telefono = limpiar(d.telefono), orden = d.orden ?? 0;
  exigir(nota.length <= 160 && telefono.length <= 60, `La nota o el teléfono de ${nombre} es demasiado largo`);
  exigir(Number.isInteger(orden) && orden >= 0 && orden <= 1e9, "Orden no válido");
  return { id: d.id.toLowerCase(), nombre, nota, telefono, zona, ...Object.fromEntries(PRODUCTOS.map((p, i) => [p, cantidades[i]])), orden };
}

const CAMPOS = ["nombre", "nota", "telefono", "zona", ...PRODUCTOS, "orden"];
const quitar = tabla => (c, d) => {
  exigir(esUuid(d.id), "Registro no válido");
  return c.query(`UPDATE ${tabla} SET quitada=now(), cambio=nextval('cambios') WHERE id=$1 AND quitada IS NULL`, [d.id]);
};
const acciones = {
  // El id lo pone el teléfono: si reintenta por mala señal, la entrega no se duplica.
  "/api/entrega": (c, d) => {
    exigir(d.persona_id == null || esUuid(d.persona_id), "Persona no válida");
    // Segundos que esperó señal en el teléfono, para guardar la hora real de la entrega.
    const hace = Number.isFinite(d.hace) ? Math.min(Math.max(d.hace, 0), 7 * 86400) : 0;
    return c.query(`INSERT INTO entregas (id, nombre, zona, ${COLUMNAS}, persona_id, creado, cambio)
      VALUES ($1,$2,$3,$4,$5,$6,$7, now() - make_interval(secs => $8), nextval('cambios')) ON CONFLICT (id) DO NOTHING`, [...valoresEntrega(d), d.persona_id ?? null, hace]);
  },
  "/api/corregir": (c, d) => c.query("UPDATE entregas SET nombre=$2, zona=$3, sacos=$4, fundas=$5, bonos=$6, cambio=nextval('cambios') WHERE id=$1 AND quitada IS NULL", valoresEntrega(d)),
  "/api/quitar": quitar("entregas"),
  // Agrega o actualiza personas; nunca borra a las que no vengan en el envío.
  "/api/personas": (c, d) => {
    exigir(Array.isArray(d.personas) && d.personas.length > 0, "La lista está vacía");
    exigir(d.personas.length <= TOPE_PERSONAS, `La lista pasa de ${TOPE_PERSONAS} personas`);
    const filas = d.personas.map(valoresPersona);
    exigir(new Set(filas.map(p => p.id)).size === filas.length, "Hay personas repetidas en el envío");
    return c.query(`INSERT INTO personas (id, ${CAMPOS.join(", ")}, cambio)
      SELECT id, ${CAMPOS.join(", ")}, nextval('cambios') FROM json_to_recordset($1::json)
        AS x(id uuid, nombre text, nota text, telefono text, zona text, ${PRODUCTOS.map(p => p + " int").join(", ")}, orden int)
      ON CONFLICT (id) DO UPDATE SET ${CAMPOS.map(k => `${k}=excluded.${k}`).join(", ")}, cambio=excluded.cambio
      WHERE personas.quitada IS NULL AND (${CAMPOS.map(k => "personas." + k).join(", ")}) IS DISTINCT FROM (${CAMPOS.map(k => "excluded." + k).join(", ")})`, [JSON.stringify(filas)]);
  },
  "/api/quitar-persona": quitar("personas"),
  "/api/inventario": (c, d) => {
    const cantidades = PRODUCTOS.map(p => d[p] ?? 0);
    exigir(esUuid(d.id), "Registro no válido");
    exigir(cantidades.every(n => Number.isInteger(n) && Math.abs(n) <= 100000) && cantidades.some(n => n !== 0), "Hay una cantidad no válida");
    return c.query(`INSERT INTO inventario (id, ${COLUMNAS}, cambio) VALUES ($1,$2,$3,$4,nextval('cambios')) ON CONFLICT (id) DO NOTHING`, [d.id, ...cantidades]);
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

async function leer(req, tope = 4000) {
  req.setEncoding("utf8"); // sin esto, una letra con tilde partida entre dos trozos se dañaría
  let texto = "", datos;
  for await (const parte of req) { texto += parte; exigir(texto.length <= tope, "Demasiados datos"); }
  try { datos = JSON.parse(texto); } catch { /* se rechaza abajo */ }
  exigir(datos && typeof datos === "object", "Datos no válidos");
  return datos;
}

const archivo = (nombre, tipo, cache = "no-cache") => ({ cuerpo: readFileSync(new URL(`./publico/${nombre}`, import.meta.url)), tipo, cache });
const archivos = {
  "/": archivo("index.html", "text/html; charset=utf-8"),
  "/estilo.css": archivo("estilo.css", "text/css; charset=utf-8"),
  "/app.js": archivo("app.js", "text/javascript; charset=utf-8"),
  "/lista.js": archivo("lista.js", "text/javascript; charset=utf-8"),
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
    const pedido = Number(new URLSearchParams(consulta).get("desde")), desde = Number.isSafeInteger(pedido) && pedido > 0 ? pedido : 0;
    if (req.method === "GET" && ruta === "/api/estado") return json(200, await estado(desde));
    if (req.method === "POST" && Object.hasOwn(acciones, ruta)) {
      await guardar(acciones[ruta], await leer(req, ruta === "/api/personas" ? 4_000_000 : undefined));
      return json(200, await estado(desde));
    }
    json(404, { error: "No existe" });
  } catch (error) {
    if (error instanceof Invalido) return json(400, { error: error.message });
    console.error(error);
    // 22 y 23 son datos que la base rechaza siempre: reintentar no sirve.
    if (/^2[23]/.test(error.code)) return json(400, { error: "La base de datos no aceptó esos datos" });
    json(500, { error: "No se pudo guardar" });
  }
});
servidor.listen(PORT, () => console.log("Listo en el puerto", servidor.address().port));
