import http from "node:http";
import { readFileSync } from "node:fs";
import { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import pg from "pg";

const { DATABASE_URL, PORT = 3000 } = process.env;
if (!DATABASE_URL) throw new Error("Falta DATABASE_URL");
const pulir = t => typeof t === "string" ? t.normalize("NFC").trim() : "";
const PERFILES = ["entrega", "encargado"]; // «entrega» solo registra; «encargado» es el administrador: ve y cambia todo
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
  CREATE TABLE IF NOT EXISTS usuarios (
    id uuid PRIMARY KEY,
    nombre text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 60),
    entrada text NOT NULL, -- el nombre sin tildes ni mayúsculas: con eso entra
    perfil text NOT NULL CHECK (perfil IN (${PERFILES.map(p => `'${p}'`).join(", ")})),
    sal text NOT NULL,
    clave text NOT NULL, -- cifrada: la que se escribió no se guarda
    version integer NOT NULL DEFAULT 1, -- sube al cambiar la clave, y así se cierran sus sesiones abiertas
    creado timestamptz NOT NULL DEFAULT now(),
    quitado timestamptz
  );
  -- Cada zona, con quien la lidera y lo que se le destinó. Sin cantidades, cuenta lo que pide su lista.
  CREATE TABLE IF NOT EXISTS zonas (
    id uuid PRIMARY KEY,
    nombre text NOT NULL CHECK (char_length(nombre) BETWEEN 1 AND 80),
    lider text NOT NULL DEFAULT '' CHECK (char_length(lider) <= 80),
    ${PRODUCTOS.map(p => `${p} integer NOT NULL DEFAULT 0 CHECK (${p} BETWEEN 0 AND 100000)`).join(", ")},
    quitada timestamptz,
    cambio bigint NOT NULL
  );
  ALTER TABLE zonas ADD COLUMN IF NOT EXISTS despachada timestamptz; -- vacía: todavía está planificada
  ALTER TABLE personas ADD COLUMN IF NOT EXISTS reparte text NOT NULL DEFAULT ''; -- a quién le toca llevarle lo suyo
  ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS aceptado boolean NOT NULL DEFAULT true; -- quien se registra espera a que un encargado lo acepte
  CREATE TABLE IF NOT EXISTS ajustes (nombre text PRIMARY KEY, valor text NOT NULL);
  INSERT INTO ajustes VALUES ('sello', '${randomBytes(32).toString("hex")}') ON CONFLICT DO NOTHING; -- con esto se firman las sesiones
  CREATE UNIQUE INDEX IF NOT EXISTS usuarios_entrada ON usuarios (entrada) WHERE quitado IS NULL;
  -- Quién hizo cada entrega. El nombre se copia para que siga ahí aunque después se quite al usuario.
  ALTER TABLE entregas ADD COLUMN IF NOT EXISTS usuario_id uuid;
  ALTER TABLE entregas ADD COLUMN IF NOT EXISTS usuario text NOT NULL DEFAULT '';
  CREATE INDEX IF NOT EXISTS personas_cambio ON personas (cambio);
  CREATE INDEX IF NOT EXISTS entregas_cambio ON entregas (cambio);
`);

const SELLO = (await pool.query("SELECT valor FROM ajustes WHERE nombre='sello'")).rows[0].valor;

// Cada teléfono pide solo lo que cambió después del último número que vio.
const SQL_ESTADO = `SELECT
  greatest((SELECT coalesce(max(cambio), 0) FROM personas), (SELECT coalesce(max(cambio), 0) FROM entregas), (SELECT coalesce(max(cambio), 0) FROM inventario), (SELECT coalesce(max(cambio), 0) FROM zonas))::int AS hasta,
  (SELECT coalesce(json_agg(x), '[]') FROM (
    SELECT id, nombre, nota, telefono, zona, reparte, ${COLUMNAS}, orden, false AS quitada FROM personas WHERE cambio > $1::bigint AND quitada IS NULL AND ($2::text[] IS NULL OR lower(reparte)=ANY($2))
    ) x) AS personas,
  -- quitadas o que pasaron a otro repartidor: solo se manda el id para que salgan del teléfono
  (SELECT coalesce(json_agg(json_build_object('id', id, 'quitada', true)), '[]') FROM personas WHERE $1::bigint > 0 AND cambio > $1::bigint AND NOT (quitada IS NULL AND ($2::text[] IS NULL OR lower(reparte)=ANY($2)))) AS fuera,
  (SELECT coalesce(json_agg(x), '[]') FROM (
    SELECT id, persona_id, nombre, zona, ${COLUMNAS}, to_char(creado AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS creado, usuario_id, usuario, quitada IS NOT NULL AS quitada
    FROM entregas WHERE cambio > $1::bigint AND ($1::bigint > 0 OR quitada IS NULL)) x) AS entregas,
  (SELECT coalesce(json_agg(x), '[]') FROM (SELECT id, ${COLUMNAS} FROM inventario WHERE cambio > $1::bigint) x) AS inventario,
  (SELECT coalesce(json_agg(x), '[]') FROM (SELECT id, nombre, lider, ${COLUMNAS}, to_char(despachada AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS despachada, NOT (quitada IS NULL AND ($2::text[] IS NULL OR lower(lider)=ANY($2))) AS quitada
    FROM zonas WHERE cambio > $1::bigint AND ($1::bigint > 0 OR (quitada IS NULL AND ($2::text[] IS NULL OR lower(lider)=ANY($2))))) x) AS zonas,
  (SELECT count(*) FROM usuarios WHERE quitado IS NULL AND NOT aceptado)::int AS esperan,
  (SELECT coalesce(json_agg(nombre ORDER BY nombre), '[]') FROM usuarios WHERE quitado IS NULL AND perfil='entrega' AND aceptado) AS repartidores`;
// Una zona puede tener varios líderes: «Ana y Luis». Cada repartidor ve la gente de las zonas donde está su nombre.
const juntar = partes => partes.length > 1 ? `${partes.slice(0, -1).join(", ")} y ${partes.at(-1)}` : partes[0] || "";
const partesDe = lider => lider.split(/\s*,\s*|\s+y\s+/i).filter(Boolean);
async function listasDe(yo) {
  const lideres = (await pool.query("SELECT lider FROM zonas WHERE quitada IS NULL UNION SELECT reparte FROM personas WHERE quitada IS NULL")).rows.map(x => x.lider);
  return lideres.filter(l => partesDe(l).some(p => comoEntra(p) === comoEntra(yo.nombre))).map(l => l.toLowerCase());
}
async function estado(desde, yo) {
  const { fuera, ...datos } = (await pool.query(SQL_ESTADO, [desde, yo.perfil === "encargado" ? null : await listasDe(yo)])).rows[0];
  datos.personas.push(...fuera);
  if (yo.perfil !== "encargado") { datos.inventario = []; datos.esperan = 0; datos.repartidores = []; }
  return { ...datos, yo };
}
const verUsuarios = async () => ({ usuarios: (await pool.query(`SELECT id, nombre, perfil, aceptado, clave<>'' AS con_clave, (SELECT count(*) FROM entregas WHERE usuario_id=u.id AND quitada IS NULL)::int AS entregas
  FROM usuarios u WHERE quitado IS NULL ORDER BY aceptado, nombre`)).rows });

// Los cambios se guardan de uno en uno: así su número sigue el orden real y ningún teléfono se salta uno.
async function guardar(accion, datos, yo) {
  const c = await pool.connect();
  let rota = false;
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(7301)");
    await accion(c, datos, yo);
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
  const { nombre, zona, cantidades } = comunes(d), nota = limpiar(d.nota), telefono = limpiar(d.telefono), reparte = limpiar(d.reparte), orden = d.orden ?? 0;
  exigir(reparte.length <= 80, "El nombre del repartidor es demasiado largo");
  exigir(nota.length <= 160 && telefono.length <= 60, `La nota o el teléfono de ${nombre} es demasiado largo`);
  exigir(Number.isInteger(orden) && orden >= 0 && orden <= 1e9, "Orden no válido");
  return { id: d.id.toLowerCase(), nombre, nota, telefono, zona, reparte, ...Object.fromEntries(PRODUCTOS.map((p, i) => [p, cantidades[i]])), orden };
}

const CAMPOS = ["nombre", "nota", "telefono", "zona", "reparte", ...PRODUCTOS, "orden"];
// Quien solo entrega puede corregir o quitar lo suyo, no lo de otros.
async function exigirSuya(c, d, yo) {
  if (yo.perfil === "encargado") return;
  const ajena = await c.query("SELECT 1 FROM entregas WHERE id=$1 AND usuario_id IS DISTINCT FROM $2", [d.id, yo.id]);
  exigir(!ajena.rowCount, "Ese despacho lo hizo otra persona. Pídele al administrador que lo corrija.");
}
const quitar = tabla => async (c, d, yo) => {
  exigir(esUuid(d.id), "Registro no válido");
  if (tabla === "entregas") await exigirSuya(c, d, yo);
  return c.query(`UPDATE ${tabla} SET quitada=now(), cambio=nextval('cambios') WHERE id=$1 AND quitada IS NULL`, [d.id]);
};
const acciones = {
  // El id lo pone el teléfono: si reintenta por mala señal, la entrega no se duplica.
  "/api/entrega": (c, d, yo) => {
    exigir(d.persona_id == null || esUuid(d.persona_id), "Persona no válida");
    // Segundos que esperó señal en el teléfono, para guardar la hora real de la entrega.
    const hace = Number.isFinite(d.hace) ? Math.min(Math.max(d.hace, 0), 7 * 86400) : 0;
    return c.query(`INSERT INTO entregas (id, nombre, zona, ${COLUMNAS}, persona_id, creado, usuario_id, usuario, cambio)
      VALUES ($1,$2,$3,$4,$5,$6,$7, now() - make_interval(secs => $8), $9, $10, nextval('cambios')) ON CONFLICT (id) DO NOTHING`, [...valoresEntrega(d), d.persona_id ?? null, hace, yo.id, yo.nombre]);
  },
  "/api/corregir": async (c, d, yo) => {
    const valores = valoresEntrega(d);
    await exigirSuya(c, d, yo);
    return c.query("UPDATE entregas SET nombre=$2, zona=$3, sacos=$4, fundas=$5, bonos=$6, cambio=nextval('cambios') WHERE id=$1 AND quitada IS NULL", valores);
  },
  "/api/quitar": quitar("entregas"),
  // Agrega o actualiza personas; nunca borra a las que no vengan en el envío.
  "/api/personas": async (c, d) => {
    exigir(Array.isArray(d.personas) && d.personas.length > 0, "La lista está vacía");
    exigir(d.personas.length <= TOPE_PERSONAS, `La lista pasa de ${TOPE_PERSONAS} personas`);
    const filas = d.personas.map(valoresPersona);
    // Quien está en una zona con líder le toca a ese líder.
    const lideres = new Map((await c.query("SELECT nombre, lider FROM zonas WHERE quitada IS NULL AND lider<>''")).rows.map(z => [comoEntra(z.nombre), z.lider]));
    for (const p of filas) p.reparte = lideres.get(comoEntra(p.zona)) || p.reparte;
    exigir(new Set(filas.map(p => p.id)).size === filas.length, "Hay personas repetidas en el envío");
    return c.query(`INSERT INTO personas (id, ${CAMPOS.join(", ")}, cambio)
      SELECT id, ${CAMPOS.join(", ")}, nextval('cambios') FROM json_to_recordset($1::json)
        AS x(id uuid, nombre text, nota text, telefono text, zona text, reparte text, ${PRODUCTOS.map(p => p + " int").join(", ")}, orden int)
      ON CONFLICT (id) DO UPDATE SET ${CAMPOS.map(k => `${k}=excluded.${k}`).join(", ")}, cambio=excluded.cambio
      WHERE personas.quitada IS NULL AND (${CAMPOS.map(k => "personas." + k).join(", ")}) IS DISTINCT FROM (${CAMPOS.map(k => "excluded." + k).join(", ")})`, [JSON.stringify(filas)]);
  },
  "/api/quitar-persona": quitar("personas"),
  "/api/quitar-zona": quitar("zonas"),
  // Crea o cambia una zona; su gente y sus entregas siguen el nombre nuevo, y su gente, al líder.
  "/api/zona": async (c, d) => {
    const nombre = limpiar(d.nombre), lider = limpiar(d.lider), cantidades = PRODUCTOS.map(p => d[p] ?? 0);
    exigir(esUuid(d.id), "Registro no válido");
    exigir(comoEntra(nombre) && nombre.length <= 80, "Escribe el nombre de la zona");
    exigir(lider.length <= 80, "El nombre del líder es demasiado largo");
    exigir(d.despachada === undefined || typeof d.despachada === "boolean", "Estado no válido");
    exigir(cantidades.every(n => Number.isInteger(n) && n >= 0 && n <= 100000), "Hay una cantidad no válida");
    const otras = (await c.query("SELECT id, nombre FROM zonas WHERE quitada IS NULL")).rows, antes = otras.find(z => z.id === d.id.toLowerCase());
    exigir(!otras.some(z => z !== antes && comoEntra(z.nombre) === comoEntra(nombre)), `Ya hay una zona llamada ${nombre}`);
    // Sin decir si está despachada, se queda como estaba; al despacharla se guarda la hora en que salió.
    await c.query(`INSERT INTO zonas (id, nombre, lider, ${COLUMNAS}, despachada, cambio) VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $7::boolean THEN now() END,nextval('cambios'))
      ON CONFLICT (id) DO UPDATE SET nombre=$2, lider=$3, sacos=$4, fundas=$5, bonos=$6, cambio=excluded.cambio,
        despachada=CASE WHEN $7::boolean IS NULL THEN zonas.despachada WHEN $7::boolean THEN coalesce(zonas.despachada, now()) END
      WHERE zonas.quitada IS NULL`, [d.id, nombre, lider, ...cantidades, d.despachada ?? null]);
    // «antes» es el nombre que tenía en la lista si la zona aún no se había guardado.
    const enLista = comoEntra(d.antes), libre = !otras.some(z => z !== antes && comoEntra(z.nombre) === enLista);
    const nombres = [comoEntra(nombre), comoEntra(antes?.nombre), libre && enLista].filter(Boolean), suyas = async tabla => (await c.query(`SELECT DISTINCT zona FROM ${tabla}`)).rows.map(x => x.zona).filter(z => nombres.includes(comoEntra(z)));
    await c.query("UPDATE personas SET zona=$1, reparte=CASE WHEN $2='' THEN reparte ELSE $2 END, cambio=nextval('cambios') WHERE zona = ANY($3) AND (zona<>$1 OR ($2<>'' AND reparte<>$2))", [nombre, lider, await suyas("personas")]);
    await c.query("UPDATE entregas SET zona=$1, cambio=nextval('cambios') WHERE zona = ANY($2) AND zona<>$1", [nombre, await suyas("entregas")]);
  },
  "/api/inventario": (c, d) => {
    const cantidades = PRODUCTOS.map(p => d[p] ?? 0);
    exigir(esUuid(d.id), "Registro no válido");
    exigir(cantidades.every(n => Number.isInteger(n) && Math.abs(n) <= 100000) && cantidades.some(n => n !== 0), "Hay una cantidad no válida");
    return c.query(`INSERT INTO inventario (id, ${COLUMNAS}, cambio) VALUES ($1,$2,$3,$4,nextval('cambios')) ON CONFLICT (id) DO NOTHING`, [d.id, ...cantidades]);
  },
  // Cada quien crea su usuario. El primero queda de encargado; los demás esperan a que los acepten.
  "/api/registrar": async (c, d) => {
    const { nombre, entrada, clave } = await datosUsuario(c, d);
    exigir(clave.length >= 6 && clave.length <= 100, "La clave debe tener 6 caracteres o más");
    const primero = !await hayEncargado(c);
    exigir(primero || (await c.query("SELECT 1 FROM usuarios WHERE quitado IS NULL AND NOT aceptado")).rowCount < 200, "Hay demasiadas personas esperando. Avísale al administrador.");
    const sal = randomBytes(16).toString("hex");
    return c.query("INSERT INTO usuarios (id, nombre, entrada, perfil, sal, clave, aceptado) VALUES ($1,$2,$3,$4,$5,$6,$7)", [d.id, nombre, entrada, primero ? "encargado" : "entrega", sal, await cifrar(clave, sal), primero]);
  },
  // El administrador pone a un repartidor por su nombre, sin esperar a que cree su usuario: así ya puede liderar una zona.
  "/api/repartidor": async (c, d) => {
    const nombre = limpiar(d.nombre);
    exigir(esUuid(d.id), "Registro no válido");
    exigir(comoEntra(nombre) && nombre.length <= 60, "Escribe el nombre");
    exigir(!(await c.query("SELECT nombre FROM usuarios WHERE quitado IS NULL AND id<>$1", [d.id])).rows.some(x => comoEntra(x.nombre) === comoEntra(nombre)), `Ya está ${nombre}`);
    return c.query("INSERT INTO usuarios (id, nombre, entrada, perfil, sal, clave) VALUES ($1,$2,$3,'entrega','','') ON CONFLICT (id) DO NOTHING", [d.id, nombre, "#" + d.id]);
  },
  // Al aceptar a quien se registró, el administrador dice cuál de los repartidores es («como»); si se llama igual, ya se sabe.
  "/api/aceptar-usuario": async (c, d) => {
    exigir(esUuid(d.id) && (d.como === undefined || esUuid(d.como)), "Registro no válido");
    const u = (await c.query("SELECT nombre FROM usuarios WHERE id=$1 AND clave<>'' AND quitado IS NULL", [d.id])).rows[0];
    if (!u) return;
    const sinClave = (await c.query("SELECT id, nombre FROM usuarios WHERE quitado IS NULL AND clave=''")).rows, suyo = sinClave.find(x => d.como ? x.id === d.como.toLowerCase() : comoEntra(x.nombre) === comoEntra(u.nombre));
    exigir(suyo || !d.como, "Ese repartidor ya tiene su usuario");
    if (suyo) await c.query("UPDATE usuarios SET quitado=now() WHERE id=$1", [suyo.id]);
    await c.query("UPDATE usuarios SET aceptado=true, nombre=$2 WHERE id=$1", [d.id, suyo?.nombre || u.nombre]);
  },
  // Cambia el nombre, el perfil o la clave; sin clave escrita, conserva la que tenía.
  "/api/usuario": async (c, d) => {
    const { nombre, entrada, clave } = await datosUsuario(c, d);
    exigir(PERFILES.includes(d.perfil), "Elige qué puede hacer");
    exigir(!clave || (clave.length >= 6 && clave.length <= 100), "La clave debe tener 6 caracteres o más");
    const sal = clave && randomBytes(16).toString("hex");
    // Si cambia de nombre, cambia también donde aparece como líder.
    const antes = (await c.query("SELECT nombre FROM usuarios WHERE id=$1 AND quitado IS NULL", [d.id])).rows[0]?.nombre;
    if (antes && antes !== nombre) for (const [tabla, campo] of [["zonas", "lider"], ["personas", "reparte"]]) {
      for (const { x } of (await c.query(`SELECT DISTINCT ${campo} AS x FROM ${tabla}`)).rows) if (partesDe(x).some(p => comoEntra(p) === comoEntra(antes)))
        await c.query(`UPDATE ${tabla} SET ${campo}=$2, cambio=nextval('cambios') WHERE ${campo}=$1`, [x, juntar(partesDe(x).map(p => comoEntra(p) === comoEntra(antes) ? nombre : p)).slice(0, 80)]);
    }
    // Quien no tiene clave no puede entrar; el nombre con que entra cambia solo si cambia su nombre o si estrena clave.
    await c.query(`UPDATE usuarios SET entrada=CASE WHEN (clave='' AND $6<>'') OR (clave<>'' AND nombre<>$2) THEN $3 ELSE entrada END, nombre=$2, perfil=$4, sal=CASE WHEN $6='' THEN sal ELSE $5 END, clave=CASE WHEN $6='' THEN clave ELSE $6 END, version=version + ($6<>'')::int
      WHERE id=$1 AND quitado IS NULL`, [d.id, nombre, entrada, d.perfil, sal, clave && await cifrar(clave, sal)]);
    exigir(await hayEncargado(c), "Tiene que quedar al menos un administrador");
  },
  "/api/quitar-usuario": async (c, d) => {
    exigir(esUuid(d.id), "Registro no válido");
    await c.query("UPDATE usuarios SET quitado=now() WHERE id=$1 AND quitado IS NULL", [d.id]);
    exigir(await hayEncargado(c), "Tiene que quedar al menos un administrador");
  },
};
async function hayEncargado(c) { return (await c.query("SELECT 1 FROM usuarios WHERE perfil='encargado' AND aceptado AND quitado IS NULL LIMIT 1")).rowCount > 0; }
async function datosUsuario(c, d) {
  const nombre = limpiar(d.nombre), entrada = comoEntra(d.nombre);
  exigir(esUuid(d.id), "Registro no válido");
  exigir(nombre && entrada && nombre.length <= 60, "Escribe el nombre");
  exigir(!(await c.query("SELECT 1 FROM usuarios WHERE entrada=$1 AND quitado IS NULL AND id<>$2", [entrada, d.id])).rowCount, `Ya hay un usuario llamado ${nombre}`);
  return { nombre, entrada, clave: pulir(d.clave) };
}
const DE_ENTREGA = ["/api/entrega", "/api/corregir", "/api/quitar"]; // lo único que puede hacer el perfil «entrega»

/* ---------- Quién entra ---------- */

const DURA = 30 * 86400; // segundos que dura la sesión
const comoEntra = t => limpiar(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const cifrar = async (clave, sal) => (await promisify(scrypt)(clave, sal, 32)).toString("hex");
const firmar = texto => createHmac("sha256", SELLO).update(texto).digest("hex");
const iguales = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
function sesionDe({ id, version }) {
  const dato = `${id}.${version}.${Date.now() + DURA * 1000}`;
  return `${dato}.${firmar("sesion:" + dato)}`;
}
// Se mira en la base cada vez: al quitar a alguien o cambiarle la clave, sale en el momento.
async function quienEs(req) {
  const [, dato, id, version, vence, firma] = /(?:^|;\s*)sesion=(([0-9a-f-]{36})\.(\d{1,9})\.(\d{1,15}))\.([0-9a-f]{64})(?:;|$)/.exec(req.headers.cookie || "") || [];
  if (!firma || !iguales(firma, firmar("sesion:" + dato)) || Number(vence) < Date.now()) return null;
  return (await pool.query("SELECT id, nombre, perfil, aceptado FROM usuarios WHERE id=$1 AND version=$2 AND quitado IS NULL", [id, Number(version)])).rows[0] || null;
}
const intentos = new Map();
const deDonde = req => req.headers["cf-connecting-ip"] || req.socket.remoteAddress;
const olvidarViejos = ahora => { for (const [k, i] of intentos) if (i.hasta <= ahora) intentos.delete(k); };
// 30 registros cada 5 minutos por conexión.
async function registrar(req, d) {
  const k = `+ ${deDonde(req)}`, ahora = Date.now();
  olvidarViejos(ahora);
  const i = intentos.get(k) || { n: 0, hasta: ahora + 5 * 60_000 };
  if (i.n >= 30) return { codigo: 429 };
  await guardar(acciones["/api/registrar"], d);
  i.n++; intentos.set(k, i);
  return { codigo: 200, sesion: sesionDe({ id: d.id.toLowerCase(), version: 1 }) };
}
async function entrar(req, d) {
  const ip = deDonde(req), ahora = Date.now(), entrada = comoEntra(d.usuario).slice(0, 60), clave = pulir(d.clave);
  olvidarViejos(ahora);
  // 10 por usuario y 60 por conexión: en un mismo wifi, que uno se equivoque no frena a los demás.
  const topes = [[`${ip} ${entrada}`, 10], [ip, 60]];
  if (topes.some(([k, tope]) => intentos.get(k)?.n >= tope)) return { codigo: 429 };
  const [, delWifi] = topes.map(([k]) => { const i = intentos.get(k) || { n: 0, hasta: ahora + 5 * 60_000 }; i.n++; intentos.set(k, i); return i; });
  const u = (await pool.query("SELECT id, version, sal, clave FROM usuarios WHERE entrada=$1 AND quitado IS NULL", [entrada])).rows[0];
  // Si el usuario no existe se hace el mismo trabajo, para no revelar qué nombres hay.
  const bien = iguales(await cifrar(clave, u?.sal || "nadie"), u?.clave || "");
  if (!bien) return { codigo: 401 };
  intentos.delete(topes[0][0]); delWifi.n--;
  return { codigo: 200, sesion: sesionDe(u) };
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
  "/icono.svg": archivo("icono.svg", "image/svg+xml", "public, max-age=86400"),
  ...Object.fromEntries([180, 192, 512].map(t => [`/icono-${t}.png`, archivo(`icono-${t}.png`, "image/png", "public, max-age=86400")])),
  "/app.webmanifest": archivo("app.webmanifest", "application/manifest+json; charset=utf-8"),
};

const servidor = http.createServer(async (req, res) => {
  const enviar = (codigo, cuerpo, tipo, extra) => {
    const cabeceras = { "content-type": tipo, "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin", "x-robots-tag": "noindex", vary: "accept-encoding", ...extra };
    if (!/^(font|image\/png)/.test(tipo) && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) { cuerpo = gzipSync(cuerpo); cabeceras["content-encoding"] = "gzip"; }
    res.writeHead(codigo, cabeceras);
    res.end(cuerpo);
  };
  const json = (codigo, datos, extra) => enviar(codigo, JSON.stringify(datos), "application/json; charset=utf-8", { "cache-control": "no-store", ...extra });
  try {
    const [ruta, consulta = ""] = req.url.split("?");
    if (req.method === "GET" && Object.hasOwn(archivos, ruta)) { const a = archivos[ruta]; return enviar(200, a.cuerpo, a.tipo, { "cache-control": a.cache }); }
    if (ruta === "/api/health") return json(200, { ok: true });
    const galleta = (valor, dura) => ({ "set-cookie": `sesion=${valor}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${dura}${req.headers["x-forwarded-proto"] === "https" ? "; Secure" : ""}` });
    if (req.method === "POST" && ruta === "/api/salir") return json(200, { ok: true }, galleta("", 0));
    if (req.method === "POST" && (ruta === "/api/entrar" || ruta === "/api/registrar")) {
      const { codigo, sesion } = await (ruta === "/api/entrar" ? entrar : registrar)(req, await leer(req));
      if (codigo !== 200) return json(codigo, { error: codigo === 429 ? "Demasiados intentos. Espera 5 minutos." : "Usuario o clave incorrectos." });
      return json(200, { ok: true }, galleta(sesion, DURA));
    }
    const yo = await quienEs(req);
    if (!yo) return json(401, { error: "Entra con tu usuario y tu clave.", primero: !await hayEncargado(pool) });
    if (!yo.aceptado) return json(403, { error: "Falta que el administrador te acepte.", espera: yo.nombre });
    const encargado = yo.perfil === "encargado", pedido = Number(new URLSearchParams(consulta).get("desde")), desde = Number.isSafeInteger(pedido) && pedido > 0 ? pedido : 0;
    if (req.method === "GET" && ruta === "/api/estado") return json(200, await estado(desde, yo));
    if (req.method === "GET" && ruta === "/api/usuarios" && encargado) return json(200, await verUsuarios());
    if (req.method === "POST" && Object.hasOwn(acciones, ruta)) {
      if (!encargado && !DE_ENTREGA.includes(ruta)) return json(403, { error: "Tu usuario solo puede registrar despachos." });
      await guardar(acciones[ruta], await leer(req, ruta === "/api/personas" ? 4_000_000 : undefined), yo);
      return json(200, /(usuario|repartidor)$/.test(ruta) ? await verUsuarios() : await estado(desde, yo));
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
