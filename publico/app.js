import { TIPOS, leerLista } from "./lista.js";

// «uno» es una sola unidad; el plural es la misma clave.
const PRODUCTOS = {
  sacos: { nombre: "Sacos", uno: "saco" },
  fundas: { nombre: "Fundas", uno: "funda" },
  bonos: { nombre: "Bonos", uno: "bono" },
};
const PERFILES = { entrega: "Repartidor: ve el Registro de su zona", encargado: "Administrador: ve todo y acepta usuarios" };
const OTRA_ZONA = "__otra__";
const TOPE_FILAS = 200;

const $ = (s, d = document) => d.querySelector(s);
const formato = new Intl.NumberFormat("es-DO");
const num = n => formato.format(n);
const cuenta = (n, uno, varios) => `${num(n)} ${n === 1 ? uno : varios}`;
const dePersonas = n => cuenta(n, "persona", "personas");
const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const limpio = t => t.replace(/\s+/g, " ").trim();
// «Los Mina», «los mina» y «Los Miná» cuentan como lo mismo.
const igualar = t => limpio(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
// Para que «Kelbin» encuentre a Kelvin y «Larissa» a Larisa.
const sonido = t => igualar(t).replace(/ch/g, "x").replace(/h/g, "").replace(/[vw]/g, "b").replace(/qu(?=[ei])|q|c(?![ei])/g, "k").replace(/[zc]/g, "s").replace(/g(?=[ei])/g, "j").replace(/ll|y/g, "i").replace(/(.)\1+/g, "$1");
const porTipo = f => Object.fromEntries(TIPOS.map(t => [t, f(t)]));
const sumar = cosas => porTipo(t => cosas.reduce((a, c) => a + c[t], 0));
const palabraDe = (t, n) => n === 1 ? PRODUCTOS[t].uno : t;
const detalle = c => TIPOS.filter(t => c[t]).map(t => `${num(c[t])} ${palabraDe(t, c[t])}`);
const juntar = partes => partes.length > 1 ? `${partes.slice(0, -1).join(", ")} y ${partes.at(-1)}` : partes[0] || "";
// Cada dato va en su renglón: dos datos unidos con un punto se parten por la mitad en el teléfono.
const renglones = partes => partes.filter(Boolean).map(x => `<small>${x}</small>`).join("");
const icono = n => `<svg class="ico" aria-hidden="true"><use href="#i-${n}"/></svg>`;

const TABLAS = ["personas", "entregas", "inventario", "zonas"];
const vacio = () => ({ hasta: 0, ...Object.fromEntries(TABLAS.map(t => [t, new Map()])) });
let servidor = vacio(), cola = [];
try { cola = JSON.parse(localStorage.getItem("cola")) || []; } catch { /* sin memoria local */ }
let cargado = false, conectado = null, trabajando = false;
let yo = null, turno = 0; // yo: quién entró; turno cambia al entrar o salir, para no mezclar respuestas de otro usuario
let seccion = "registro", zonas = null, modo = null, abiertaA = 0;
let elegida = null, ultima = null; // elegida: la que se tocó entre varias que coinciden; ultima: la última entrega hecha aquí
let zonaElegida = "", zonaPuesta = "", dando = null; // la zona del paso 1 (y su nombre); dando: a quién se le está entregando
try { zonaElegida = localStorage.getItem("zona") || ""; } catch { /* sin memoria local */ }
const filtro = { estado: "", lista: "" };
const abiertos = new Set(); // despachos con su gente a la vista en el historial
const SIN_ZONA = "Sin zona";
// Lo que entrega la casa no es de ninguna zona: va con este nombre y cuenta como despachado en cuanto se anota.
const CASA = "Entregadas por FAUSTO RUIZ";
const esCasa = x => igualar(x.zona) === igualar(CASA);
let repartidores = []; // los que se pueden poner de líder de una zona
let lideres = new Map(), porSalir = new Set(); // quién lidera cada zona y cuáles están planificadas, sin despachar
let parejas = new Map(); // cómo se llama cada líder o grupo de líderes, sin importar en qué orden se pusieron

/* ---------- Datos: lo que dice el servidor más lo que falta por enviar ---------- */

function vista() {
  const personas = new Map(servidor.personas), entregas = new Map(servidor.entregas), inventario = new Map(servidor.inventario), definidas = new Map(servidor.zonas);
  for (const { ruta, cuerpo } of cola) {
    if (ruta === "/api/entrega") { if (!entregas.has(cuerpo.id)) entregas.set(cuerpo.id, cuerpo); }
    else if (ruta === "/api/corregir") { if (entregas.has(cuerpo.id)) entregas.set(cuerpo.id, { ...entregas.get(cuerpo.id), ...cuerpo }); }
    else if (ruta === "/api/quitar") entregas.delete(cuerpo.id);
    else if (ruta === "/api/personas") for (const p of cuerpo.personas) personas.set(p.id, p);
    else if (ruta === "/api/quitar-persona") personas.delete(cuerpo.id);
    else if (ruta === "/api/inventario") inventario.set(cuerpo.id, cuerpo);
    else if (ruta === "/api/zona") {
      const antes = definidas.get(cuerpo.id)?.despachada || null;
      definidas.set(cuerpo.id, { ...cuerpo, despachada: cuerpo.despachada === undefined ? antes : cuerpo.despachada ? antes || new Date().toISOString() : null });
      if (cuerpo.antes) for (const cosas of [personas, entregas]) for (const [id, x] of cosas) if (igualar(x.zona) === igualar(cuerpo.antes)) cosas.set(id, { ...x, zona: cuerpo.nombre });
    }
    else if (ruta === "/api/quitar-zona") definidas.delete(cuerpo.id);
  }
  const dePersona = new Map(), todas = [...entregas.values()].sort((a, b) => b.creado.localeCompare(a.creado));
  for (const e of todas) if (e.persona_id) dePersona.set(e.persona_id, [...(dePersona.get(e.persona_id) || []), e]);
  const gente = [...personas.values()].sort((a, b) => a.orden - b.orden).map(p => {
    const recibidas = dePersona.get(p.id) || [], dado = sumar(recibidas), falta = porTipo(t => Math.max(0, p[t] - dado[t]));
    return { ...p, recibidas, dado, falta, despachado: porTipo(t => Math.max(p[t], dado[t])), listo: recibidas.length > 0 && TIPOS.every(t => !falta[t]) };
  });
  const grupos = agruparPorZona(gente, todas, definidas.values()), entro = sumar([...inventario.values()]), despachado = sumar(grupos.map(g => g.despachado));
  lideres = new Map(grupos.map(g => [g.clave, g.lider])); parejas = new Map([...grupos].reverse().map(g => [claveLider(g), g.lider])); porSalir = new Set(grupos.filter(g => g.planificada).map(g => g.clave));
  return { gente, entregas: todas, grupos, contado: inventario.size > 0, entro, planificado: sumar(grupos.map(g => g.planificado)), deCasa: sumar(grupos.filter(g => g.casa).map(g => g.plan)), despachado, entregado: sumar(todas), queda: porTipo(t => entro[t] - despachado[t]) };
}
// Cada zona con su líder, su gente y su plan: lo que se le destinó o, si no se ha puesto, lo que pide su lista.
// Está planificada hasta que se despacha; si alguien ya recibió, es que salió.
function agruparPorZona(gente, entregas, definidas) {
  const grupos = new Map(), enLista = new Set(gente.map(p => p.id));
  const de = zona => {
    const clave = igualar(zona);
    if (!grupos.has(clave)) grupos.set(clave, { clave, zona, gente: [], entregas: [] });
    return grupos.get(clave);
  };
  for (const z of definidas) Object.assign(de(z.nombre), { id: z.id, zona: z.nombre, lider: z.lider, despachada: z.despachada, destinado: TIPOS.some(t => z[t]) ? porTipo(t => z[t]) : null });
  for (const p of gente) de(p.zona).gente.push(p);
  for (const e of entregas) de(e.zona).entregas.push(e);
  return [...grupos.values()].map(g => {
    // Lo que se dio de más, o a quien no está en la lista, también salió.
    const pide = porTipo(t => g.gente.reduce((a, p) => a + p.despachado[t], 0) + g.entregas.reduce((a, e) => a + (enLista.has(e.persona_id) ? 0 : e[t]), 0));
    const casa = esCasa(g), plan = !casa && g.destinado || pide, planificada = !casa && !g.despachada && !g.entregas.length, nada = porTipo(() => 0);
    return { ...g, casa, lider: casa ? "" : g.lider || g.gente.find(p => p.reparte)?.reparte || "", pide, plan, planificada, planificado: planificada ? plan : nada, despachado: planificada ? nada : plan, listos: g.gente.filter(p => p.listo).length, dado: sumar(g.entregas) };
  }).filter(g => !g.casa || g.gente.length || g.entregas.length).sort((a, b) => a.casa - b.casa || a.zona.localeCompare(b.zona, "es", { numeric: true }));
}
// Cada palabra escrita puede ir en cualquier orden; si nadie coincide, se busca por cómo suena.
function buscar(cosas, escrito, texto) {
  const con = (pasar, minimo) => { const palabras = pasar(escrito).split(" ").filter(Boolean); return !palabras.every(p => p.length >= minimo) ? [] : cosas.filter(c => { const t = pasar(texto(c)); return palabras.every(p => t.includes(p)); }); };
  const justas = con(igualar, 1);
  return justas.length ? justas : con(sonido, 3);
}
const textoPersona = p => `${p.nombre} ${p.nota} ${p.telefono} ${p.telefono.replace(/\D/g, "")}`;
// lejos 0: el nombre empieza así; 1: una palabra empieza así; 2: está dentro del nombre; 3: coincide por la nota, el teléfono o el sonido.
function buscarGente(gente, escrito, texto = textoPersona) {
  const palabras = igualar(escrito).split(" ");
  const lejos = p => { const n = ` ${igualar(p.nombre)}`; return n.startsWith(` ${palabras.join(" ")}`) ? 0 : palabras.every(x => n.includes(` ${x}`)) ? 1 : palabras.every(x => n.includes(x)) ? 2 : 3; };
  return buscar(gente, escrito, texto).map(p => ({ p, lejos: lejos(p) })).sort((a, b) => a.lejos - b.lejos || a.p.listo - b.p.listo);
}

async function pedir(ruta, cuerpo) {
  const mio = turno;
  const r = await fetch(`${ruta}?desde=${servidor.hasta}`, { ...(cuerpo && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cuerpo) }), signal: AbortSignal.timeout?.(25000) });
  const d = await r.json();
  if (mio !== turno) throw Object.assign(new Error("Cambió el usuario"), { vieja: true });
  if (!r.ok) throw Object.assign(new Error(d.error), { codigo: r.status, espera: d.espera, primero: d.primero });
  return d;
}
const guardarCola = () => { try { localStorage.setItem("cola", JSON.stringify(cola)); } catch { /* sin memoria local */ } };
function encolar(ruta, cuerpo) { cola.push({ ruta, cuerpo }); guardarCola(); pintar(); sincronizar(); }
function recibir(d) {
  const antes = yo; yo = d.yo;
  if (!antes || antes.id !== yo.id || antes.nombre !== yo.nombre || antes.perfil !== yo.perfil) ponerCuenta();
  if ((antes && (antes.perfil !== yo.perfil )) || d.hasta < servidor.hasta) { servidor = vacio(); return true; } // cambió la base: en la próxima vuelta se pide completa
  const primera = !cargado, nuevas = TABLAS.some(t => d[t].length);
  for (const tabla of TABLAS) for (const { quitada, ...x } of d[tabla]) quitada ? servidor[tabla].delete(x.id) : servidor[tabla].set(x.id, x);
  repartidores = d.repartidores || [];
  if (d.esperan !== esperan) ponerEsperan(d.esperan);
  servidor.hasta = d.hasta; cargado = true; mostrar("app");
  return primera || nuevas;
}
async function sincronizar() {
  if (trabajando || document.body.dataset.pantalla === "entrar") return;
  trabajando = true; pintarEstado();
  try {
    if (!cola.length && recibir(await pedir("/api/estado"))) pintar();
    while (cola.length) {
      const { ruta, cuerpo } = cola[0];
      let nuevo;
      try { nuevo = await pedir(ruta, ruta === "/api/entrega" ? { ...cuerpo, hace: (Date.now() - Date.parse(cuerpo.creado)) / 1000 } : cuerpo); }
      catch (e) {
        if (e.espera || !(e.codigo >= 400 && e.codigo < 500) || e.codigo === 401 || e.codigo === 429) throw e;
        avisar(`No se guardó: ${e.message}`, { malo: true });
      }
      cola.shift(); guardarCola();
      if (nuevo) recibir(nuevo);
      pintar();
    }
    conectado = true;
  } catch (e) {
    if (e.codigo === 401) { olvidar(); if (e.primero) modoEntrar(true, true); }
    else if (e.espera) { $("#espera-titulo").textContent = `Listo, ${e.espera}`; mostrar("espera"); }
    else if (!e.vieja) { conectado = false; if (!cargado) $("#cargando").textContent = e.codigo === 503 && e.message ? e.message : "Sin conexión. Intentando de nuevo…"; }
  } finally { trabajando = false; pintarEstado(); }
}

/* ---------- Pantallas ---------- */

function mostrar(pantalla) {
  if (document.body.dataset.pantalla === pantalla) return;
  document.body.dataset.pantalla = pantalla;
  if (pantalla === "entrar") $("#usuario").focus();
}
function irASeccion() {
  const pedida = yo?.perfil === "entrega" ? "registro" : location.hash.slice(1); // quien solo entrega no pasa del Registro
  seccion = document.getElementById("v-" + pedida) ? pedida : "registro";
  document.querySelectorAll("dialog[open]").forEach(d => d.close());
  document.querySelectorAll(".vista").forEach(v => { v.hidden = v.id !== "v-" + seccion; });
  document.querySelectorAll(".menu a").forEach(a => a.getAttribute("href") === "#" + seccion ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  scrollTo(0, 0);
  pintar();
  if (seccion === "usuarios" && yo) cargarUsuarios();
}
let relojAviso;
function avisar(texto, { malo = false } = {}) {
  const a = $("#aviso"), clase = malo ? "malo" : "";
  a.textContent = texto; a.className = `ver ${clase}`;
  clearTimeout(relojAviso); relojAviso = setTimeout(() => { a.className = clase; }, 4000);
}
function pintarEstado() {
  const e = $("#estado"), n = cola.length;
  e.dataset.tono = conectado === false ? "mal" : n || conectado === null ? "espera" : "bien";
  const texto = conectado === null ? "Conectando…" : conectado === false ? (n ? `Sin conexión · ${n} por enviar` : "Sin conexión") : n ? "Guardando…" : "Guardado";
  if (e.textContent !== texto) e.innerHTML = texto.split(/ (?=·)/).map(x => `<span>${x}</span>`).join(" ");
}
function pintar() {
  pintarEstado();
  if (!cargado) return;
  const datos = vista(), { grupos } = datos;
  pintarZonas(grupos.map(g => g.zona));
  ({ registro: pintarRegistro, historial: pintarHistorial, lista: pintarLista, inventario: pintarInventario, reportes: pintarReporte, usuarios: pintarUsuarios })[seccion](datos, grupos);
  if ($("#ficha-lider").open) pintarLider(grupos);
}

function cuando(iso) {
  const f = new Date(iso), hora = f.toLocaleTimeString("es-DO", { hour: "numeric", minute: "2-digit" });
  return f.toDateString() === new Date().toDateString() ? hora : `${f.toLocaleDateString("es-DO", { day: "numeric", month: "short" })}, ${hora}`;
}
const cuantas = (n, uno, varios) => n > TOPE_FILAS ? `Se ven ${TOPE_FILAS} de ${num(n)}. Escribe un nombre para encontrar el resto.` : cuenta(n, uno, varios);
const chip = (cual, clave, texto) => `<button type="button" data-filtro="${cual}" data-clave="${esc(clave)}" aria-pressed="${clave === filtro[cual]}">${esc(texto)}</button>`;
function pintarFiltro(cual, grupos) {
  if (!grupos.some(g => g.clave === filtro[cual])) filtro[cual] = "";
  $("#chips-" + cual).innerHTML = grupos.length < 2 ? "" : [{ clave: "", zona: "Todas" }, ...grupos].map(g => chip(cual, g.clave, g.zona)).join("");
}
const enFiltro = cual => c => !filtro[cual] || igualar(c.zona) === filtro[cual];

// Lo recibido en cada zona, con cuánta gente ya recibió completo, y lo que falta por recibir de lo despachado. Lo que entrega la casa no espera confirmación.
const porRecibir = ({ despachado, deCasa, entregado }) => porTipo(t => Math.max(0, despachado[t] - deCasa[t] - entregado[t]));
function tablaRecibido(datos, grupos) {
  const fila = (nombre, c, debajo = "", clase = "") => `<tr class="${clase}"><th scope="row">${esc(nombre)}${debajo}</th>${TIPOS.map(t => `<td>${num(c[t])}</td>`).join("")}</tr>`;
  const avance = g => !g.gente.length ? `<small>Sin personas en la lista</small>` : `<small>${num(g.listos)} de ${dePersonas(g.gente.length)} ya ${g.listos === 1 ? "recibió" : "recibieron"} completo</small><i><b style="width:${(100 * g.listos / g.gente.length).toFixed(1)}%"></b></i>`;
  return `<table class="reparto"><thead><tr><th scope="col">Zona</th>${TIPOS.map(t => `<th scope="col">${PRODUCTOS[t].nombre}</th>`).join("")}</tr></thead>
    <tbody>${grupos.map(g => fila(g.zona, g.dado, avance(g))).join("")}</tbody><tfoot>${fila("Total recibido", datos.entregado)}${fila("Falta por recibir", porRecibir(datos), "", "resta")}</tfoot></table>`;
}
// A quién le tocó: en una zona, cuántas personas; en lo que entrega la casa, sus nombres.
const quienes = g => g.casa && g.gente.length && g.gente.length < 5 ? juntar(g.gente.map(p => p.nombre)) : g.gente.length ? dePersonas(g.gente.length) : "Sin personas";
const repartio = p => esCasa(p) ? "" : p.reparte || "";
function tablaCantidades(filas, pie) {
  const fila = ([nombre, c, debajo = [], clase = "", abre]) => `<tr class="${clase}"${abre === undefined ? "" : ` data-abre="${esc(abre)}"`}><th scope="row">${abre === undefined ? esc(nombre) : `<button type="button" data-abre="${esc(abre)}">${esc(nombre)}${icono("ir")}</button>`}${renglones(debajo)}</th>${TIPOS.map(t => `<td${c[t] < 0 ? ` class="menos"` : ""}>${num(c[t])}</td>`).join("")}</tr>`;
  return `<table class="reparto"><thead><tr><th scope="col">Líder y zona</th>${TIPOS.map(t => `<th scope="col">${PRODUCTOS[t].nombre}</th>`).join("")}</tr></thead><tbody>${filas.map(fila).join("")}</tbody><tfoot>${pie.map(fila).join("")}</tfoot></table>`;
}
// Primero, lo que se le dio a cada líder en total; debajo, a qué zonas fue. «William y Odelin» y «Odelin y William» son los mismos.
const claveLider = g => g.casa ? CASA : partesDe(g.lider).map(igualar).sort().join("|");
function porLider(grupos) {
  const suyas = new Map();
  for (const g of grupos) {
    const clave = claveLider(g);
    if (!suyas.has(clave)) suyas.set(clave, { clave, nombre: g.casa ? g.zona : parejas.get(clave) || "Sin líder", orden: g.casa ? 2 : g.lider ? 0 : 1, casa: g.casa, zonas: [] });
    suyas.get(clave).zonas.push(g);
  }
  return [...suyas.values()].map(l => ({ ...l, total: sumar(l.zonas.map(g => g.plan)) })).sort((a, b) => a.orden - b.orden || a.nombre.localeCompare(b.nombre, "es"));
}
// «personas» pone cuánta gente hay en cada zona; «tocar», que el nombre del líder abra su menú.
const filasLider = (grupos, { personas, tocar } = {}) => porLider(grupos).flatMap(l => [[l.nombre, l.total, l.casa ? l.zonas.map(g => esc(quienes(g))) : tocar && l.zonas.some(porRevisar) ? [`<span class="parcial">${cuenta(l.zonas.filter(porRevisar).length, "zona", "zonas")} por revisar</span>`] : [], "lider", tocar ? l.clave : undefined], ...(l.casa ? [] : l.zonas.map(g => [g.zona, g.plan, personas ? [esc(quienes(g))] : [], "destino"]))]);
// Lo despachado, lo que llegó y lo que queda.
const tablaDespacho = ({ contado, entro, despachado, queda, grupos }, como) => tablaCantidades(filasLider(grupos.filter(g => !g.planificada), como), [["Total despachado", despachado], ...(contado ? [["Llegó", entro], ["Queda", queda, [], "resta"]] : [])]);
// Lo planificado todavía no ha salido: dice cuánto quedaría al despacharlo.
const quedaria = ({ queda, planificado }) => porTipo(t => queda[t] - planificado[t]);
function tablaPlan(datos, como) {
  const plan = datos.grupos.filter(g => g.planificada);
  return !plan.length ? "" : tablaCantidades(filasLider(plan, como), [["Total planificado", datos.planificado], ...(datos.contado ? [["Quedaría", quedaria(datos), [], "resta"]] : [])]);
}
const lineaPersona = p => [esc(p.zona), p.reparte && `Reparte ${esc(p.reparte)}`, esc(p.nota), ...p.telefono.split(" / ").filter(Boolean).map(t => `<a href="tel:${esc(t.replace(/[^\d+]/g, ""))}">${esc(t)}</a>`)].filter(Boolean).join("<br>");
// A la derecha, lo despachado; debajo del nombre, como dato extra, si ya lo recibió.
function filaPersona(p) {
  const cantidades = detalle(p.despachado), recibio = p.listo ? `<span class="ya">Recibió completo</span>` : p.recibidas.length ? `<span class="parcial">Parcial, le falta: ${juntar(detalle(p.falta))}</span>` : "";
  return `<li><button type="button" class="persona" data-persona="${esc(p.id)}"><span>${esc(p.nombre)}${renglones([recibio, p.reparte && esc(p.reparte), esc(p.nota)])}</span><span class="toca">${(cantidades.length ? cantidades : ["Sin cantidad"]).map(x => `<span>${x}</span>`).join("")}</span>${icono("ir")}</button></li>`;
}
const esPlan = p => porSalir.has(igualar(p.zona));
const estadoDe = p => esPlan(p) ? "Planificada" : p.listo ? "Completo" : p.recibidas.length ? `Parcial, falta: ${juntar(detalle(p.falta))}` : "No ha recibido";
// Las entregas van a nombre del líder de la zona. Si no tiene, solo se dice quién la registró cuando fue otra persona.
const quienEntrego = e => lideres.get(igualar(e.zona)) || "";
const pieEntrega = e => quienEntrego(e) ? `Despachó ${quienEntrego(e)}` : e.usuario && e.usuario_id !== yo.id ? `Registró ${e.usuario}` : "";
const puedeCorregir = e => yo.perfil === "encargado" || e.usuario_id === yo.id;
// Solo toca la página si algo cambió: así no se pierde lo que se está escribiendo o tocando.
const puesto = new Map();
function poner(sel, html) { if (puesto.get(sel) !== html) { puesto.set(sel, html); $(sel).innerHTML = html; } }
// Paso 3: lo que se le entrega, ya puesto con lo que le toca. Se vuelve a llenar solo si cambia la persona o si otro teléfono le entregó.
function pintarDar(p) {
  $("#dar").hidden = !p;
  if (!p) { dando = null; return; }
  const plan = esPlan(p), firma = JSON.stringify([p.id, plan, p.nombre, lineaPersona(p), p.falta, p.recibidas.map(e => [e.id, pieEntrega(e), TIPOS.map(t => e[t])])]);
  if (dando?.firma === firma) return;
  dando = { id: p.id, firma, falta: p.falta };
  const estado = plan ? "parcial" : p.listo ? "completo" : p.recibidas.length ? "parcial" : "nada";
  $("#dar-estado").dataset.estado = estado;
  $("#dar-estado").innerHTML = plan ? "Planificada: todavía no se ha despachado" : { completo: `${icono("listo")}Recibió completo`, parcial: `${icono("ojo")}Recibió parcial`, nada: "No ha recibido" }[estado];
  const toca = detalle(p.falta);
  $("#dar-nombre").textContent = p.nombre; $("#dar-datos").innerHTML = lineaPersona(p);
  $("#dar-recibio").hidden = !p.recibidas.length;
  $("#dar-recibio").innerHTML = `${p.recibidas.map(e => `<div><span>${juntar(detalle(e))}${renglones([cuando(e.creado), pieEntrega(e)].map(esc))}</span>${puedeCorregir(e) ? `<button type="button" class="enlace" data-entrega="${esc(e.id)}">Corregir</button>` : ""}</div>`).join("")}`;
  $("#dar-despachado").textContent = `${plan ? "Planificado" : "Despachado"}: ${juntar(detalle(p.despachado)) || "la lista no dice cuánto"}`;
  $("#dar-toca").textContent = p.listo ? "Pon solo lo que le das de más." : !toca.length ? "Pon la cantidad." : p.recibidas.length ? `Le falta recibir: ${juntar(toca)}.` : "";
  $("#dar-toca").hidden = !$("#dar-toca").textContent;
  for (const t of TIPOS) ponerCantidad($("#d-" + t), p.falta[t]);
  $("#e-dar").hidden = true; pintarResultado();
  $("#dar-que").hidden = p.listo || plan; $("#dar-mas").hidden = !p.listo || plan;
}
// Antes de confirmar dice si con eso queda completo o solo recibe una parte.
const loQueFalta = (falta, dado) => juntar(detalle(porTipo(t => Math.max(0, falta[t] - dado[t]))));
function pintarResultado() {
  const r = $("#dar-resultado"), dado = porTipo(t => Number($("#d-" + t).value)), { falta } = dando, resta = loQueFalta(falta, dado), demas = loQueFalta(dado, falta);
  r.hidden = TIPOS.every(t => !dado[t]) || TIPOS.every(t => !falta[t]);
  r.dataset.estado = resta ? "parcial" : "completo";
  r.textContent = resta ? `Así queda parcial. Le falta: ${resta}.` : `Así queda completo${demas ? `, con ${demas} de más` : ""}.`;
}
function elegirZona(clave) {
  if (elegida) $("#quien").value = "";
  zonaElegida = clave; elegida = null;
  try { localStorage.setItem("zona", clave); } catch { /* sin memoria local */ }
  pintar();
}
function pintarRegistro({ gente, entregas, grupos }) {
  gente = gente.filter(p => !esCasa(p)); grupos = grupos.filter(g => !g.casa); // aquí se escoge por zona, y lo que entrega la casa no tiene
  const nombres = new Map(grupos.filter(g => g.id || g.gente.length).map(g => [g.clave, g.zona])), claves = [...nombres.keys()];
  const zona = nombres.has(zonaElegida) ? zonaElegida : claves.length === 1 ? claves[0] : "", falta = claves.length > 0 && !zona; // con una sola zona no hay nada que escoger
  zonaPuesta = nombres.get(zona) || "";
  const plan = porSalir.has(zona); // lo planificado se ve, pero no se entrega hasta que se despache
  poner("#zona-nota", plan ? `<span>Planificada: todavía no se ha despachado.</span>${yo.perfil === "encargado" ? `<button type="button" class="enlace" data-despachar="${esc(zona)}">Despachar</button>` : ""}` : "");
  $("#elige-zona").hidden = !claves.length; $("#quien").disabled = falta;
  poner("#chips-zona", claves.map(c => `<button type="button"${nombres.get(c).length > 24 ? ` class="larga"` : ""} data-zona="${esc(c)}" aria-pressed="${c === zona}"${porSalir.has(c) ? ` data-estado="Planificada"` : ""}>${esc(nombres.get(c))}</button>`).join(""));

  const escrito = falta ? "" : limpio($("#quien").value), suyos = gente.filter(p => igualar(p.zona) === zona), halladas = escrito ? buscarGente(suyos, escrito) : [];
  // Si lo escrito es de una sola persona, sale de una vez lo suyo. Sin escribir, salen todos los nombres de la zona; al final, los que ya están completos.
  const tocada = suyos.find(p => p.id === elegida), mejores = halladas.filter(x => x.lejos === halladas[0].lejos);
  const sola = tocada || (escrito.length > 1 && mejores.length === 1 ? mejores[0].p : null);
  const salen = tocada ? [] : escrito ? halladas.map(x => x.p).filter(p => p !== sola) : [...suyos].sort((x, y) => x.listo - y.listo);
  const enOtra = escrito.length > 1 && !halladas.length && !tocada ? buscarGente(gente, escrito).find(x => x.lejos < 3)?.p.zona : "";
  if (ultima && !entregas.some(e => e.id === ultima.id)) ultima = null;
  poner("#busqueda-nota", escrito ? (sola ? "" : halladas.length ? "Toca el nombre."
      : `Nadie en ${esc(zonaPuesta || "la lista")} coincide con ese nombre.${enOtra ? ` <button type="button" class="enlace" data-zona="${esc(igualar(enOtra))}">Buscar en ${esc(enOtra)}</button>` : ""}`)
    : ultima ? `<div class="hecho">${icono("listo")}<span>Despachado a ${esc(ultima.dicho)}</span><button type="button" class="enlace" data-deshacer="${esc(ultima.id)}">Deshacer</button></div>`
    : falta ? "Elige la zona y aquí salen los nombres." : suyos.length ? "Toca un nombre o escríbelo para buscarlo." : plan ? "Esta zona todavía no tiene personas." : claves.length ? "Esta zona todavía no tiene personas. Escribe un nombre para registrarla." : "");
  pintarDar(sola);
  poner("#gente-lista", tocada ? "" : claves.length || escrito
    ? (sola && salen.length ? `<li class="nota tambien">También coinciden:</li>` : "") + salen.slice(0, TOPE_FILAS).map(filaPersona).join("")
      + (salen.length > TOPE_FILAS ? `<li class="nota tambien">Hay ${num(salen.length - TOPE_FILAS)} más. Escribe el nombre para encontrarlos.</li>` : "")
      + (escrito.length > 1 && !plan ? `<li><button type="button" class="persona" data-nueva>${icono("mas")}<span>Registrar a «${esc(escrito)}»<small>Si no está en la lista</small></span></button></li>` : "")
    : yo.perfil === "entrega" ? `<li class="vacio">Todavía no tienes una zona con personas. El administrador te pone de líder en Zonas.</li>` : `<li class="vacio">Todavía no hay lista. Pégala y la app sabrá qué le toca a cada quien.<button class="boton" type="button" data-pegar>Pegar la lista</button></li>`);
}

const cantidadesFila = c => TIPOS.map(t => `<td class="n" data-n="${Number(c[t])}" data-p="${palabraDe(t, c[t])}">${num(c[t])}</td>`).join("");
const tabla = (titulos, filas) => `<table><thead><tr>${titulos.map(t => `<th>${t}</th>`).join("")}${TIPOS.map(t => `<th class="n">${PRODUCTOS[t].nombre}</th>`).join("")}<th></th></tr></thead><tbody>${filas.join("")}</tbody></table>`;
// Cada despacho: a qué zona salió, con qué líder, cuándo y qué llevaba. Adentro va su gente y, como dato extra, si ya recibió.
function pintarHistorial({ gente }, grupos) {
  const escrito = limpio($("#buscar").value), enLista = new Set(gente.map(p => p.id));
  const salieron = grupos.filter(g => !g.planificada).sort((x, y) => (y.despachada || "").localeCompare(x.despachada || "")).map(g => {
    const suya = !escrito || buscar([g], escrito, x => `${x.zona} ${x.lider}`).length > 0;
    const todos = [...g.gente.map(p => ({ nombre: p.nombre, texto: textoPersona(p), pie: p.listo ? "Recibió completo" : p.recibidas.length ? `Recibió parcial, falta: ${juntar(detalle(p.falta))}` : "", cantidades: p.despachado, entrega: p.recibidas[0] })),
      ...g.entregas.filter(e => !enLista.has(e.persona_id)).map(e => ({ nombre: e.nombre, texto: e.nombre, pie: "Fuera de la lista", cantidades: e, entrega: e }))];
    return { g, suya, personas: suya ? todos : buscar(todos, escrito, x => x.texto) };
  }).filter(x => x.suya || x.personas.length);
  $("#historial-nota").textContent = salieron.length ? cuenta(salieron.length, "despacho", "despachos") : "";
  poner("#historial-lista", !salieron.length ? `<p class="vacio">${escrito ? "Ningún despacho coincide." : "Todavía no se ha despachado nada."}</p>` : salieron.map(({ g, suya, personas }) => `<details class="despacho" data-clave="${esc(g.clave)}"${!suya || abiertos.has(g.clave) ? " open" : ""}>
    <summary><span>${esc(g.zona)}${renglones([g.casa ? "" : g.lider ? `Líder: ${esc(g.lider)}` : "Sin líder", esc(quienes(g)), g.despachada && esc(cuando(g.despachada))])}</span><span class="toca">${detalle(g.plan).map(x => `<span>${x}</span>`).join("")}</span>${icono("ir")}</summary>
    <ul>${personas.slice(0, TOPE_FILAS).map(p => `<li><span>${esc(p.nombre)}${p.pie ? `<small>${esc(p.pie)}</small>` : ""}</span><span class="toca">${detalle(p.cantidades).map(x => `<span>${x}</span>`).join("")}</span>${p.entrega ? `<button type="button" class="enlace" data-entrega="${esc(p.entrega.id)}" aria-label="Corregir lo recibido por ${esc(p.nombre)}">Corregir</button>` : ""}</li>`).join("") || `<li>Sin personas en la lista.</li>`}</ul></details>`).join(""));
}
$("#historial-lista").addEventListener("toggle", e => { if (!limpio($("#buscar").value)) e.target.open ? abiertos.add(e.target.dataset.clave) : abiertos.delete(e.target.dataset.clave); }, true);
const ESTADOS = { "": ["Todas", () => true], plan: ["Planificadas", esPlan], faltan: ["Faltan", p => !p.listo && !esPlan(p) && !esCasa(p)], parcial: ["Parcial", p => p.recibidas.length > 0 && !p.listo], listos: ["Completo", p => p.listo] };
// El menú de un líder: su total y sus zonas, cada una con su gente y su estado; al tocar una se cambia. En lo que entrega la casa salen las personas.
let liderAbierto = "";
function pintarLider(grupos) {
  const l = porLider(grupos).find(x => x.clave === liderAbierto), salio = sumar(grupos.filter(g => claveLider(g) === liderAbierto).map(g => g.despachado)), falta = sumar(grupos.filter(g => claveLider(g) === liderAbierto).map(g => g.planificado));
  if (!l) return $("#ficha-lider").close();
  $("#fl-titulo").textContent = l.nombre;
  $("#fl-total").innerHTML = [detalle(salio).length && `Despachado en total: ${juntar(detalle(salio))}.`, detalle(falta).length && `Planificado: ${juntar(detalle(falta))}.`].filter(Boolean).join("<br>") || "Nada destinado todavía.";
  $("#fl-nota").textContent = l.casa ? "Toca a una persona para cambiarla." : "Toca una zona para cambiarla.";
  poner("#fl-zonas", l.casa ? l.zonas.flatMap(g => g.gente).map(p => `<li><button type="button" class="persona" data-cambiar="${esc(p.id)}"><span>${esc(p.nombre)}${renglones([p.nota, p.telefono].map(esc))}</span><span class="toca">${detalle(p).map(x => `<span>${x}</span>`).join("")}</span>${icono("ir")}</button></li>`).join("") : l.zonas.map(filaZona).join(""));
}
function abrirLider(clave) {
  liderAbierto = clave; $("#ficha-lider").showModal(); pintarLider(vista().grupos);
  $("#fl-titulo").focus({ preventScroll: true });
}
$("#ficha-lider").addEventListener("click", e => { if (e.target === e.currentTarget) e.currentTarget.close(); }); // al tocar afuera
// Lo que hay que mirar de una zona: no tiene líder, o su lista pide más de lo que se le destinó.
const porRevisar = g => !g.casa && (!g.lider || TIPOS.some(t => g.pide[t] > g.plan[t]));
// Para cambiarla, cada zona dice su líder y lo que se le destinó; si la lista pide otra cosa, avisa lo que falta o lo que está sin repartir.
function filaZona(g) {
  const pideMas = loQueFalta(g.pide, g.plan), sobra = loQueFalta(g.plan, g.pide), cantidades = detalle(g.plan);
  const avisos = [pideMas && `La lista pide de más: ${pideMas}`, sobra && `Sin repartir: ${sobra}`].filter(Boolean);
  const estado = g.planificada ? `<span class="parcial">Planificada</span>` : `<span class="ya">Despachada</span>`;
  return `<li><button type="button" class="persona" data-editar-zona="${esc(g.clave)}"><span>${esc(g.zona)}${renglones([g.lider ? `Líder: ${esc(g.lider)}` : `<span class="parcial">Sin líder</span>`, esc(quienes(g)), estado])}${g.entregas.length ? `<small>Recibieron ${num(g.listos)} de ${num(g.gente.length)}</small>` : ""}${avisos.map(a => `<small class="${pideMas ? "corta" : ""}">${a}</small>`).join("")}</span><span class="toca">${(cantidades.length ? cantidades : ["Nada destinado"]).map(x => `<span>${x}</span>`).join("")}</span>${icono("ir")}</button></li>`;
}
function pintarLista(datos, grupos) {
  let { gente } = datos;
  const salieron = grupos.filter(g => !g.planificada), plan = grupos.filter(g => g.planificada);
  poner("#lideres-despacho", salieron.length ? tablaCantidades(filasLider(salieron, { tocar: true }), [["Total despachado", datos.despachado]]) : `<p class="vacio">${grupos.length ? "Todavía no se ha despachado nada." : "Todavía no hay zonas. Crea la primera, con su líder y lo que se le destinó."}</p>`);
  $("#lideres-plan-bloque").hidden = !plan.length;
  poner("#lideres-plan", plan.length ? tablaCantidades(filasLider(plan, { tocar: true }), [["Total planificado", datos.planificado]]) + plan.filter(g => detalle(g.plan).length).map(g => `<button type="button" class="claro despachar" data-despachar="${esc(g.clave)}">Despachar ${esc(g.zona)}</button>`).join("") : "");
  $("#con-personas").hidden = !gente.length; $("#sin-personas").hidden = gente.length > 0;
  pintarFiltro("lista", grupos.filter(g => g.gente.length));
  gente = gente.filter(enFiltro("lista"));
  const escrito = limpio($("#buscar-lista").value), halladas = (escrito ? buscarGente(gente, escrito, p => `${textoPersona(p)} ${p.zona} ${repartio(p)}`).map(x => x.p) : gente).filter(ESTADOS[filtro.estado][1]);
  $("#chips-estado").innerHTML = Object.entries(ESTADOS).map(([clave, [texto, va]]) => chip("estado", clave, `${texto} (${num(gente.filter(va).length)})`)).join("");
  $("#lista-nota").textContent = cuantas(halladas.length, "persona", "personas");
  $("#lista-personas").innerHTML = !halladas.length ? `<p class="vacio">${escrito ? "Nadie coincide con esa búsqueda." : filtro.estado === "faltan" ? "No falta nadie por recibir de lo despachado." : filtro.estado === "plan" ? "No hay nada planificado sin despachar." : filtro.estado === "parcial" ? "Nadie ha recibido parcial." : "Todavía nadie ha recibido."}</p>`
    : tabla(["Nombre", "Zona"], halladas.slice(0, TOPE_FILAS).map(p => `<tr><td class="nombre">${esc(p.nombre)}${renglones([p.nota, p.telefono].map(esc))}${esPlan(p) ? `<small class="parcial">Planificada</small>` : p.recibidas.length ? `<small class="${p.listo ? "ya" : "parcial"}">${p.listo ? "Recibió completo" : `Recibió parcial, falta: ${juntar(detalle(p.falta))}`}</small>` : ""}</td><td class="zona">${esc(p.zona)}${renglones([esc(repartio(p))])}</td>${cantidadesFila(p)}
      <td class="accion"><button type="button" data-cambiar="${esc(p.id)}" aria-label="Cambiar a ${esc(p.nombre)}">Cambiar</button></td></tr>`));
}
// De lo que llegó, cuánto se despachó, cuánto queda y cuánto está planificado. Lo recibido va aparte, en Reportes.
function pintarInventario(datos, grupos) {
  const { contado, entro, planificado, despachado, queda } = datos;
  $("#despacho").innerHTML = tablaDespacho(datos); $("#plan").innerHTML = tablaPlan(datos);
  $("#plan-titulo").hidden = !$("#plan").innerHTML;
  const corto = texto => `<p class="corto">${icono("ojo")}${texto}</p>`;
  const extra = t => `<p class="nota">Planificado: ${num(planificado[t])}</p>`
    + (queda[t] < 0 ? corto(`Se ${queda[t] === -1 ? "despachó" : "despacharon"} ${num(-queda[t])} más de lo que llegó.`) : planificado[t] > queda[t] ? corto(`Lo planificado pide ${num(planificado[t] - queda[t])} más de lo que queda.`) : "");
  $("#inventario-botones").hidden = !contado;
  $("#inventario-tabla").innerHTML = contado
    ? `<ul class="queda">${TIPOS.map(t => `<li><div class="cabeza"><h2>${PRODUCTOS[t].nombre}</h2><p class="nota">${entro[t] === 1 ? "Llegó" : "Llegaron"} ${num(entro[t])}</p></div><dl><div><dt>Despachado</dt><dd>${num(despachado[t])}</dd></div><div><dt>Queda</dt><dd${queda[t] < 0 ? ` class="menos"` : ""}>${num(queda[t])}</dd></div></dl>${extra(t)}</li>`).join("")}</ul>`
    : `<p class="vacio">Pon cuánto llegó de cada cosa. La app resta lo que se despacha en las listas y te dice cuánto queda.<button class="boton" type="button" data-inventario="suma">Poner lo que llegó</button></p>`;
}
// Lo despachado y lo planificado van juntos; lo recibido, en su propia parte, porque no es lo mismo.
function pintarReporte(datos, grupos) {
  const { gente, despachado } = datos, salieron = grupos.filter(g => !g.planificada), n = gente.filter(p => !esPlan(p) && !esCasa(p)).length, casa = gente.some(esCasa);
  $("#exportar").disabled = $("#imprimir").disabled = !grupos.length;
  $("#reporte-nota").textContent = !salieron.length ? "Todavía no se ha despachado nada." : `Despachado${n ? ` a ${dePersonas(n)}${casa ? ", más lo entregado por FAUSTO RUIZ" : ""}` : casa ? " por FAUSTO RUIZ" : ""}: ${juntar(detalle(despachado)) || "nada"}.`;
  $("#despachado-bloque").hidden = $("#recibido-bloque").hidden = !salieron.length;
  $("#reporte-despacho").innerHTML = salieron.length ? tablaDespacho(datos, { personas: true }) : "";
  $("#reporte-plan").innerHTML = tablaPlan(datos, { personas: true }); $("#plan-bloque").hidden = !$("#reporte-plan").innerHTML;
  $("#reporte").innerHTML = datos.entregas.length ? tablaRecibido(datos, salieron.filter(g => !g.casa)) : `<p class="vacio">Todavía no se ha confirmado que nadie haya recibido.</p>`;
}
// Persona por persona, lo despachado o lo planificado; lo que se dio fuera de la lista va con su zona.
function personasDe({ gente, grupos }, planificadas) {
  const enLista = new Set(gente.map(p => p.id));
  return grupos.filter(g => g.planificada === planificadas).flatMap(g => [...g.gente.map(p => ({ zona: g.zona, nombre: p.nombre, nota: p.nota, reparte: g.lider, telefono: p.telefono, cantidades: p.despachado })),
    ...g.entregas.filter(e => !enLista.has(e.persona_id)).reverse().map(e => ({ zona: g.zona, nombre: e.nombre, nota: "", reparte: g.lider, telefono: "", cantidades: e }))]);
}
// Quién confirmó que recibió, cuánto y si fue parcial o completo.
function recibidosDe({ gente, grupos }) {
  const enLista = new Set(gente.map(p => p.id));
  return grupos.flatMap(g => [...g.gente.filter(p => p.recibidas.length).map(p => ({ zona: g.zona, nombre: p.nombre, reparte: g.lider, cantidades: p.dado, recibido: estadoDe(p) })),
    ...g.entregas.filter(e => !enLista.has(e.persona_id)).map(e => ({ zona: g.zona, nombre: e.nombre, reparte: g.lider, cantidades: e, recibido: "Fuera de la lista" }))]);
}
// Las listas con nombres: se arman solas al imprimir o guardar en PDF.
function armarInforme() {
  const datos = vista(), parte = (titulo, lista, columnas) => !lista.length ? "" : `<h2>${titulo}</h2><table><thead><tr>${columnas.map(([c]) => `<th>${c}</th>`).join("")}${TIPOS.map(t => `<th class="n">${PRODUCTOS[t].nombre}</th>`).join("")}</tr></thead>
    <tbody>${lista.map(p => `<tr>${columnas.map(([, f]) => `<td>${esc(f(p))}</td>`).join("")}${TIPOS.map(t => `<td class="n">${num(p.cantidades[t])}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
  const comunes = [["Nombre", p => p.nota ? `${p.nombre} (${p.nota})` : p.nombre], ["Zona", p => p.zona], ["Líder", p => p.reparte]];
  $("#informe-fecha").textContent = new Date().toLocaleString("es-DO", { dateStyle: "long", timeStyle: "short" });
  $("#informe").innerHTML = parte("Despachado a cada persona", personasDe(datos, false), comunes) + parte("Planificado para cada persona", personasDe(datos, true), comunes);
  $("#informe-recibido").innerHTML = parte("Recibido por persona", recibidosDe(datos), [["Nombre", p => p.nombre], ["Zona", p => p.zona], ["Estado", p => p.recibido]]);
}

/* ---------- Ficha: corregir una entrega o cambiar la lista ---------- */

// Las cantidades con sus botones de menos y más: en la ficha («p»), en el Registro («d») y en la zona («z»).
for (const [caja, letra, alCambiar] of [["#productos", "p", () => { $("#e-cantidad").hidden = true; }], ["#dar-productos", "d", () => { $("#e-dar").hidden = true; pintarResultado(); }], ["#zona-productos", "z", () => { $("#e-fz").hidden = true; }]]) {
  const c = $(caja);
  c.innerHTML = TIPOS.map(t => `<div class="campo"><label for="${letra}-${t}">${PRODUCTOS[t].nombre}</label><div class="paso">
  <button type="button" data-paso="-1" aria-label="Quitar 1 a ${t}">${icono("menos")}</button><input id="${letra}-${t}" inputmode="numeric" autocomplete="off" maxlength="5" value="0"><button type="button" data-paso="1" aria-label="Sumar 1 a ${t}">${icono("mas")}</button></div></div>`).join("");
  c.addEventListener("click", e => {
    const b = e.target.closest("[data-paso]");
    if (!b) return;
    const campo = $("input", b.parentElement);
    ponerCantidad(campo, Number(campo.value) + Number(b.dataset.paso));
    alCambiar();
  });
  c.addEventListener("input", e => { e.target.value = e.target.value.replace(/\D/g, ""); if (e.target.value) ponerCantidad(e.target, Number(e.target.value)); alCambiar(); });
  c.addEventListener("focusin", e => { if (e.target.matches("input")) e.target.select(); });
  c.addEventListener("focusout", e => { if (e.target.matches("input")) ponerCantidad(e.target, Number(e.target.value)); });
}
function ponerCantidad(campo, n) {
  n = Math.min(10000, Math.max(0, n));
  campo.value = n;
  campo.parentElement.classList.toggle("con", n > 0);
  $("[data-paso='-1']", campo.parentElement).disabled = n === 0;
}
const repartidoresDe = ({ gente, grupos }) => [...new Map([...grupos.map(g => g.lider), ...gente.map(p => p.reparte)].filter(Boolean).map(r => [igualar(r), r])).values()].sort((x, y) => x.localeCompare(y, "es"));
// Los repartidores registrados y los líderes que ya están puestos, sin repetir.
const opcionesLider = () => { const { gente, grupos } = vista(); return [...new Map([...repartidores, ...repartidoresDe({ gente, grupos })].map(r => [igualar(r), r])).values()]; };
const partesDe = lider => lider.split(/\s*,\s*|\s+y\s+/i).filter(Boolean);
const liderDe = zona => vista().grupos.find(g => g.clave === igualar(zona))?.lider || "";
const notaLider = zona => esCasa({ zona }) ? "No lleva zona ni líder." : liderDe(zona) && `Le toca a ${liderDe(zona)}, líder de esa zona.`;
function pintarZonas(nuevas) {
  if (zonas && zonas.join("\n") === nuevas.join("\n")) return;
  const s = $("#zona"), antes = s.value;
  zonas = nuevas;
  s.innerHTML = `<option value="">Elige la zona</option>${zonas.map(z => `<option value="${esc(z)}">${esc(z)}</option>`).join("")}${yo.perfil !== "encargado" || zonas.some(z => esCasa({ zona: z })) ? "" : `<option>${CASA}</option>`}<option value="${OTRA_ZONA}">Escribir otra zona…</option>`;
  s.value = [...s.options].some(o => o.value === antes) ? antes : "";
  verZonaNueva();
}
function verZonaNueva() {
  const hay = zonas.length > 0;
  $("#zona").hidden = !hay;
  $("#zona-nueva").hidden = hay && $("#zona").value !== OTRA_ZONA;
  $("#zona-etiqueta").htmlFor = hay ? "zona" : "zona-nueva";
}
// A la persona le toca el líder de su zona.
function verReparte() {
  const nota = $("#extras").hidden ? "" : notaLider(leerZona());
  $("#nota-reparte").textContent = nota; $("#nota-reparte").hidden = !nota;
}
const buscarZona = t => zonas.find(z => igualar(z) === igualar(t));
function leerZona() {
  if ($("#zona-nueva").hidden) return $("#zona").value;
  const escrita = limpio($("#zona-nueva").value);
  return buscarZona(escrita) || escrita;
}
function error(campo, hay) {
  $("#e-" + campo).hidden = !hay;
  for (const c of { nombre: ["#nombre"], zona: ["#zona", "#zona-nueva"] }[campo] || []) hay ? $(c).setAttribute("aria-invalid", "true") : $(c).removeAttribute("aria-invalid");
}
$("#zona").addEventListener("change", () => { verZonaNueva(); verReparte(); error("zona", false); if (!$("#zona-nueva").hidden) $("#zona-nueva").focus(); });
$("#nombre").addEventListener("input", () => error("nombre", false));
$("#zona-nueva").addEventListener("input", () => { error("zona", false); verReparte(); });

// tipo: «nueva» para entregarle a quien no está en la lista, «corregir» una entrega, «persona» para cambiar la lista e «inventario» (suma: lo que llegó; si no, lo que queda sin despachar).
function abrir(nuevo) {
  modo = nuevo; abiertaA = Date.now();
  const { tipo, persona, entrega, suma, primera, queda } = modo, contando = tipo === "inventario", escribe = !contando && !entrega?.persona_id;

  $("#ficha-titulo").textContent = { nueva: "Registrar despacho", corregir: "Corregir lo recibido", persona: persona ? "Cambiar en la lista" : "Agregar a la lista", inventario: primera ? "¿Cuánto llegó en total?" : suma ? "¿Cuánto más llegó?" : "¿Cuánto te queda ahora?" }[tipo];
  const linea = tipo === "corregir" ? [!escribe && entrega.nombre, !escribe && entrega.zona, cuando(entrega.creado)] : tipo === "nueva" ? ["Esta persona no está en la lista."] : contando ? [primera ? "Todo lo que recibiste, contando lo que ya se despachó." : suma ? "Se suma a lo que ya había llegado." : "Cuenta solo lo que no se ha despachado."] : [];
  $("#ficha-detalle").innerHTML = linea.filter(Boolean).map(esc).join("<br>");
  $("#ficha-detalle").hidden = !linea.length;

  $("#datos").hidden = !escribe; $("#extras").hidden = tipo !== "persona";
  if (escribe) {
    const zona = (entrega || persona)?.zona || (tipo === "nueva" && zonaPuesta) || (zonas.length === 1 ? zonas[0] : "");
    $("#nombre").value = (entrega || persona || modo).nombre || "";
    $("#telefono").value = persona?.telefono || ""; $("#nota").value = persona?.nota || "";
    $("#zona").value = buscarZona(zona) || ""; $("#zona-nueva").value = "";
    verZonaNueva(); verReparte();
  }
  for (const t of TIPOS) ponerCantidad($("#p-" + t), (contando && !suma ? queda : entrega || persona)?.[t] || 0);
  for (const c of ["nombre", "zona", "cantidad"]) error(c, false);
  $("#registrar").textContent = { persona: "Guardar", corregir: "Guardar cambios", inventario: suma && !primera ? "Sumar al inventario" : "Guardar" }[tipo] || "Confirmar despacho";
  const quitable = { corregir: "Quitar lo recibido", persona: persona && "Quitar de la lista" }[tipo];
  $("#edicion").innerHTML = quitable ? `<button class="claro rojo" type="button" data-quitar>${quitable}</button>` : "";
  $("#edicion").hidden = !quitable;
  if (!$("#ficha").open) $("#ficha").showModal();
  (tipo === "persona" && !persona ? $("#nombre") : $("#ficha-titulo")).focus({ preventScroll: true });
}
// El aviso de cierre del navegador llega tarde: «modo» se limpia al momento para que pintar() no reabra la ficha.
function cerrarFicha() { modo = null; $("#ficha").close(); }
$("#ficha").addEventListener("close", () => { if (!$("#ficha").open) modo = null; });
$("#ficha").addEventListener("click", e => { if (e.target === $("#ficha")) cerrarFicha(); });
$("#forma").addEventListener("submit", e => {
  e.preventDefault();
  if (!modo || Date.now() - abiertaA < 400) return; // segundo toque de un doble toque
  const cantidades = porTipo(t => Number($("#p-" + t).value)), sinCantidad = TIPOS.every(t => !cantidades[t]);
  if (modo.tipo === "inventario") return guardarInventario(cantidades, sinCantidad);
  const { tipo, persona, entrega } = modo, escribe = !$("#datos").hidden, quien = entrega || persona;
  const nombre = escribe ? limpio($("#nombre").value) : quien.nombre, zona = escribe ? leerZona() : quien.zona;
  error("nombre", !nombre); error("zona", !zona); error("cantidad", sinCantidad);
  if (!nombre) return $("#nombre").focus();
  if (!zona) return ($("#zona-nueva").hidden ? $("#zona") : $("#zona-nueva")).focus();
  if (sinCantidad) return;
  cerrarFicha();
  const dicho = `${nombre}: ${juntar(detalle(cantidades))}`;
  if (tipo === "persona") {
    const orden = persona?.orden ?? vista().gente.reduce((a, p) => Math.max(a, p.orden), 0) + 1;
    encolar("/api/personas", { personas: [{ id: persona?.id || crypto.randomUUID(), orden, nombre, zona, reparte: liderDe(zona) || (persona && igualar(persona.zona) === igualar(zona) ? persona.reparte : "") || "", nota: limpio($("#nota").value), telefono: limpio($("#telefono").value), ...cantidades }] });
    avisar(`En la lista, ${dicho}`);
  } else if (tipo === "corregir") {
    encolar("/api/corregir", { id: entrega.id, nombre, zona, ...cantidades });
    avisar(`Corregido, ${dicho}`);
  } else entregar({ nombre, zona }, cantidades);
});
$("#dar").addEventListener("submit", e => {
  e.preventDefault();
  const persona = dando && vista().gente.find(p => p.id === dando.id), cantidades = porTipo(t => Number($("#d-" + t).value)), nada = TIPOS.every(t => !cantidades[t]);
  if (!persona || Date.now() - abiertaA < 400) return; // la espera evita confirmar con un doble toque
  $("#e-dar").hidden = !nada;
  if (!nada) entregar(persona, cantidades);
});
function entregar({ id: persona_id = null, nombre, zona, falta }, cantidades) {
  const id = crypto.randomUUID(), resta = falta && loQueFalta(falta, cantidades);
  ultima = { id, dicho: `${nombre}: ${juntar(detalle(cantidades))}${falta ? resta ? `. Parcial, le falta: ${resta}` : ". Completo" : ""}` };
  elegida = null; $("#quien").value = "";
  encolar("/api/entrega", { id, persona_id, nombre, zona, ...cantidades, creado: new Date().toISOString(), usuario_id: yo.id, usuario: yo.nombre });
  scrollTo(0, 0);
  if (!matchMedia("(pointer:coarse)").matches) $("#quien").focus({ preventScroll: true }); // en el teléfono el teclado taparía los nombres
}
// Se guarda la diferencia con lo que decía la app al abrir: si otro teléfono entrega mientras tanto, también cuenta.
function guardarInventario(cantidades, sinCantidad) {
  const { suma, queda } = modo, cambio = porTipo(t => cantidades[t] - (suma ? 0 : queda[t]));
  if (sinCantidad && (suma || !vista().contado)) return error("cantidad", true);
  cerrarFicha();
  if (TIPOS.some(t => cambio[t])) encolar("/api/inventario", { id: crypto.randomUUID(), ...cambio });
  avisar("Inventario guardado");
}
function quitar(boton) {
  if (!boton.dataset.seguro) { boton.dataset.seguro = Date.now(); boton.textContent = "Sí, quitar"; return; }
  if (Date.now() - boton.dataset.seguro < 400) return;
  const { tipo, persona, entrega } = modo;
  cerrarFicha();
  if (tipo === "persona") { encolar("/api/quitar-persona", { id: persona.id }); avisar(`${persona.nombre} ya no está en la lista`); }
  else { encolar("/api/quitar", { id: entrega.id }); avisar(`Se quitó lo recibido por ${entrega.nombre}`); }
}

/* ---------- Zonas: su líder y lo que se le destinó ---------- */

let fichaZona = null;
// Al despachar queda fijo lo que salió: lo que se agregue después a la lista se avisa aparte.
function despachar(clave, si = true) {
  const g = vista().grupos.find(x => x.clave === clave);
  if (!g) return;
  encolar("/api/zona", { id: g.id || crypto.randomUUID(), antes: g.zona, nombre: g.zona, lider: g.lider, ...g.plan, despachada: si });
  avisar(si ? `${g.zona}: despachada` : `${g.zona} vuelve a planificada`);
}
function abrirZona(g) {
  fichaZona = { id: g?.id || crypto.randomUUID(), clave: g?.clave, antes: g?.zona || "", lideres: partesDe(g?.lider || "") }; abiertaA = Date.now();
  $("#fz-titulo").textContent = g ? g.zona : "Crear zona";
  $("#fz-nombre").value = g?.zona || ""; $("#fz-otro").value = ""; pintarLideres();
  for (const t of TIPOS) ponerCantidad($("#z-" + t), g?.plan[t] || 0);
  $("#fz-nota").textContent = g?.gente.length ? `Su lista pide ${juntar(detalle(g.pide)) || "nada todavía"}.` : "Lo que se va a mandar a esta zona.";
  $("#e-fz").hidden = true;
  $("#fz-edicion").innerHTML = g?.despachada && !g.entregas.length ? `<button class="claro" type="button" data-planificar>Volver a planificada</button>` : g?.id && !g.gente.length && !g.entregas.length ? `<button class="claro rojo" type="button" data-quitar-zona>Quitar zona</button>` : "";
  $("#fz-edicion").hidden = !$("#fz-edicion").innerHTML;
  $("#ficha-zona").showModal();
  (g ? $("#fz-titulo") : $("#fz-nombre")).focus({ preventScroll: true });
}
$("#forma-zona").addEventListener("submit", e => {
  e.preventDefault();
  if (!fichaZona || Date.now() - abiertaA < 400) return;
  const nombre = limpio($("#fz-nombre").value), clave = igualar(nombre), repetida = vista().grupos.some(g => g.clave === clave && g.clave !== fichaZona.clave);
  $("#e-fz").textContent = !clave ? "Escribe el nombre de la zona." : repetida ? `Ya hay una zona llamada ${nombre}.` : "";
  $("#e-fz").hidden = !$("#e-fz").textContent;
  if (!$("#e-fz").hidden) return $("#fz-nombre").focus();
  encolar("/api/zona", { id: fichaZona.id, antes: fichaZona.antes, nombre, lider: juntar(fichaZona.lideres), ...porTipo(t => Number($("#z-" + t).value)) });
  $("#ficha-zona").close(); avisar(`Zona guardada: ${nombre}`);
});
$("#fz-nombre").addEventListener("input", () => { $("#e-fz").hidden = true; });
function pintarLideres() {
  const puestos = new Set(fichaZona.lideres.map(igualar)), todos = [...new Map([...repartidores, ...vista().grupos.flatMap(g => partesDe(g.lider)), ...fichaZona.lideres].map(r => [igualar(r), r])).values()];
  $("#fz-lideres").innerHTML = todos.map(r => `<button type="button" data-lider="${esc(r)}" aria-pressed="${puestos.has(igualar(r))}">${esc(r)}</button>`).join("");
}
function ponerLiderZona(nombre) {
  const ya = fichaZona.lideres.some(l => igualar(l) === igualar(nombre));
  fichaZona.lideres = ya ? fichaZona.lideres.filter(l => igualar(l) !== igualar(nombre)) : [...fichaZona.lideres, nombre];
  pintarLideres();
}
// Pone un repartidor nuevo sin salir de la zona y lo deja escogido.
async function otroRepartidor(boton) {
  const nombre = limpio($("#fz-otro").value), e = $("#e-fz"), ya = repartidores.find(r => igualar(r) === igualar(nombre));
  if (!nombre) return $("#fz-otro").focus();
  boton.disabled = true; e.hidden = true;
  try {
    if (!ya) { tomar(await pedir("/api/repartidor", { id: crypto.randomUUID(), nombre })); }
    if (!fichaZona.lideres.some(l => igualar(l) === igualar(nombre))) ponerLiderZona(ya || nombre);
    $("#fz-otro").value = "";
  } catch (x) { if (x.codigo === 401) return olvidar(); if (!x.vieja) { e.textContent = x.codigo ? x.message : "Sin conexión. Intenta otra vez."; e.hidden = false; } }
  finally { boton.disabled = false; }
}
$("#fz-otro").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); otroRepartidor($("[data-otro-repartidor]")); } });

/* ---------- Pegar una lista ---------- */

let leida = { personas: [], avisos: [] };
const zonasLeidas = () => new Set(leida.personas.map(p => igualar(p.zona)).filter(Boolean)).size;
function revisarLista() {
  leida = leerLista($("#texto-lista").value);
  const { personas, avisos } = leida, varias = zonasLeidas() > 1, unica = personas.find(p => p.zona)?.zona;
  if (!varias && unica) $("#zona-lista").value = unica;
  ponerLider();
  $("#campo-zona-lista").hidden = !personas.length || (varias && personas.every(p => p.zona));
  $("#revision").innerHTML = (personas.length ? `<p><strong>${dePersonas(personas.length)}:</strong> ${juntar(detalle(sumar(personas))) || "sin cantidades"}</p>` : "")
    + (avisos.length ? `<ul class="avisos">${avisos.map(a => `<li>${esc(a)}</li>`).join("")}</ul>` : "")
    + (personas.length ? `<ul class="prevista" tabindex="0" aria-label="Personas leídas">${personas.slice(0, TOPE_FILAS).map(p => `<li><span>${esc(p.nombre)}${renglones([varias ? p.zona : "", p.nota, p.telefono].map(esc))}</span><b>${juntar(detalle(p)) || "Sin cantidad"}</b></li>`).join("")}</ul>` : "");
  $("#guardar-lista").disabled = !personas.length;
  $("#guardar-lista").textContent = personas.length ? `Guardar ${dePersonas(personas.length)}` : "Guardar";
}
function ponerLider() { const nota = notaLider($("#zona-lista").value); $("#campo-reparte-lista").hidden = Boolean(nota); $("#nota-lider").hidden = !nota; $("#nota-lider").textContent = nota; }
$("#texto-lista").addEventListener("input", revisarLista);
$("#zona-lista").addEventListener("input", ponerLider);
$("#forma-lista").addEventListener("submit", e => {
  e.preventDefault();
  if (!leida.personas.length) return;
  const escrita = limpio($("#zona-lista").value) || SIN_ZONA, reparte = esCasa({ zona: escrita }) ? "" : liderDe(escrita) || $("#reparte-lista").value, varias = zonasLeidas() > 1;
  const personas = leida.personas.map(p => { const zona = (varias && p.zona) || escrita; return { ...p, reparte, zona: buscarZona(zona) || zona }; });
  // Quien ya estaba (mismo nombre, zona y repartidor) se actualiza en vez de repetirse.
  const { gente } = vista(), previas = new Map(), clave = p => `${igualar(p.nombre)}|${igualar(p.zona)}|${igualar(p.reparte || "")}`;
  for (const p of gente) previas.set(clave(p), [...(previas.get(clave(p)) || []), p]);
  let orden = gente.reduce((a, p) => Math.max(a, p.orden), 0);
  const lista = personas.map(p => {
    const antes = previas.get(clave(p))?.shift();
    return { ...p, id: antes?.id || crypto.randomUUID(), orden: antes?.orden ?? ++orden, nota: p.nota || antes?.nota || "", telefono: p.telefono || antes?.telefono || "" };
  });
  $("#pegar").close(); $("#texto-lista").value = $("#zona-lista").value = $("#reparte-lista").value = ""; revisarLista();
  encolar("/api/personas", { personas: lista });
  avisar(`Lista guardada: ${dePersonas(lista.length)}`);
});

/* ---------- Usuarios: quién entró, crear, cambiar y salir ---------- */

let esperan = 0; // cuántos se registraron y falta aceptar
function ponerEsperan(n) {
  if (n > esperan) avisar(cuenta(n, "persona espera que la aceptes", "personas esperan que las aceptes"));
  esperan = n;
  $("#yo").dataset.n = n || "";
  $("#cuenta-esperan").textContent = n ? `Usuarios (${num(n)} por aceptar)` : "Usuarios";
  if (seccion === "usuarios") cargarUsuarios();
}
let creando = false;
function modoEntrar(crear, primero = false) {
  creando = crear;
  $("#entrar-titulo").textContent = crear ? "Crea tu usuario" : "Registro de despacho";
  $("#entrar-nota").textContent = primero ? "Eres la primera persona: quedas como administrador y ves todo. La clave lleva 6 caracteres o más." : "Escoge una clave que recuerdes, de 6 caracteres o más.";
  $("#entrar-nota").hidden = !crear;
  $("#clave-etiqueta").textContent = crear ? "Inventa tu clave" : "Tu clave"; $("#clave").autocomplete = crear ? "new-password" : "current-password";
  $("#entrar-boton").textContent = crear ? "Crear mi usuario" : "Entrar"; $("#entrar-cambio").textContent = crear ? "Ya tengo usuario" : "Crear mi usuario";
  $("#e-clave").hidden = true;
}
let usuarios = null, avisoUsuarios = "", fichaUsuario = null;
function ponerCuenta() {
  document.body.dataset.perfil = yo.perfil;
  $("#yo").innerHTML = `<b aria-hidden="true">${esc(yo.nombre[0].toUpperCase())}</b><span>${esc(yo.nombre)}</span>`;
  $("#yo").setAttribute("aria-label", `Tu cuenta: ${yo.nombre}`); $("#yo").hidden = false;
  $("#cuenta-nombre").textContent = yo.nombre; $("#cuenta-perfil").textContent = PERFILES[yo.perfil];
  $("#ir-usuarios").hidden = yo.perfil !== "encargado";
  irASeccion();
}
// Al salir no queda nada del usuario anterior en la pantalla ni en la memoria; lo que falte por enviar, sí.
function olvidar() {
  turno++; yo = usuarios = ultima = elegida = null; servidor = vacio(); cargado = false; conectado = null; dando = null; zonaElegida = "";
  try { localStorage.removeItem("zona"); } catch { /* sin memoria local */ }
  document.querySelectorAll("dialog[open]").forEach(d => d.close());
  esperan = 0; $("#yo").dataset.n = ""; $("#cuenta-esperan").textContent = "Usuarios"; modoEntrar(false);
  document.querySelectorAll("main input").forEach(i => { i.value = ""; });
  mostrar("entrar");
}
async function salir() {
  const e = $("#e-salir");
  e.hidden = true;
  if (cola.length && yo) e.textContent = `Falta enviar ${cuenta(cola.length, "cambio", "cambios")}. Espera a tener señal y vuelve a tocar Salir.`;
  else try { await pedir("/api/salir", {}); return olvidar(); } catch { e.textContent = "Sin conexión. Intenta otra vez."; }
  e.hidden = false;
}
async function cargarUsuarios() {
  try { tomar(await pedir("/api/usuarios")); avisoUsuarios = ""; }
  catch (e) {
    if (e.vieja) return;
    if (e.codigo === 401) return olvidar();
    avisoUsuarios = e.codigo ? e.message : "Sin conexión. Abre esta parte cuando vuelva la señal.";
  }
  pintar();
}
const zonasDe = nombre => juntar(vista().grupos.filter(g => partesDe(g.lider).some(l => igualar(l) === igualar(nombre))).map(g => g.zona));
function pintarUsuarios() {
  $("#usuarios-nota").textContent = avisoUsuarios || (usuarios ? "" : "Cargando…");
  $("#usuarios-nota").hidden = !$("#usuarios-nota").textContent;
  $("#usuarios-lista").innerHTML = !usuarios ? "" : usuarios.map(u => `<li class="fila-usuario"><button type="button" class="persona" data-usuario="${esc(u.id)}"><span>${esc(u.nombre)}${renglones(!u.aceptado ? ["Quiere entrar"] : [...(u.perfil === "encargado" ? ["Administrador"] : ["Repartidor", esc(zonasDe(u.nombre) || "Sin zona")]), u.con_clave ? cuenta(u.entregas, "despacho registrado", "despachos registrados") : "Todavía no ha creado su clave"])}</span>${u.aceptado ? icono("ir") : ""}</button>${u.aceptado ? "" : `<button type="button" class="aceptar" data-aceptar="${esc(u.id)}" aria-label="Aceptar a ${esc(u.nombre)}">Aceptar</button>`}</li>`).join("");
}
function abrirUsuario(u) {
  fichaUsuario = u || { id: crypto.randomUUID(), nuevo: true }; // sin usuario: agregar un repartidor por su nombre
  const aceptando = u && !u.aceptado, faltan = u?.con_clave && u.perfil === "entrega" ? sinClave() : [];
  $("#u-perfil").hidden = $("#u-campo-clave").hidden = !u || aceptando; $("#u-campo-nombre").hidden = Boolean(aceptando);
  $("#u-campo-como").hidden = !faltan.length;
  $("#u-como").innerHTML = `<option value="">${aceptando ? "Es alguien nuevo" : "Sigue como está"}</option>${faltan.map(x => `<option value="${esc(x.id)}">Es ${esc(x.nombre)}${zonasDe(x.nombre) ? ` (${esc(zonasDe(x.nombre))})` : ""}</option>`).join("")}`;
  u ||= { nombre: "", perfil: "entrega" };
  $("#usuario-titulo").textContent = u.nombre || "Agregar repartidor"; $("#u-nombre").value = u.nombre; $("#u-clave").value = "";
  $(`[name=perfil][value="${u.perfil}"]`).checked = true;
  $("#u-clave-etiqueta").textContent = "Clave nueva, si la olvidó";
  $("#u-clave-nota").textContent = "Déjala vacía para que siga la misma.";
  $("#guardar-usuario").textContent = !u.id ? "Agregar repartidor" : u.aceptado ? "Guardar" : "Aceptar";
  $("#usuario-edicion").innerHTML = u.id && u.id !== yo.id ? `<button class="claro rojo" type="button" data-quitar-usuario>Quitar usuario</button>` : "";
  $("#usuario-edicion").hidden = !$("#usuario-edicion").innerHTML;
  $("#e-usuario").hidden = true;
  $("#ficha-usuario").showModal();
  (u.id ? $("#usuario-titulo") : $("#u-nombre")).focus({ preventScroll: true });
}
// Los usuarios no esperan en cola como las entregas: se guardan al momento o se avisa.
async function mandarUsuario(ruta, cuerpo) {
  const boton = $("#guardar-usuario"), e = $("#e-usuario");
  if (boton.disabled) return false;
  boton.disabled = true; e.hidden = true;
  try { tomar(await pedir(ruta, cuerpo)); pintar(); return true; }
  catch (x) {
    if (x.codigo === 401) olvidar();
    else if (!x.vieja) { e.textContent = x.codigo ? x.message : "Sin conexión. Intenta otra vez."; e.hidden = false; }
    return false;
  } finally { boton.disabled = false; }
}
$("#forma-usuario").addEventListener("submit", async e => {
  e.preventDefault();
  const nombre = limpio($("#u-nombre").value), clave = $("#u-clave").value.trim(), perfil = $("[name=perfil]:checked").value;
  if (!await (fichaUsuario.nuevo ? mandarUsuario("/api/repartidor", { id: fichaUsuario.id, nombre }) : !fichaUsuario.aceptado || $("#u-como").value ? mandarUsuario("/api/aceptar-usuario", { id: fichaUsuario.id, como: $("#u-como").value || undefined }) : mandarUsuario("/api/usuario", { id: fichaUsuario.id, nombre, perfil, clave }))) return;
  $("#ficha-usuario").close();
  avisar($("#u-como").value ? `${nombre} quedó como ${usuarios.find(u => u.id === fichaUsuario.id)?.nombre}` : `Guardado: ${nombre}`);
});
const porCompartir = () => Boolean(navigator.share) && matchMedia("(pointer:coarse)").matches; // en el teléfono abre WhatsApp y los demás
async function mandarEnlace() {
  const text = `Registro de despacho: entra aquí y crea tu usuario\n${location.origin}`;
  try { if (porCompartir()) await navigator.share({ text }); else { await navigator.clipboard.writeText(text); avisar("Enlace copiado. Pégalo en WhatsApp."); } }
  catch (e) { if (e.name !== "AbortError") avisar(`Mándales esto: ${location.origin}`); }
}
// La lista de usuarios trae también quiénes se pueden poner de líder.
function tomar(d) { usuarios = d.usuarios; repartidores = usuarios.filter(u => u.perfil === "entrega" && u.aceptado).map(u => u.nombre); }
const sinClave = () => (usuarios || []).filter(u => !u.con_clave);
async function aceptarUsuario(boton, id) {
  const u = usuarios.find(x => x.id === id);
  // Si hay repartidores sin usuario y ninguno se llama igual, primero se escoge quién es.
  if (sinClave().length && !sinClave().some(x => igualar(x.nombre) === igualar(u.nombre))) return abrirUsuario(u);
  boton.disabled = true;
  try { tomar(await pedir("/api/aceptar-usuario", { id })); esperan = Math.max(0, esperan - 1); ponerEsperan(esperan); pintar(); avisar(`${u.nombre} ya puede entrar`); }
  catch (e) { if (e.codigo === 401) return olvidar(); boton.disabled = false; if (!e.vieja) avisar(e.codigo ? e.message : "Sin conexión. Intenta otra vez.", { malo: true }); }
}
async function quitarUsuario(boton) {
  if (!boton.dataset.seguro) { boton.dataset.seguro = Date.now(); boton.textContent = "Sí, quitarlo"; return; }
  if (Date.now() - boton.dataset.seguro < 400) return;
  if (await mandarUsuario("/api/quitar-usuario", { id: fichaUsuario.id })) { $("#ficha-usuario").close(); avisar(`${fichaUsuario.nombre} ya no puede entrar`); }
}

/* ---------- Botones, buscadores y reportes ---------- */

document.addEventListener("click", e => {
  const b = e.target.closest("button, tr[data-abre]"), d = b?.dataset;
  if (!d) return;
  const persona = id => vista().gente.find(p => p.id === id);
  if (b.closest("#ficha-lider")) $("#ficha-lider").close(); // de su menú se pasa a la ficha
  if ("cerrar" in d) b.closest("dialog").close();
  else if (d.zona) elegirZona(d.zona);
  else if (d.persona && persona(d.persona)) { elegida = d.persona; $("#quien").value = persona(elegida).nombre; abiertaA = Date.now(); pintar(); irAlBoton(); }
  else if ("volver" in d) { elegida = null; $("#quien").value = ""; pintar(); scrollTo(0, 0); }
  else if ("mas" in d) { $("#dar-que").hidden = false; $("#dar-mas").hidden = true; irAlBoton(); }
  else if (d.cambiar && persona(d.cambiar)) abrir({ tipo: "persona", persona: persona(d.cambiar) });
  else if (d.entrega) { const entrega = vista().entregas.find(x => x.id === d.entrega); if (entrega) abrir({ tipo: "corregir", entrega }); }
  else if (d.deshacer) { ultima = null; encolar("/api/quitar", { id: d.deshacer }); avisar("Despacho deshecho"); }
  else if (d.inventario) { const { contado, queda } = vista(); abrir({ tipo: "inventario", suma: d.inventario === "suma", primera: !contado, queda }); }
  else if (d.filtro) { filtro[d.filtro] = d.clave; pintar(); }
  else if ("abre" in d) abrirLider(d.abre);
  else if ("nueva" in d) abrir({ tipo: "nueva", nombre: limpio($("#quien").value) });
  else if (d.lider) ponerLiderZona(d.lider);
  else if ("otroRepartidor" in d) otroRepartidor(b);
  else if (d.despachar) despachar(d.despachar);
  else if ("planificar" in d) { $("#ficha-zona").close(); despachar(fichaZona.clave, false); }
  else if ("crearZona" in d) abrirZona();
  else if (d.editarZona) { const g = vista().grupos.find(x => x.clave === d.editarZona); if (g) abrirZona(g); }
  else if ("quitarZona" in d) { $("#ficha-zona").close(); encolar("/api/quitar-zona", { id: fichaZona.id }); avisar("Zona quitada"); }
  else if ("agregar" in d) abrir({ tipo: "persona" });
  else if ("quitar" in d) quitar(b);
  else if ("cuenta" in d) { $("#e-salir").hidden = true; $("#cuenta").showModal(); $("#cuenta-nombre").focus(); }
  else if (d.ir) { $("#cuenta").close(); location.hash = d.ir; }
  else if ("salir" in d) salir();
  else if ("cambio" in d) { modoEntrar(!creando); $("#usuario").focus(); }
  else if (d.aceptar) aceptarUsuario(b, d.aceptar);
  else if ("nuevoRepartidor" in d) abrirUsuario();
  else if (d.usuario) { const u = usuarios?.find(x => x.id === d.usuario); if (u) abrirUsuario(u); }
  else if ("quitarUsuario" in d) quitarUsuario(b);
  else if ("mandar" in d) mandarEnlace();
  else if ("pegar" in d) { $("#reparte-lista").innerHTML = `<option value="">Lo pongo después</option>${opcionesLider().map(r => `<option>${esc(r)}</option>`).join("")}`; revisarLista(); $("#pegar").showModal(); $("#texto-lista").focus(); }
});
for (const id of ["#buscar", "#buscar-lista"]) $(id).addEventListener("input", pintar);
$("#quien").addEventListener("input", () => { elegida = null; pintar(); });
// Al darle a «Buscar» en el teclado, este se cierra y queda a la vista el botón de confirmar.
function irAlBoton() {
  const boton = $("#dar").hidden ? $("#gente-lista button") : $("#dar-que").hidden ? $("#dar-mas") : $("#dar-que .boton");
  boton?.focus({ preventScroll: true }); ($("#dar").hidden ? boton : $("#dar"))?.scrollIntoView({ block: "nearest" });
}
$("#quien").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); irAlBoton(); } });
addEventListener("beforeprint", armarInforme);
$("#imprimir").addEventListener("click", () => { armarInforme(); print(); });
$("#exportar").addEventListener("click", () => {
  // Un nombre que empiece con = + - @ no debe convertirse en fórmula al abrirlo en Excel.
  const celda = v => { if (typeof v === "string") v = v.replace(/^[=+\-@]/, "'$&"); v = String(v); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const datos = vista(), { grupos } = datos, nombres = TIPOS.map(t => PRODUCTOS[t].nombre), valores = c => TIPOS.map(t => c[t]);
  const salieron = grupos.filter(g => !g.planificada), plan = grupos.filter(g => g.planificada), contar = gs => gs.reduce((a, g) => a + (g.casa ? 0 : g.gente.length), 0);
  const deLider = gs => porLider(gs).flatMap(l => l.casa ? [[l.nombre, "", "", ...valores(l.total)]] : [[l.nombre, "Total", contar(l.zonas), ...valores(l.total)], ...l.zonas.map(g => ["", g.zona, g.gente.length, ...valores(g.plan)])]);
  const lista = (titulo, planificadas) => { const l = personasDe(datos, planificadas); return l.length ? [[], [titulo], ["Zona", "Nombre", "Líder", ...nombres, "Teléfono", "Nota"], ...l.map(p => [p.zona, p.nombre, p.reparte, ...valores(p.cantidades), p.telefono, p.nota])] : []; };
  const filas = [
    ["DESPACHADO"], ["Despachado a cada líder", "Zona", "Personas", ...nombres],
    ...deLider(salieron),
    ["Total despachado", "", contar(salieron), ...valores(datos.despachado)],
    ...(datos.contado ? [["Llegó", "", "", ...valores(datos.entro)], ["Queda", "", "", ...valores(datos.queda)]] : []),
    ...(plan.length ? [[], ["Planificado para cada líder, sin despachar", "Zona", "Personas", ...nombres], ...deLider(plan), ["Total planificado", "", contar(plan), ...valores(datos.planificado)], ...(datos.contado ? [["Quedaría", "", "", ...valores(quedaria(datos))]] : [])] : []),
    ...lista("Despachado a cada persona", false), ...lista("Planificado para cada persona", true),
    [], [], ["RECIBIDO (aparte de lo despachado)"],
    ...(!datos.entregas.length ? [["Todavía no se ha confirmado que nadie haya recibido."]] : [
      ["Recibido por zona", "Líder", "Personas que recibieron completo", ...nombres], ...salieron.filter(g => !g.casa).map(g => [g.zona, g.lider, g.listos, ...valores(g.dado)]),
      ["Total recibido", "", salieron.reduce((a, g) => a + g.listos, 0), ...valores(datos.entregado)], ["Falta por recibir", "", "", ...valores(porRecibir(datos))],
      [], ["Recibido por persona"], ["Zona", "Nombre", "Líder", ...nombres, "Estado"], ...recibidosDe(datos).map(p => [p.zona, p.nombre, p.reparte, ...valores(p.cantidades), p.recibido]),
      [], ["Cada confirmación"], ["Zona", "Nombre", "Fecha", ...nombres, "Hora", "Registró en la app"],
      ...grupos.flatMap(g => [...g.entregas].reverse().map(e => { const f = new Date(e.creado); return [g.zona, e.nombre, f.toLocaleDateString("en-CA"), ...valores(e), f.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }), e.usuario]; }))]),
  ];
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + filas.map(f => f.map(celda).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  a.download = `informe-de-despacho-${new Date().toLocaleDateString("en-CA")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

$("#entrar").addEventListener("submit", async e => {
  e.preventDefault();
  $("#e-clave").hidden = true;
  const usuario = $("#usuario").value, clave = $("#clave").value, boton = $("#entrar-boton");
  if (boton.disabled) return;
  boton.disabled = true;
  try { await (creando ? pedir("/api/registrar", { id: crypto.randomUUID(), nombre: usuario, clave }) : pedir("/api/entrar", { usuario, clave })); turno++; $("#clave").value = ""; $("#cargando").textContent = "Cargando…"; mostrar("cargando"); sincronizar(); }
  catch (x) { $("#e-clave").textContent = x.codigo ? x.message : "Sin conexión. Intenta otra vez."; $("#e-clave").hidden = false; }
  finally { boton.disabled = false; }
});

irASeccion();
addEventListener("hashchange", irASeccion);
addEventListener("online", sincronizar);
document.addEventListener("visibilitychange", () => { if (!document.hidden) sincronizar(); });
setInterval(() => { if (!document.hidden) sincronizar(); }, 4000);
sincronizar();
