import { TIPOS, leerLista } from "./lista.js";

// «uno» es una sola unidad; el plural es la misma clave.
const PRODUCTOS = {
  sacos: { nombre: "Sacos", uno: "saco" },
  fundas: { nombre: "Fundas", uno: "funda" },
  bonos: { nombre: "Bonos", uno: "bono" },
};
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
const icono = n => `<svg class="ico" aria-hidden="true"><use href="#i-${n}"/></svg>`;

const vacio = () => ({ hasta: 0, personas: new Map(), entregas: new Map() });
let servidor = vacio(), cola = [];
try { cola = JSON.parse(localStorage.getItem("cola")) || []; } catch { /* sin memoria local */ }
let cargado = false, conectado = null, trabajando = false;
let seccion = "registro", zonas = null, modo = null, abiertaA = 0;
const filtro = { gente: "", historial: "" };

/* ---------- Datos: lo que dice el servidor más lo que falta por enviar ---------- */

function vista() {
  const personas = new Map(servidor.personas), entregas = new Map(servidor.entregas);
  for (const { ruta, cuerpo } of cola) {
    if (ruta === "/api/entrega") { if (!entregas.has(cuerpo.id)) entregas.set(cuerpo.id, cuerpo); }
    else if (ruta === "/api/corregir") { if (entregas.has(cuerpo.id)) entregas.set(cuerpo.id, { ...entregas.get(cuerpo.id), ...cuerpo }); }
    else if (ruta === "/api/quitar") entregas.delete(cuerpo.id);
    else if (ruta === "/api/personas") for (const p of cuerpo.personas) personas.set(p.id, p);
    else if (ruta === "/api/quitar-persona") personas.delete(cuerpo.id);
  }
  const dePersona = new Map(), todas = [...entregas.values()].sort((a, b) => b.creado.localeCompare(a.creado));
  for (const e of todas) if (e.persona_id) dePersona.set(e.persona_id, [...(dePersona.get(e.persona_id) || []), e]);
  const gente = [...personas.values()].sort((a, b) => a.orden - b.orden).map(p => {
    const recibidas = dePersona.get(p.id) || [], dado = sumar(recibidas), falta = porTipo(t => Math.max(0, p[t] - dado[t]));
    return { ...p, recibidas, falta, listo: recibidas.length > 0 && TIPOS.every(t => !falta[t]) };
  });
  return { gente, entregas: todas };
}
function agruparPorZona({ gente, entregas }) {
  const grupos = new Map();
  const de = zona => {
    const clave = igualar(zona);
    if (!grupos.has(clave)) grupos.set(clave, { clave, zona, gente: [], entregas: [] });
    return grupos.get(clave);
  };
  for (const p of gente) de(p.zona).gente.push(p);
  for (const e of entregas) de(e.zona).entregas.push(e);
  return [...grupos.values()].map(g => ({ ...g, listos: g.gente.filter(p => p.listo).length, dado: sumar(g.entregas), toca: sumar(g.gente) }))
    .sort((a, b) => a.zona.localeCompare(b.zona, "es", { numeric: true }));
}
// Cada palabra escrita puede ir en cualquier orden; si nadie coincide, se busca por cómo suena.
function buscar(cosas, escrito, texto) {
  const con = (pasar, minimo) => { const palabras = pasar(escrito).split(" ").filter(Boolean); return !palabras.every(p => p.length >= minimo) ? [] : cosas.filter(c => { const t = pasar(texto(c)); return palabras.every(p => t.includes(p)); }); };
  const justas = con(igualar, 1);
  return justas.length ? justas : con(sonido, 3);
}
const textoPersona = p => `${p.nombre} ${p.nota} ${p.zona} ${p.telefono} ${p.telefono.replace(/\D/g, "")}`;
function buscarGente(gente, escrito) {
  const palabras = igualar(escrito).split(" ");
  const lejos = p => { const n = ` ${igualar(p.nombre)}`; return n.startsWith(` ${palabras.join(" ")}`) ? 0 : palabras.every(x => n.includes(` ${x}`)) ? 1 : palabras.every(x => n.includes(x)) ? 2 : 3; };
  return buscar(gente, escrito, textoPersona).map(p => [lejos(p), p]).sort((a, b) => a[0] - b[0] || a[1].listo - b[1].listo).map(x => x[1]);
}

async function pedir(ruta, cuerpo) {
  const r = await fetch(`${ruta}?desde=${servidor.hasta}`, { ...(cuerpo && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cuerpo) }), signal: AbortSignal.timeout?.(25000) });
  const d = await r.json();
  if (!r.ok) throw Object.assign(new Error(d.error), { codigo: r.status });
  return d;
}
const guardarCola = () => { try { localStorage.setItem("cola", JSON.stringify(cola)); } catch { /* sin memoria local */ } };
function encolar(ruta, cuerpo) { cola.push({ ruta, cuerpo }); guardarCola(); pintar(); sincronizar(); }
function recibir(d) {
  if (d.hasta < servidor.hasta) { servidor = vacio(); return true; } // cambió la base: en la próxima vuelta se pide completa
  const primera = !cargado, nuevas = d.personas.length + d.entregas.length;
  for (const tabla of ["personas", "entregas"]) for (const { quitada, ...x } of d[tabla]) quitada ? servidor[tabla].delete(x.id) : servidor[tabla].set(x.id, x);
  servidor.hasta = d.hasta; cargado = true; mostrar("app");
  return primera || nuevas > 0;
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
        if (!(e.codigo >= 400 && e.codigo < 500) || e.codigo === 401 || e.codigo === 429) throw e;
        avisar(`No se guardó: ${e.message}`, { malo: true });
      }
      cola.shift(); guardarCola();
      if (nuevo) recibir(nuevo);
      pintar();
    }
    conectado = true;
  } catch (e) {
    if (e.codigo === 401) mostrar("entrar");
    else { conectado = false; if (!cargado) $("#cargando").textContent = e.codigo === 503 && e.message ? e.message : "Sin conexión. Intentando de nuevo…"; }
  } finally { trabajando = false; pintarEstado(); }
}

/* ---------- Pantallas ---------- */

function mostrar(pantalla) {
  if (document.body.dataset.pantalla === pantalla) return;
  document.body.dataset.pantalla = pantalla;
  if (pantalla === "entrar") $("#clave").focus();
}
function irASeccion() {
  const pedida = location.hash.slice(1);
  seccion = document.getElementById("v-" + pedida) ? pedida : "registro";
  document.querySelectorAll("dialog[open]").forEach(d => d.close());
  document.querySelectorAll(".vista").forEach(v => { v.hidden = v.id !== "v-" + seccion; });
  document.querySelectorAll(".menu a").forEach(a => a.getAttribute("href") === "#" + seccion ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  scrollTo(0, 0);
  pintar();
}
let relojAviso;
function avisar(texto, { malo = false, deshacer } = {}) {
  const a = $("#aviso");
  a.innerHTML = `<span>${esc(texto)}</span>${deshacer ? `<button type="button" data-deshacer="${esc(deshacer)}">Deshacer</button>` : ""}`;
  a.className = malo ? "ver malo" : "ver";
  clearTimeout(relojAviso); relojAviso = setTimeout(() => { a.className = malo ? "malo" : ""; }, deshacer ? 7000 : 4000);
}
function pintarEstado() {
  const e = $("#estado"), n = cola.length;
  e.dataset.tono = conectado === false ? "mal" : n || conectado === null ? "espera" : "bien";
  const texto = conectado === null ? "Conectando…" : conectado === false ? (n ? `Sin conexión · ${n} por enviar` : "Sin conexión") : n ? "Guardando…" : "Guardado";
  if (e.textContent !== texto) e.textContent = texto;
}
function pintar() {
  pintarEstado();
  if (!cargado) return;
  const datos = vista(), grupos = agruparPorZona(datos);
  pintarZonas(grupos.map(g => g.zona));
  ({ registro: pintarRegistro, historial: pintarHistorial, lista: pintarLista, reportes: pintarReporte })[seccion](datos, grupos);
  // Si otro teléfono le entregó mientras la ficha estaba abierta, se ve antes de confirmar.
  if (modo?.tipo !== "entregar") return;
  const ahora = datos.gente.find(p => p.id === modo.persona.id);
  if (!ahora) cerrarFicha();
  else if (ahora.recibidas.length !== modo.persona.recibidas.length || TIPOS.some(t => ahora.falta[t] !== modo.persona.falta[t])) abrir({ tipo: "entregar", persona: ahora });
}

function cuando(iso) {
  const f = new Date(iso), hora = f.toLocaleTimeString("es-DO", { hour: "numeric", minute: "2-digit" });
  return f.toDateString() === new Date().toDateString() ? hora : `${f.toLocaleDateString("es-DO", { day: "numeric", month: "short" })}, ${hora}`;
}
const cuantas = (n, uno, varios) => n > TOPE_FILAS ? `Se ven ${TOPE_FILAS} de ${num(n)}. Escribe un nombre para encontrar el resto.` : cuenta(n, uno, varios);
function pintarFiltro(cual, grupos) {
  if (!grupos.some(g => g.clave === filtro[cual])) filtro[cual] = "";
  $("#chips-" + cual).innerHTML = grupos.length < 2 ? "" : [{ clave: "", zona: "Todas" }, ...grupos].map(g => `<button type="button" data-filtro="${cual}" data-clave="${esc(g.clave)}" aria-pressed="${g.clave === filtro[cual]}">${esc(g.zona)}</button>`).join("");
}
const enFiltro = cual => c => !filtro[cual] || igualar(c.zona) === filtro[cual];

// campo: «dado» es lo repartido; «toca» es lo que pide la lista.
function tablaZonas(grupos, campo) {
  const celdas = c => TIPOS.map(t => `<td>${num(c[t])}</td>`).join("");
  const debajo = g => campo === "toca" ? `<small>${dePersonas(g.gente.length)}</small>`
    : g.gente.length ? `<small>${num(g.listos)} de ${dePersonas(g.gente.length)}</small><i><b style="width:${(100 * g.listos / g.gente.length).toFixed(1)}%"></b></i>`
    : `<small>${cuenta(g.entregas.length, "entrega", "entregas")}</small>`;
  return `<table class="reparto"><thead><tr><th scope="col">Zona</th>${TIPOS.map(t => `<th scope="col">${PRODUCTOS[t].nombre}</th>`).join("")}</tr></thead>
    <tbody>${grupos.map(g => `<tr><th scope="row">${esc(g.zona)}${debajo(g)}</th>${celdas(g[campo])}</tr>`).join("")}</tbody>
    ${grupos.length > 1 ? `<tfoot><tr><th scope="row">Total</th>${celdas(porTipo(t => grupos.reduce((a, g) => a + g[campo][t], 0)))}</tr></tfoot>` : ""}</table>`;
}
function filaPersona(p) {
  const debajo = [p.zona, p.nota, p.recibidas.length && !p.listo && "ya recibió una parte"].filter(Boolean).join(" · ");
  return `<li><button type="button" class="persona" data-persona="${esc(p.id)}"><span>${esc(p.nombre)}<small>${esc(debajo)}</small></span>${p.listo ? `<span class="recibida">${icono("listo")}Ya recibió</span>` : `<span class="toca">${(detalle(p.falta).length ? detalle(p.falta) : ["Sin cantidad"]).map(x => `<span>${x}</span>`).join("")}</span>`}${icono("ir")}</button></li>`;
}
function pintarRegistro({ gente }, grupos) {
  const escrito = limpio($("#quien").value);
  $("#v-registro").classList.toggle("buscando", Boolean(escrito));
  $("#repartido-tabla").innerHTML = grupos.length ? tablaZonas(grupos, "dado") : `<p class="vacio">Aquí verás cuánto se ha repartido en cada zona.</p>`;
  pintarFiltro("gente", grupos.filter(g => g.listos < g.gente.length));
  $("#chips-gente").hidden = Boolean(escrito); // la búsqueda mira todas las zonas
  const halladas = escrito ? buscarGente(gente, escrito) : gente.filter(p => !p.listo && enFiltro("gente")(p));
  $("#gente-titulo").textContent = escrito ? "Personas encontradas" : "Faltan por recibir";
  $("#gente-cuantas").textContent = cuantas(halladas.length, "persona", "personas");
  $("#gente-lista").innerHTML = halladas.slice(0, TOPE_FILAS).map(filaPersona).join("")
    + (escrito ? `<li><button type="button" class="persona" data-nueva>${icono("mas")}<span>Registrar a «${esc(escrito)}»<small>Si no está en la lista</small></span></button></li>`
      : !gente.length ? `<li class="vacio">Todavía no hay lista. Pégala y la app sabrá qué le toca a cada quien.<button class="boton" type="button" data-pegar>Pegar la lista</button></li>`
      : !halladas.length ? `<li class="vacio">Todas las personas de la lista recibieron lo suyo.</li>` : "");
}

const cantidadesFila = c => TIPOS.map(t => `<td class="n" data-n="${Number(c[t])}" data-p="${palabraDe(t, c[t])}">${num(c[t])}</td>`).join("");
const tabla = (titulos, filas) => `<table><thead><tr>${titulos.map(t => `<th>${t}</th>`).join("")}${TIPOS.map(t => `<th class="n">${PRODUCTOS[t].nombre}</th>`).join("")}<th></th></tr></thead><tbody>${filas.join("")}</tbody></table>`;
function pintarHistorial({ entregas }, grupos) {
  pintarFiltro("historial", grupos.filter(g => g.entregas.length));
  const escrito = limpio($("#buscar").value), suyas = entregas.filter(enFiltro("historial"));
  const halladas = escrito ? buscar(suyas, escrito, e => `${e.nombre} ${e.zona}`) : suyas, porEnviar = new Set(cola.map(o => o.cuerpo.id));
  $("#historial-nota").textContent = cuantas(halladas.length, "entrega", "entregas");
  $("#historial-lista").innerHTML = !halladas.length ? `<p class="vacio">${entregas.length ? "Ninguna entrega coincide." : "Todavía no hay entregas."}</p>`
    : tabla(["Hora", "Nombre", "Zona"], halladas.slice(0, TOPE_FILAS).map(e => `<tr><td class="hora">${porEnviar.has(e.id) ? "Enviando…" : esc(cuando(e.creado))}</td><td class="nombre">${esc(e.nombre)}</td><td class="zona">${esc(e.zona)}</td>${cantidadesFila(e)}
      <td class="accion"><button type="button" data-entrega="${esc(e.id)}" aria-label="Corregir la entrega de ${esc(e.nombre)}">Corregir</button></td></tr>`));
}
function pintarLista({ gente }, grupos) {
  const conGente = grupos.filter(g => g.gente.length), escrito = limpio($("#buscar-lista").value), halladas = escrito ? buscarGente(gente, escrito) : gente;
  $("#lista-zonas").innerHTML = conGente.length ? tablaZonas(conGente, "toca") : `<p class="vacio">Todavía no hay personas. Pega la lista con los nombres y las cantidades.</p>`;
  $("#personas").hidden = !gente.length;
  $("#lista-nota").textContent = cuantas(halladas.length, "persona", "personas");
  $("#lista-personas").innerHTML = !halladas.length ? `<p class="vacio">Nadie coincide con esa búsqueda.</p>`
    : tabla(["Nombre", "Zona"], halladas.slice(0, TOPE_FILAS).map(p => `<tr><td class="nombre">${esc(p.nombre)}${p.nota || p.telefono ? `<small>${esc([p.nota, p.telefono].filter(Boolean).join(" · "))}</small>` : ""}</td><td class="zona">${esc(p.zona)}</td>${cantidadesFila(p)}
      <td class="accion"><button type="button" data-cambiar="${esc(p.id)}" aria-label="Cambiar a ${esc(p.nombre)}">Cambiar</button></td></tr>`));
}
function pintarReporte({ gente, entregas }, grupos) {
  const listos = gente.filter(p => p.listo).length;
  $("#exportar").disabled = $("#imprimir").disabled = !grupos.length;
  $("#reporte-nota").innerHTML = `<span class="impreso">Fausto Ruiz · ${esc(new Date().toLocaleString("es-DO", { dateStyle: "long", timeStyle: "short" }))} · </span>${cuenta(entregas.length, "entrega", "entregas")}${gente.length ? ` · ${num(listos)} de ${dePersonas(gente.length)} ya recibieron` : ""}`;
  $("#reporte").innerHTML = grupos.length ? tablaZonas(grupos, "dado") : `<p class="vacio">Cuando registres entregas, aquí verás cuánto se llevó cada zona.</p>`;
}

/* ---------- Ficha: entregar, corregir o cambiar la lista ---------- */

$("#productos").innerHTML = TIPOS.map(t => `<div class="campo"><label for="p-${t}">${PRODUCTOS[t].nombre}</label><div class="paso">
  <button type="button" data-paso="-1" aria-label="Quitar 1 a ${t}">${icono("menos")}</button><input id="p-${t}" inputmode="numeric" autocomplete="off" maxlength="5" value="0"><button type="button" data-paso="1" aria-label="Sumar 1 a ${t}">${icono("mas")}</button></div></div>`).join("");
function ponerCantidad(campo, n) {
  n = Math.min(10000, Math.max(0, n));
  campo.value = n;
  campo.parentElement.classList.toggle("con", n > 0);
  $("[data-paso='-1']", campo.parentElement).disabled = n === 0;
}
$("#productos").addEventListener("click", e => {
  const b = e.target.closest("[data-paso]");
  if (!b) return;
  const campo = $("input", b.parentElement);
  ponerCantidad(campo, Number(campo.value) + Number(b.dataset.paso));
  $("#e-cantidad").hidden = true;
});
$("#productos").addEventListener("input", e => { e.target.value = e.target.value.replace(/\D/g, ""); if (e.target.value) ponerCantidad(e.target, Number(e.target.value)); });
$("#productos").addEventListener("focusin", e => { if (e.target.matches("input")) e.target.select(); });
$("#productos").addEventListener("focusout", e => { if (e.target.matches("input")) ponerCantidad(e.target, Number(e.target.value)); });

function pintarZonas(nuevas) {
  if (zonas && zonas.join("\n") === nuevas.join("\n")) return;
  const s = $("#zona"), antes = s.value;
  zonas = nuevas;
  s.innerHTML = `<option value="">Elige la zona</option>${zonas.map(z => `<option value="${esc(z)}">${esc(z)}</option>`).join("")}<option value="${OTRA_ZONA}">Escribir otra zona…</option>`;
  s.value = antes === OTRA_ZONA || zonas.includes(antes) ? antes : "";
  verZonaNueva();
}
function verZonaNueva() {
  const hay = zonas.length > 0;
  $("#zona").hidden = !hay;
  $("#zona-nueva").hidden = hay && $("#zona").value !== OTRA_ZONA;
  $("#zona-etiqueta").htmlFor = hay ? "zona" : "zona-nueva";
}
const buscarZona = t => zonas.find(z => igualar(z) === igualar(t));
function leerZona() {
  if ($("#zona-nueva").hidden) return $("#zona").value;
  const escrita = limpio($("#zona-nueva").value);
  return buscarZona(escrita) || escrita;
}
function error(campo, hay) {
  $("#e-" + campo).hidden = !hay;
  for (const c of { nombre: ["#nombre"], zona: ["#zona", "#zona-nueva"], "zona-lista": ["#zona-lista"] }[campo] || []) hay ? $(c).setAttribute("aria-invalid", "true") : $(c).removeAttribute("aria-invalid");
}
$("#zona").addEventListener("change", () => { verZonaNueva(); error("zona", false); if (!$("#zona-nueva").hidden) $("#zona-nueva").focus(); });
$("#nombre").addEventListener("input", () => error("nombre", false));
$("#zona-nueva").addEventListener("input", () => error("zona", false));

// tipo: «entregar» a alguien de la lista, «nueva» para quien no está, «corregir» una entrega o «persona» para cambiar la lista.
function abrir(nuevo) {
  modo = nuevo; abiertaA = Date.now();
  const { tipo, persona, entrega, ajustar } = modo, entregando = tipo === "entregar", completo = entregando && persona.listo && !ajustar;
  const falta = entregando ? TIPOS.filter(t => persona.falta[t]) : [], recibidas = entregando ? persona.recibidas : [];
  const conPasos = !entregando || ajustar || (!completo && !falta.length), escribe = !entregando && !entrega?.persona_id;

  $("#ficha-titulo").textContent = entregando ? persona.nombre : { nueva: "Registrar entrega", corregir: "Corregir entrega", persona: persona ? "Cambiar en la lista" : "Agregar a la lista" }[tipo];
  const llamar = (persona?.telefono || "").split(" / ").filter(Boolean).map(t => `<a href="tel:${esc(t.replace(/[^\d+]/g, ""))}">${esc(t)}</a>`);
  const linea = entregando ? [esc(persona.zona), esc(persona.nota), ...llamar] : tipo === "corregir" ? [!escribe && esc(entrega.nombre), !escribe && esc(entrega.zona), esc(cuando(entrega.creado))] : tipo === "nueva" ? ["Esta persona no está en la lista."] : [];
  $("#ficha-detalle").innerHTML = linea.filter(Boolean).join(" · ");
  $("#ficha-detalle").hidden = !linea.length;

  const queda = recibidas.length ? "Le falta" : "Le toca";
  $("#ficha-toca").innerHTML = (recibidas.length ? `<div class="recibio"><p>${icono("listo")}${persona.listo ? "Ya recibió lo suyo" : "Ya recibió una parte"}</p>${recibidas.map(e => `<div><span>${juntar(detalle(e))}<small>${esc(cuando(e.creado))}</small></span><button type="button" class="enlace" data-entrega="${esc(e.id)}">Corregir</button></div>`).join("")}</div>` : "")
    + (!falta.length ? "" : ajustar ? `<p>${queda}: ${juntar(detalle(persona.falta))}.</p>` : `<div class="dale"><p>${queda}</p><ul>${falta.map(t => `<li><strong>${num(persona.falta[t])}</strong>${palabraDe(t, persona.falta[t])}</li>`).join("")}</ul></div>`);

  $("#datos").hidden = !escribe; $("#extras").hidden = tipo !== "persona";
  if (escribe) {
    const zona = (entrega || persona || modo).zona || (zonas.length === 1 ? zonas[0] : "");
    $("#nombre").value = (entrega || persona || modo).nombre || "";
    $("#telefono").value = persona?.telefono || ""; $("#nota").value = persona?.nota || "";
    $("#zona").value = buscarZona(zona) || ""; $("#zona-nueva").value = "";
    verZonaNueva();
  }
  $("#productos").hidden = !conPasos;
  for (const t of TIPOS) ponerCantidad($("#p-" + t), entregando ? persona.falta[t] : (entrega || persona)?.[t] || 0);
  for (const c of ["nombre", "zona", "cantidad"]) error(c, false);
  $("#registrar").hidden = completo;
  $("#registrar").textContent = { persona: "Guardar", corregir: "Guardar cambios" }[tipo] || "Confirmar entrega";
  $("#edicion").innerHTML = entregando ? (conPasos ? "" : `<button class="claro" type="button" data-ajustar>${completo ? "Darle algo más" : "Dar otra cantidad"}</button>`)
    : tipo === "corregir" ? `<button class="claro rojo" type="button" data-quitar>Quitar entrega</button>`
    : tipo === "persona" && persona ? `<button class="claro rojo" type="button" data-quitar>Quitar de la lista</button>` : "";
  $("#edicion").hidden = !$("#edicion").innerHTML;
  if (!$("#ficha").open) $("#ficha").showModal();
  (entregando && !completo ? $("#registrar") : tipo === "persona" && !persona ? $("#nombre") : $("#ficha-titulo")).focus({ preventScroll: true });
}
// El aviso de cierre del navegador llega tarde: «modo» se limpia al momento para que pintar() no reabra la ficha.
function cerrarFicha() { modo = null; $("#ficha").close(); }
$("#ficha").addEventListener("close", () => { if (!$("#ficha").open) modo = null; });
$("#ficha").addEventListener("click", e => { if (e.target === $("#ficha")) cerrarFicha(); });
$("#forma").addEventListener("submit", e => {
  e.preventDefault();
  if (!modo || Date.now() - abiertaA < 400) return; // segundo toque de un doble toque
  const { tipo, persona, entrega } = modo, escribe = !$("#datos").hidden, quien = entrega || persona;
  const nombre = escribe ? limpio($("#nombre").value) : quien.nombre, zona = escribe ? leerZona() : quien.zona;
  const cantidades = porTipo(t => Number($("#p-" + t).value)), sinCantidad = TIPOS.every(t => !cantidades[t]);
  error("nombre", !nombre); error("zona", !zona); error("cantidad", sinCantidad);
  if (!nombre) return $("#nombre").focus();
  if (!zona) return ($("#zona-nueva").hidden ? $("#zona") : $("#zona-nueva")).focus();
  if (sinCantidad) return;
  cerrarFicha();
  const dicho = `${nombre}: ${juntar(detalle(cantidades))}`;
  if (tipo === "persona") {
    const orden = persona?.orden ?? vista().gente.reduce((a, p) => Math.max(a, p.orden), 0) + 1;
    encolar("/api/personas", { personas: [{ id: persona?.id || crypto.randomUUID(), orden, nombre, zona, nota: limpio($("#nota").value), telefono: limpio($("#telefono").value), ...cantidades }] });
    avisar(`En la lista, ${dicho}`);
  } else if (tipo === "corregir") {
    encolar("/api/corregir", { id: entrega.id, nombre, zona, ...cantidades });
    avisar(`Corregido, ${dicho}`);
  } else {
    const id = crypto.randomUUID(), escrito = $("#quien").value;
    $("#quien").value = "";
    encolar("/api/entrega", { id, persona_id: persona?.id || null, nombre, zona, ...cantidades, creado: new Date().toISOString() });
    avisar(`Entregado a ${dicho}`, { deshacer: id });
    if (escrito) $("#quien").focus(); // quien busca escribiendo sigue con el próximo nombre
  }
});
function quitar(boton) {
  if (!boton.dataset.seguro) { boton.dataset.seguro = Date.now(); boton.textContent = "Sí, quitarla"; return; }
  if (Date.now() - boton.dataset.seguro < 400) return;
  const { tipo, persona, entrega } = modo;
  cerrarFicha();
  if (tipo === "persona") { encolar("/api/quitar-persona", { id: persona.id }); avisar(`${persona.nombre} ya no está en la lista`); }
  else { encolar("/api/quitar", { id: entrega.id }); avisar(`Se quitó la entrega de ${entrega.nombre}`); }
}

/* ---------- Pegar una lista ---------- */

let leida = { personas: [], avisos: [] };
const zonasLeidas = () => new Set(leida.personas.map(p => igualar(p.zona)).filter(Boolean)).size;
function revisarLista() {
  leida = leerLista($("#texto-lista").value);
  const { personas, avisos } = leida, varias = zonasLeidas() > 1, unica = personas.find(p => p.zona)?.zona;
  if (!varias && unica) $("#zona-lista").value = unica;
  $("#campo-zona-lista").hidden = !personas.length || (varias && personas.every(p => p.zona));
  error("zona-lista", false);
  $("#revision").innerHTML = (personas.length ? `<p><strong>${dePersonas(personas.length)}:</strong> ${juntar(detalle(sumar(personas))) || "sin cantidades"}</p>` : "")
    + (avisos.length ? `<ul class="avisos">${avisos.map(a => `<li>${esc(a)}</li>`).join("")}</ul>` : "")
    + (personas.length ? `<ul class="prevista" tabindex="0" aria-label="Personas leídas">${personas.slice(0, TOPE_FILAS).map(p => `<li><span>${esc(p.nombre)}<small>${esc([varias && p.zona, p.nota, p.telefono].filter(Boolean).join(" · "))}</small></span><b>${juntar(detalle(p)) || "Sin cantidad"}</b></li>`).join("")}</ul>` : "");
  $("#guardar-lista").disabled = !personas.length;
  $("#guardar-lista").textContent = personas.length ? `Guardar ${dePersonas(personas.length)}` : "Guardar";
}
$("#texto-lista").addEventListener("input", revisarLista);
$("#zona-lista").addEventListener("input", () => error("zona-lista", false));
$("#forma-lista").addEventListener("submit", e => {
  e.preventDefault();
  if (!leida.personas.length) return;
  const escrita = limpio($("#zona-lista").value), varias = zonasLeidas() > 1;
  const personas = leida.personas.map(p => { const zona = (varias && p.zona) || escrita; return { ...p, zona: buscarZona(zona) || zona }; });
  if (personas.some(p => !p.zona)) { error("zona-lista", true); return $("#zona-lista").focus(); }
  // Quien ya estaba (mismo nombre y zona) se actualiza en vez de repetirse.
  const { gente } = vista(), previas = new Map(), clave = p => `${igualar(p.nombre)}|${igualar(p.zona)}`;
  for (const p of gente) previas.set(clave(p), [...(previas.get(clave(p)) || []), p]);
  let orden = gente.reduce((a, p) => Math.max(a, p.orden), 0);
  const lista = personas.map(p => {
    const antes = previas.get(clave(p))?.shift();
    return { ...p, id: antes?.id || crypto.randomUUID(), orden: antes?.orden ?? ++orden, nota: p.nota || antes?.nota || "", telefono: p.telefono || antes?.telefono || "" };
  });
  $("#pegar").close(); $("#texto-lista").value = $("#zona-lista").value = ""; revisarLista();
  encolar("/api/personas", { personas: lista });
  avisar(`Lista guardada: ${dePersonas(lista.length)}`);
});

/* ---------- Botones, buscadores y reportes ---------- */

document.addEventListener("click", e => {
  const b = e.target.closest("button"), d = b?.dataset;
  if (!d) return;
  const persona = id => vista().gente.find(p => p.id === id);
  if ("cerrar" in d) b.closest("dialog").close();
  else if (d.persona && persona(d.persona)) abrir({ tipo: "entregar", persona: persona(d.persona) });
  else if (d.cambiar && persona(d.cambiar)) abrir({ tipo: "persona", persona: persona(d.cambiar) });
  else if (d.entrega) { const entrega = vista().entregas.find(x => x.id === d.entrega); if (entrega) abrir({ tipo: "corregir", entrega }); }
  else if (d.deshacer) { encolar("/api/quitar", { id: d.deshacer }); avisar("Entrega deshecha"); }
  else if (d.filtro) { filtro[d.filtro] = d.clave; pintar(); }
  else if ("nueva" in d) abrir({ tipo: "nueva", nombre: limpio($("#quien").value), zona: zonas.find(z => igualar(z) === filtro.gente) });
  else if ("agregar" in d) abrir({ tipo: "persona" });
  else if ("ajustar" in d) abrir({ ...modo, ajustar: true });
  else if ("quitar" in d) quitar(b);
  else if ("pegar" in d) { revisarLista(); $("#pegar").showModal(); $("#texto-lista").focus(); }
});
for (const id of ["#quien", "#buscar", "#buscar-lista"]) $(id).addEventListener("input", pintar);
$("#quien").addEventListener("keydown", e => { if (e.key === "Enter" && !e.repeat) { e.preventDefault(); $("#gente-lista button")?.click(); } });
$("#imprimir").addEventListener("click", () => print());
$("#exportar").addEventListener("click", () => {
  // Un nombre que empiece con = + - @ no debe convertirse en fórmula al abrirlo en Excel.
  const celda = v => { if (typeof v === "string") v = v.replace(/^[=+\-@]/, "'$&"); v = String(v); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const datos = vista(), grupos = agruparPorZona(datos), faltan = datos.gente.filter(p => !p.listo), nombres = TIPOS.map(t => PRODUCTOS[t].nombre), valores = c => TIPOS.map(t => c[t]);
  const filas = [
    ["Repartido por zona", "Personas que ya recibieron", "Personas en la lista", ...nombres],
    ...grupos.map(g => [g.zona, g.listos, g.gente.length, ...valores(g.dado)]),
    ["Total", datos.gente.length - faltan.length, datos.gente.length, ...valores(sumar(datos.entregas))],
    [], ["Entregas"], ["Zona", "Nombre", "Fecha", ...nombres, "Hora"],
    ...grupos.flatMap(g => [...g.entregas].reverse().map(e => { const f = new Date(e.creado); return [g.zona, e.nombre, f.toLocaleDateString("en-CA"), ...valores(e), f.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })]; })),
    ...(faltan.length ? [[], ["Faltan por recibir"], ["Zona", "Nombre", "Teléfono", ...nombres], ...grupos.flatMap(g => g.gente.filter(p => !p.listo).map(p => [g.zona, p.nombre, p.telefono, ...valores(p.falta)]))] : []),
  ];
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\ufeff" + filas.map(f => f.map(celda).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  a.download = `entregas-por-zona-${new Date().toLocaleDateString("en-CA")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

$("#entrar").addEventListener("submit", async e => {
  e.preventDefault();
  $("#e-clave").hidden = true;
  try { await pedir("/api/entrar", { clave: $("#clave").value }); $("#clave").value = ""; mostrar(cargado ? "app" : "cargando"); sincronizar(); }
  catch (x) { $("#e-clave").textContent = x.codigo ? x.message : "Sin conexión. Intenta otra vez."; $("#e-clave").hidden = false; }
});

irASeccion();
addEventListener("hashchange", irASeccion);
addEventListener("online", sincronizar);
document.addEventListener("visibilitychange", () => { if (!document.hidden) sincronizar(); });
setInterval(() => { if (!document.hidden) sincronizar(); }, 4000);
sincronizar();
