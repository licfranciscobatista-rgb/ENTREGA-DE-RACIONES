"use strict";

// Para quitar o renombrar un producto en toda la app, basta con cambiar esta lista.
const PRODUCTOS = {
  bolsas: { nombre: "Bolsas de comida", corto: "Bolsas", uno: "bolsa" },
  sacos: { nombre: "Sacos", corto: "Sacos", uno: "saco" },
  fundas: { nombre: "Fundas", corto: "Fundas", uno: "funda" },
  bonos: { nombre: "Bonos", corto: "Bonos", uno: "bono" },
};
const TIPOS = Object.keys(PRODUCTOS);
const OTRA_ZONA = "__otra__";
const TOPE_HISTORIAL = 200;

const $ = (s, d = document) => d.querySelector(s);
const formato = new Intl.NumberFormat("es-DO");
const num = n => formato.format(n);
const cuenta = (n, uno, varios) => `${num(n)} ${n === 1 ? uno : varios}`;
const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const limpio = t => t.replace(/\s+/g, " ").trim();
// «Los Mina», «los mina» y «Los Miná» cuentan como la misma zona.
const igualar = t => limpio(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

let servidor = { v: "", entregas: [], inventario: {} };
let cola = [];
try { cola = JSON.parse(localStorage.getItem("cola")) || []; } catch { /* sin memoria local */ }
let cargado = false, conectado = null, trabajando = false;
let seccion = "registro", editando = null, zonas = null;

/* ---------- Datos: lo que dice el servidor más lo que falta por enviar ---------- */

function vista() {
  let { entregas, inventario } = servidor;
  for (const { ruta, cuerpo } of cola) {
    if (ruta === "/api/entrega") { if (!entregas.some(e => e.id === cuerpo.id)) entregas = [cuerpo, ...entregas]; }
    else if (ruta === "/api/corregir") entregas = entregas.map(e => e.id === cuerpo.id ? { ...e, ...cuerpo } : e);
    else if (ruta === "/api/quitar") entregas = entregas.filter(e => e.id !== cuerpo.id);
    else if (ruta === "/api/inventario") inventario = cuerpo;
  }
  return { entregas, inventario };
}
const sumar = entregas => Object.fromEntries(TIPOS.map(p => [p, entregas.reduce((a, e) => a + e[p], 0)]));
function agruparPorZona(entregas) {
  const grupos = new Map();
  for (const e of entregas) {
    const k = igualar(e.zona);
    if (!grupos.has(k)) grupos.set(k, { zona: e.zona, entregas: [] });
    grupos.get(k).entregas.push(e);
  }
  return [...grupos.values()].sort((a, b) => b.entregas.length - a.entregas.length || a.zona.localeCompare(b.zona, "es", { numeric: true }));
}

async function pedir(ruta, cuerpo) {
  const r = await fetch(ruta, { ...(cuerpo && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(cuerpo) }), signal: AbortSignal.timeout?.(25000) });
  const d = await r.json();
  if (!r.ok) throw Object.assign(new Error(d.error), { codigo: r.status });
  return d;
}
const guardarCola = () => { try { localStorage.setItem("cola", JSON.stringify(cola)); } catch { /* sin memoria local */ } };
function encolar(ruta, cuerpo) { cola.push({ ruta, cuerpo }); guardarCola(); pintar(); sincronizar(); }
function recibir(d) {
  if (!d.entregas) return;
  servidor = d; cargado = true; mostrar("app"); pintar();
}
async function sincronizar() {
  if (trabajando || document.body.dataset.pantalla === "entrar") return;
  trabajando = true; pintarEstado();
  try {
    if (!cola.length) recibir(await pedir(`/api/estado?v=${servidor.v}`));
    while (cola.length) {
      const { ruta, cuerpo } = cola[0];
      let nuevo;
      try { nuevo = await pedir(ruta, cuerpo); }
      catch (e) { if (e.codigo !== 400) throw e; avisar(`No se guardó: ${e.message}`, true); }
      cola.shift(); guardarCola();
      if (nuevo) recibir(nuevo); else pintar();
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
  document.querySelectorAll(".vista").forEach(v => { v.hidden = v.id !== "v-" + seccion; });
  document.querySelectorAll(".menu a").forEach(a => a.getAttribute("href") === "#" + seccion ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  scrollTo(0, 0);
  pintar();
}
let relojAviso;
function avisar(texto, malo = false) {
  const a = $("#aviso");
  a.textContent = texto; a.className = malo ? "ver malo" : "ver";
  clearTimeout(relojAviso); relojAviso = setTimeout(() => a.classList.remove("ver"), 4000);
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
  const datos = vista();
  pintarZonas(datos.entregas);
  if (seccion === "registro") { pintarResumen(datos); $("#recientes").innerHTML = lista(datos.entregas.slice(0, 5), "Todavía no hay entregas."); }
  if (seccion === "historial") pintarHistorial(datos.entregas);
  if (seccion === "reportes") pintarReporte(datos);
}

function cuando(iso) {
  const f = new Date(iso), hora = f.toLocaleTimeString("es-DO", { hour: "numeric", minute: "2-digit" });
  return f.toDateString() === new Date().toDateString() ? hora : `${f.toLocaleDateString("es-DO", { day: "numeric", month: "short" })}, ${hora}`;
}
function lista(entregas, vacio) {
  if (!entregas.length) return `<p class="vacio">${esc(vacio)}</p>`;
  const porEnviar = new Set(cola.map(o => o.cuerpo.id));
  return `<table><thead><tr><th>Hora</th><th>Nombre</th><th>Zona</th>${TIPOS.map(p => `<th class="n">${PRODUCTOS[p].corto}</th>`).join("")}<th></th></tr></thead><tbody>${entregas.map(e => `<tr>
    <td class="hora">${porEnviar.has(e.id) ? "Enviando…" : esc(cuando(e.creado))}</td><td class="nombre">${esc(e.nombre)}</td><td class="zona">${esc(e.zona)}</td>
    ${TIPOS.map(p => `<td class="n" data-n="${Number(e[p])}" data-p="${e[p] === 1 ? PRODUCTOS[p].uno : p}">${num(e[p])}</td>`).join("")}
    <td class="accion"><button type="button" data-id="${esc(e.id)}" aria-label="Corregir la entrega de ${esc(e.nombre)}">Corregir</button></td></tr>`).join("")}</tbody></table>`;
}
function restante(hay, salio) {
  if (hay == null) return { texto: "", falta: false };
  return hay >= salio ? { texto: `Quedan ${num(hay - salio)}`, falta: false } : { texto: `${num(salio - hay)} de más`, falta: true };
}
function pintarResumen({ entregas, inventario }) {
  const total = sumar(entregas);
  $("#cuantas").textContent = cuenta(entregas.length, "entrega", "entregas");
  $("#fichas").innerHTML = TIPOS.map(p => {
    const r = restante(inventario[p], total[p]);
    return `<div class="ficha"><h3>${PRODUCTOS[p].corto}</h3><strong>${num(total[p])}</strong>${r.texto ? `<p${r.falta ? ' class="falta"' : ""}>${r.texto}</p>` : ""}</div>`;
  }).join("");
  $("#abrir-inventario").textContent = TIPOS.some(p => inventario[p] != null) ? "Cambiar cuánto hay" : "Poner cuánto hay";
}
function pintarHistorial(entregas) {
  const busca = igualar($("#buscar").value);
  const halladas = busca ? entregas.filter(e => igualar(`${e.nombre} ${e.zona}`).includes(busca)) : entregas;
  $("#historial-nota").textContent = halladas.length > TOPE_HISTORIAL ? `Se ven las ${TOPE_HISTORIAL} más recientes de ${num(halladas.length)}. Busca para encontrar las demás.` : cuenta(halladas.length, "entrega", "entregas");
  $("#historial").innerHTML = lista(halladas.slice(0, TOPE_HISTORIAL), busca ? "Nadie coincide con esa búsqueda." : "Todavía no hay entregas.");
}
function pintarReporte({ entregas, inventario }) {
  const total = sumar(entregas), hayInventario = TIPOS.some(p => inventario[p] != null);
  const grupos = agruparPorZona(entregas);
  $("#exportar").disabled = $("#imprimir").disabled = !entregas.length;
  $("#reporte-nota").innerHTML = `<span class="impreso">Fausto Ruiz · ${esc(new Date().toLocaleString("es-DO", { dateStyle: "long", timeStyle: "short" }))} · </span>${cuenta(entregas.length, "entrega", "entregas")} en ${cuenta(grupos.length, "zona", "zonas")}`;
  if (!entregas.length) { $("#reporte").innerHTML = `<p class="vacio">Cuando registres entregas, aquí verás cuánto se llevó cada zona.</p>`; return; }
  const celdas = f => TIPOS.map(p => `<td${f(p)[1] ? ' class="falta"' : ""}>${f(p)[0]}</td>`).join("");
  $("#reporte").innerHTML = `<table class="reparto"><thead><tr><th scope="col">Zona</th>${TIPOS.map(p => `<th scope="col">${PRODUCTOS[p].corto}</th>`).join("")}</tr></thead>
    <tbody>${grupos.map(g => {
      const t = sumar(g.entregas);
      return `<tr><th scope="row">${esc(g.zona)}<small>${cuenta(g.entregas.length, "entrega", "entregas")}</small><i style="width:${(100 * g.entregas.length / grupos[0].entregas.length).toFixed(1)}%"></i></th>${celdas(p => [num(t[p])])}</tr>`;
    }).join("")}</tbody>
    <tfoot><tr><th scope="row">Entregado</th>${celdas(p => [num(total[p])])}</tr>${hayInventario ? `
      <tr><th scope="row">Había</th>${celdas(p => [inventario[p] == null ? "–" : num(inventario[p])])}</tr>
      <tr><th scope="row">Quedan</th>${celdas(p => inventario[p] == null ? ["–"] : [num(inventario[p] - total[p]).replace("-", "−"), inventario[p] < total[p]])}</tr>` : ""}</tfoot></table>`;
}

/* ---------- Registrar y corregir ---------- */

const icono = n => `<svg class="ico" aria-hidden="true"><use href="#i-${n}"/></svg>`;
$("#productos").innerHTML = TIPOS.map(p => `<div class="campo"><label for="p-${p}">${PRODUCTOS[p].nombre}</label><div class="paso">
  <button type="button" data-paso="-1" aria-label="Quitar 1 a ${p}">${icono("menos")}</button><input id="p-${p}" inputmode="numeric" autocomplete="off" maxlength="5" value="0"><button type="button" data-paso="1" aria-label="Sumar 1 a ${p}">${icono("mas")}</button></div></div>`).join("");
$("#inventario-campos").innerHTML = TIPOS.map(p => `<div class="campo"><label for="i-${p}-hay">${PRODUCTOS[p].nombre}</label><input class="entrada" id="i-${p}-hay" inputmode="numeric" autocomplete="off" maxlength="6" placeholder="Sin poner"></div>`).join("");

function ponerCantidad(campo, n) {
  n = Math.min(10000, Math.max(0, n));
  campo.value = n;
  campo.parentElement.classList.toggle("con", n > 0);
  $("[data-paso='-1']", campo.parentElement).disabled = n === 0;
}
const soloDigitos = campo => { campo.value = campo.value.replace(/\D/g, ""); };
$("#productos").addEventListener("click", e => {
  const b = e.target.closest("[data-paso]");
  if (!b) return;
  const campo = $("input", b.parentElement);
  ponerCantidad(campo, Number(campo.value) + Number(b.dataset.paso));
  $("#e-cantidad").hidden = true;
});
$("#productos").addEventListener("input", e => { soloDigitos(e.target); if (e.target.value) ponerCantidad(e.target, Number(e.target.value)); });
$("#productos").addEventListener("focusin", e => { if (e.target.matches("input")) e.target.select(); });
$("#productos").addEventListener("focusout", e => { if (e.target.matches("input")) ponerCantidad(e.target, Number(e.target.value)); });

function pintarZonas(entregas) {
  const nuevas = agruparPorZona(entregas).map(g => g.zona).sort((a, b) => a.localeCompare(b, "es", { numeric: true }));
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
$("#zona").addEventListener("change", () => { verZonaNueva(); error("zona", false); if (!$("#zona-nueva").hidden) $("#zona-nueva").focus(); });
const buscarZona = t => zonas.find(z => igualar(z) === igualar(t));
function leerZona() {
  if ($("#zona-nueva").hidden) return $("#zona").value;
  const escrita = limpio($("#zona-nueva").value);
  return buscarZona(escrita) || escrita;
}

function error(campo, hay) {
  $("#e-" + campo).hidden = !hay;
  for (const c of campo === "zona" ? ["#zona", "#zona-nueva"] : campo === "nombre" ? ["#nombre"] : []) hay ? $(c).setAttribute("aria-invalid", "true") : $(c).removeAttribute("aria-invalid");
}
$("#nombre").addEventListener("input", () => error("nombre", false));
$("#zona-nueva").addEventListener("input", () => error("zona", false));

function modoForma(entrega) {
  editando = entrega?.id || null;
  $("#nombre").value = entrega?.nombre || "";
  $("#zona").value = entrega ? buscarZona(entrega.zona) : "";
  $("#zona-nueva").value = "";
  verZonaNueva();
  for (const p of TIPOS) ponerCantidad($("#p-" + p), entrega?.[p] || 0);
  for (const c of ["nombre", "zona", "cantidad"]) error(c, false);
  $("#forma-titulo").textContent = entrega ? "Corregir entrega" : "Registrar entrega";
  $("#registrar").textContent = entrega ? "Guardar cambios" : "Registrar entrega";
  $("#edicion").hidden = !entrega;
  $("#quitar").textContent = "Quitar entrega"; delete $("#quitar").dataset.seguro;
}
let registradoA = 0;
$("#forma").addEventListener("submit", e => {
  e.preventDefault();
  if (Date.now() - registradoA < 600) return; // doble toque
  const nombre = limpio($("#nombre").value), zona = leerZona();
  const cantidades = Object.fromEntries(TIPOS.map(p => [p, Number($("#p-" + p).value)]));
  const sinCantidad = TIPOS.every(p => !cantidades[p]);
  error("nombre", !nombre); error("zona", !zona); error("cantidad", sinCantidad);
  if (!nombre) return $("#nombre").focus();
  if (!zona) return ($("#zona-nueva").hidden ? $("#zona") : $("#zona-nueva")).focus();
  if (sinCantidad) return;
  const detalle = TIPOS.filter(p => cantidades[p]).map(p => cuenta(cantidades[p], PRODUCTOS[p].uno, p)).join(", ");
  const corrige = editando, cuerpo = { id: corrige || crypto.randomUUID(), nombre, zona, ...cantidades };
  encolar(corrige ? "/api/corregir" : "/api/entrega", corrige ? cuerpo : { ...cuerpo, creado: new Date().toISOString() });
  avisar(`${corrige ? "Corregido" : "Registrado"}: ${nombre}, ${detalle}`);
  modoForma(null); registradoA = Date.now();
  if (!corrige) $("#nombre").focus();
});
$("#cancelar").addEventListener("click", () => modoForma(null));
$("#quitar").addEventListener("click", e => {
  if (!e.target.dataset.seguro) { e.target.dataset.seguro = "1"; e.target.textContent = "Sí, quitarla"; return; }
  avisar(`Se quitó la entrega de ${$("#nombre").value}`);
  encolar("/api/quitar", { id: editando });
  modoForma(null);
});
$("main").addEventListener("click", e => {
  const id = e.target.closest(".lista [data-id]")?.dataset.id;
  const entrega = id && vista().entregas.find(x => x.id === id);
  if (!entrega) return;
  modoForma(entrega);
  if (seccion !== "registro") location.hash = "registro";
  scrollTo(0, 0); $("#forma-titulo").focus({ preventScroll: true });
});

/* ---------- Inventario, historial y reportes ---------- */

$("#abrir-inventario").addEventListener("click", () => {
  const { inventario } = vista();
  for (const p of TIPOS) $(`#i-${p}-hay`).value = inventario[p] ?? "";
  $("#inventario").showModal();
});
$("#inventario-campos").addEventListener("input", e => soloDigitos(e.target));
$("#cerrar-inventario").addEventListener("click", () => $("#inventario").close());
$("#inventario form").addEventListener("submit", () => {
  encolar("/api/inventario", Object.fromEntries(TIPOS.map(p => { const v = $(`#i-${p}-hay`).value; return [p, v === "" ? null : Number(v)]; })));
});
$("#buscar").addEventListener("input", () => pintar());
$("#imprimir").addEventListener("click", () => print());
$("#exportar").addEventListener("click", () => {
  // Un nombre que empiece con = + - @ no debe convertirse en fórmula al abrirlo en Excel.
  const celda = v => { if (typeof v === "string") v = v.replace(/^[=+\-@]/, "'$&"); v = String(v); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const { entregas, inventario } = vista(), grupos = agruparPorZona(entregas), total = sumar(entregas);
  const nombres = TIPOS.map(p => PRODUCTOS[p].nombre), valores = t => TIPOS.map(p => t[p]);
  const filas = [
    ["Zona", "Entregas", ...nombres],
    ...grupos.map(g => [g.zona, g.entregas.length, ...valores(sumar(g.entregas))]),
    ["Entregado", entregas.length, ...valores(total)],
    ["Había", "", ...TIPOS.map(p => inventario[p] ?? "")],
    ["Quedan", "", ...TIPOS.map(p => inventario[p] == null ? "" : inventario[p] - total[p])],
    [],
    ["Zona", "Nombre", ...nombres, "Fecha", "Hora"],
    ...grupos.flatMap(g => [...g.entregas].reverse().map(e => {
      const f = new Date(e.creado);
      return [g.zona, e.nombre, ...valores(e), f.toLocaleDateString("en-CA"), f.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })];
    })),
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

zonas = []; modoForma(null); zonas = null;
irASeccion();
addEventListener("hashchange", irASeccion);
addEventListener("online", sincronizar);
document.addEventListener("visibilitychange", () => { if (!document.hidden) sincronizar(); });
setInterval(() => { if (!document.hidden) sincronizar(); }, 4000);
sincronizar();
