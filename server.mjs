import http from "node:http";
import { readFileSync } from "node:fs";
import pg from "pg";

if (!process.env.DATABASE_URL) throw new Error("Falta DATABASE_URL");
const TIPOS = ["saquitos", "fundas", "bonos"];
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 15_000 });
// Neon cierra conexiones inactivas; sin esto el proceso se caería.
pool.on("error", error => console.error("Conexión perdida:", error.message));

await pool.query(`
  CREATE TABLE IF NOT EXISTS salidas (
    id uuid PRIMARY KEY,
    tipo text NOT NULL CHECK (tipo IN ('saquitos','fundas','bonos')),
    cantidad integer NOT NULL CHECK (cantidad BETWEEN 1 AND 100000),
    creado timestamptz NOT NULL DEFAULT now(),
    anulado timestamptz
  );
  CREATE TABLE IF NOT EXISTS iniciales (
    tipo text PRIMARY KEY CHECK (tipo IN ('saquitos','fundas','bonos')),
    cantidad integer NOT NULL CHECK (cantidad BETWEEN 0 AND 1000000)
  );
`);

const pagina = readFileSync(new URL("./index.html", import.meta.url));

async function estado() {
  const [totales, iniciales, registros] = await Promise.all([
    pool.query("SELECT tipo, sum(cantidad)::int AS n FROM salidas WHERE anulado IS NULL GROUP BY tipo"),
    pool.query("SELECT tipo, cantidad AS n FROM iniciales"),
    pool.query(`SELECT id, tipo, cantidad, creado FROM (
      SELECT *, row_number() OVER (PARTITION BY tipo ORDER BY creado DESC, id) AS fila FROM salidas WHERE anulado IS NULL
    ) s WHERE fila <= 50 ORDER BY creado DESC, id`),
  ]);
  const mapa = r => Object.fromEntries(r.rows.map(x => [x.tipo, x.n]));
  return { total: mapa(totales), inicial: mapa(iniciales), registros: registros.rows };
}

class Invalido extends Error {}
const exigir = (ok, texto) => { if (!ok) throw new Invalido(texto); };
const esUuid = id => typeof id === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const enRango = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;

const acciones = {
  async "/api/salida"({ id, tipo, cantidad }) {
    exigir(esUuid(id) && TIPOS.includes(tipo) && enRango(cantidad, 1, 100000), "Cantidad no válida");
    // El id viene del teléfono: si reintenta por mala señal, no se suma dos veces.
    await pool.query("INSERT INTO salidas (id, tipo, cantidad) VALUES ($1,$2,$3) ON CONFLICT (id) DO NOTHING", [id, tipo, cantidad]);
  },
  async "/api/anular"({ id }) {
    exigir(esUuid(id), "Registro no válido");
    await pool.query("UPDATE salidas SET anulado = now() WHERE id = $1 AND anulado IS NULL", [id]);
  },
  async "/api/inicial"({ tipo, cantidad }) {
    exigir(TIPOS.includes(tipo) && enRango(cantidad, 0, 1000000), "Cantidad no válida");
    await pool.query("INSERT INTO iniciales (tipo, cantidad) VALUES ($1,$2) ON CONFLICT (tipo) DO UPDATE SET cantidad = excluded.cantidad", [tipo, cantidad]);
  },
};

async function leer(req) {
  let texto = "";
  for await (const parte of req) { texto += parte; exigir(texto.length < 2000, "Demasiados datos"); }
  try { const d = JSON.parse(texto); exigir(d && typeof d === "object", "Datos no válidos"); return d; }
  catch { throw new Invalido("Datos no válidos"); }
}

const servidor = http.createServer(async (req, res) => {
  const json = (codigo, datos) => { res.writeHead(codigo, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(datos)); };
  try {
    const ruta = req.url.split("?")[0];
    if (req.method === "GET" && ruta === "/") { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" }); return res.end(pagina); }
    if (req.method === "GET" && ruta === "/api/health") return json(200, { ok: true });
    if (req.method === "GET" && ruta === "/api/estado") return json(200, await estado());
    if (req.method === "POST" && Object.hasOwn(acciones, ruta)) { await acciones[ruta](await leer(req)); return json(200, await estado()); }
    json(404, { error: "No existe" });
  } catch (error) {
    if (error instanceof Invalido) return json(400, { error: error.message });
    console.error(error);
    json(500, { error: "No se pudo guardar" });
  }
});
servidor.listen(process.env.PORT || 3000, () => console.log("Listo en el puerto", servidor.address().port));
