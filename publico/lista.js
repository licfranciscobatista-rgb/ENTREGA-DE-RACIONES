// Convierte una lista pegada (texto, WhatsApp, tabla o Excel) en personas con lo que le toca a cada una.
export const TIPOS = ["sacos", "fundas", "bonos"];

const PALABRA = "sacos?|saquitos?|fundas?|funditas?|bonos?";
const CANTIDAD = new RegExp(`(\\d+)\\s*(${PALABRA})(?!\\p{L})(?:\\s+de\\s+comida)?|(${PALABRA})\\s*[:=]?\\s*(\\d+)`, "giu");
const TELEFONO = /(?:\+?1[\s.-]*)?\(?(\d{3})\)?[\s.-]*(\d{3})[\s.-]*(\d{4})(?!\d)/g;
const ROTULO = /(^|[^\p{L}])(?:tel[eé]fonos?|tel|celular|cel|whatsapp|contacto)(?!\p{L})\.?\s*:?/giu;
const SEPARADOR = /\s*[—–|;,\t]\s*|\s+-+\s+/;
const MARCA = /^(?:\d{1,4}\s*[.)]\s*(?=\D)|\d{1,4}\s*[-–—]\s+(?=\p{L})|[-•·▪]\s+)/u;

const REVISAR = /\[\s*revisar\s*\]/gi; // marca de lo que no se leyó bien en la hoja: pasa a la nota
const DUDA = { nombre: "nombre", telefono: "teléfono", zona: "zona", nota: "nota" };

const limpiar = t => t.replace(/\s+/g, " ").trim();
const sinAdornos = t => t.replace(/[*_`]+/g, "");
const tipoDe = palabra => ({ s: "sacos", f: "fundas", b: "bonos" })[palabra[0].toLowerCase()];
// Quita los signos y las «y» que quedan sueltos al sacar una cantidad de la frase.
function pulir(t) {
  let antes;
  t = limpiar(t.replace(/\(\s*\)/g, " "));
  do { antes = t; t = t.replace(/^[\s.,:;+&=-]+|[\s.,:;+&=-]+$/g, "").replace(/(^|\s)(?:y|con|más)$/i, ""); } while (t !== antes);
  return t;
}
function sacarCantidades(texto) {
  const cantidades = {};
  const resto = texto.replace(CANTIDAD, (todo, n1, palabra1, palabra2, n2) => {
    const n = Number(n1 ?? n2), t = tipoDe(palabra1 ?? palabra2);
    if (n > 10000) return todo;
    cantidades[t] = (cantidades[t] || 0) + n;
    return " ";
  });
  return { cantidades, resto, hay: Object.keys(cantidades).length > 0 };
}
function nombreZona(titulo) {
  const partes = titulo.split(SEPARADOR).map(pulir).filter(Boolean);
  const conPalabra = partes.map(p => p.match(/(?:zona|sector|barrio)\s*:?\s*\S.*/i)?.[0]).find(Boolean);
  return limpiar((conPalabra || partes.filter(p => !/^ruta(?!\p{L})/iu.test(p)).at(-1) || partes[0] || "").replace(/:/g, " "));
}
const campoDe = c => /^(?:sac|saq)/i.test(c) ? "sacos" : /^fund/i.test(c) ? "fundas" : /^bono/i.test(c) ? "bonos" : /nombre|persona|beneficiari/i.test(c) ? "nombre"
  : /zona|sector|barrio/i.test(c) ? "zona" : /tel|cel|whats|contacto/i.test(c) ? "telefono" : /nota|observ|detalle|refer|coment/i.test(c) ? "nota" : null;

export function leerLista(texto) {
  const personas = [], avisos = [];
  let zona = "", columnas = null, totales = null, desde = 0;

  const agregar = p => {
    const persona = { nombre: p.nombre.slice(0, 120), nota: (p.nota || "").slice(0, 160), telefono: (p.telefono || "").slice(0, 60), zona: (p.zona || zona).slice(0, 80) };
    for (const t of TIPOS) persona[t] = p[t] || 0;
    if (TIPOS.every(t => !persona[t])) avisos.push(`${persona.nombre} no tiene cantidad.`);
    personas.push(persona);
  };
  // El total escrito en la hoja se compara con las personas que van desde el total anterior.
  const cerrarTotales = () => {
    if (!totales) return;
    const sumadas = desde < personas.length ? personas.slice(desde) : personas;
    for (const t of TIPOS) {
      const suma = sumadas.reduce((a, p) => a + p[t], 0);
      if (totales[t] != null && totales[t] !== suma) avisos.push(`La hoja dice ${totales[t]} ${t}, pero la lista suma ${suma}.`);
    }
    desde = personas.length; totales = null;
  };

  for (const original of String(texto).split(/\r?\n/)) {
    const cruda = original.replace(REVISAR, ""), dudosa = cruda !== original;
    const linea = limpiar(sinAdornos(cruda));
    if (!/[\p{L}\d]/u.test(linea)) continue; // vacía o raya de una tabla
    const enTabla = /[\t|]/.test(cruda), { cantidades, resto, hay } = sacarCantidades(linea);

    if (/^#/.test(linea) || (!enTabla && !hay && /^(?:ruta|zona|sector|barrio)(?!\p{L})/iu.test(linea))) {
      const titulo = linea.replace(/^#+\s*/, "");
      cerrarTotales(); columnas = null;
      if (/total/i.test(titulo)) totales = cantidades;
      else if (!/^(?:lista|entregas?|reparto|personas)(?!\p{L})/iu.test(titulo)) zona = nombreZona(titulo);
      continue;
    }

    if (enTabla) {
      const partir = t => (t.includes("\t") ? t : t.trim().replace(/^\||\|$/g, "")).split(/[\t|]/), celdas = partir(cruda).map(c => limpiar(sinAdornos(c)));
      if (!/\d/.test(linea) && celdas.some(c => campoDe(c) === "nombre")) { cerrarTotales(); columnas = celdas.map(campoDe); continue; }
      if (columnas) {
        const p = {};
        columnas.forEach((campo, i) => { const v = celdas[i] || ""; if (campo) p[campo] = TIPOS.includes(campo) ? Number(v.replace(/[.,](?=\d{3}(?!\d))/g, "").match(/\d+/)?.[0] || 0) : campo === "telefono" && !/\d/.test(v) ? "" : v; }); // «sin teléfono» se deja vacío
        if (dudosa) {
          const enOriginal = partir(original), dudas = columnas.filter((campo, i) => campo && /\[\s*revisar/i.test(enOriginal[i] || "")).map(campo => DUDA[campo] || campo);
          p.nota = [p.nota, `Revisar ${dudas.join(", ")}`].filter(Boolean).join(" · ");
        }
        if (celdas.some(c => /^total/i.test(c))) { totales = Object.fromEntries(TIPOS.filter(t => columnas.includes(t)).map(t => [t, p[t]])); cerrarTotales(); }
        else if (p.nombre) { if (p.zona) zona = p.zona; agregar(p); }
        else if (p.zona && TIPOS.every(t => !p[t])) zona = p.zona;
        else avisos.push(`Falta el nombre en: «${linea}».`);
        continue;
      }
    }

    if (/^[^\p{L}\d]*total/iu.test(linea)) {
      if (totales && TIPOS.some(t => t in totales && t in cantidades)) cerrarTotales(); // otro total: el de todas las zonas
      totales ||= {};
    }
    if (totales) {
      const sobra = pulir(resto.replace(MARCA, "").replace(/total(?:es)?(?:\s+de)?(?!\p{L})/giu, " "));
      if (!sobra || /^personas?\W*\d*$/i.test(sobra)) { Object.assign(totales, cantidades); continue; }
      cerrarTotales();
    }

    const conMarca = MARCA.test(linea), telefonos = [];
    let fila = linea.replace(MARCA, "").replace(TELEFONO, (_, a, b, c) => { telefonos.push(`${a}-${b}-${c}`); return " — "; });
    if (telefonos.length) fila = fila.replace(ROTULO, "$1");
    const suyo = sacarCantidades(fila), [nombre, ...notas] = suyo.resto.split(SEPARADOR).map(pulir).filter(Boolean);
    if (!nombre) avisos.push(`Falta el nombre en: «${linea}».`);
    else if (!suyo.hay && !telefonos.length && !conMarca) avisos.push(`No usé esta línea: «${linea.slice(0, 80)}».`);
    else {
      for (const n of notas) if (/^\d/.test(n)) avisos.push(`No entendí «${n}» en ${nombre}.`);
      agregar({ nombre, nota: [...notas, dudosa && "Revisar"].filter(Boolean).join(" · "), telefono: telefonos.join(" / "), ...suyo.cantidades });
    }
  }
  cerrarTotales();
  const vistas = new Set();
  for (const p of personas) {
    const clave = `${p.nombre}|${p.zona}`.toLowerCase();
    if (vistas.has(clave)) avisos.push(`${p.nombre} está dos veces.`);
    vistas.add(clave);
  }
  return { personas, avisos };
}
