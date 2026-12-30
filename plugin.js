// Copyright (C) 2026 Susejing
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.

// AniFeed: noticias de anime y calendario de emisión semanal, directo en la
// Home de Kino. Datos de MyAnimeList (RSS de noticias) y AniList (horarios de
// emisión, tendencias y próximos estrenos). No necesita tokens ni claves.
// 0.2.0 «La moderna» (Kino 0.9.94): apiVersion 6 → 8 y «catalogOnly» — el
// plugin lista y describe, no reproduce: Kino convierte el botón en «Buscar
// dónde verlo» y busca cada anime en los OTROS plugins de la persona, y su
// resolve nunca se llama (docs #catalog-only). Nuevo export details(ref)
// (apiVersion 8): la ficha completa del anime desde AniList, con sinopsis
// traducida y ids anilist/mal para que Kino la empareje y la enriquezca.
// 0.3.0 «LA PUERTA DE NOTICIAS» (apiVersion 20 vía enhancements): abre la
// puerta de protocolo «noticias» (llamada «list», export proto_noticias_list)
// para que otros plugins (AniJing) lean las noticias ya traducidas. La puerta
// sirve una versión ligera (RSS + títulos y resúmenes, SIN artículos
// completos: la llamada vive bajo un reloj de 10 s) con paquete cacheado 1 h.
// 0.4.0 «LA PUERTA DE EMISIÓN»: segunda puerta «emision» (llamada «dia»,
// export proto_emision_dia): el calendario de AniList de UN día local
// (título, hora local, episodio y portada), cacheado 30 min por día.
// 0.5.3 «LA DESPENSA DEL HOME» (Monitor 22-dic: TIMEOUT home 1.2k, 365 de
// 456 usuarios): (1) el rótulo interno decía «0.4.0» mientras el manifiesto
// ya iba en 0.5.2 (los bumps de firma no lo movieron) — realineado;
// (2) DESPENSA de home: el ensamblado se guarda con fecha dentro (fresca =
// menos de 5 min) y las aperturas repetidas se sirven AL INSTANTE, sin tocar
// la red; si las 4 secciones fallan, se sirve la despensa VIEJA (el
// blindaje de la casa de AniJing 0.9.31); (3) noticias(limite, conCompleto):
// el home solo traduce las 15 que muestra y YA NO baja los 12 artículos
// completos (cada uno son ~6 fetches de traducción por trozos: la ráfaga
// fría del home bajaba de ~120 fetches por apertura, el doble del tope de
// 60 de la llamada, a ~35); el resumen traducido basta en la fila y el
// artículo entero llega al abrir la noticia (episodes, bajo demanda);
// browse «noticias» y la puerta de protocolo quedan intactas;
// (4) el overview de noticias del home se recorta a 600 chars (el artículo
// entero sigue llegando al abrir la noticia: episodes lo trae bajo demanda).
/// <reference path="./kino.d.ts" />

// 0.5.4 «EL RELOJ DE VERDAD» (Monitor 29-dic: TIMEOUT home 908/320 usuarios,
// RUNTIME 30, LOAD 4): (1) TTL DE VERDAD en las puertas — kino.storage.set
// SÍ acepta ttlMs pero SOLO como objeto { ttlMs }: antes viajaba un
// NÚMERO y el set TRONABA en silencio: la puerta jamás guardaba nada.
// congelado; ahora la hora viaja dentro del registro y caduca (noticias
// 60 min, emisión 30 min); (2) fetch con timeoutMs propio de 10 s (un
// AniList colgado ya no se come el reloj de la llamada); (3) HOME_TTL
// 5→15 min (cuatro viajes a AniList/MAL cada 5 min multiplicaban los
// TIMEOUT); (4) search con campana de 8 s y [] honesto (la búsqueda
// global de Kino le da 15 s); (5) el artículo del episodes se traduce
// hasta 6000 chars (el resto del texto queda sin traducir, no colgado).
const VERSION = "0.5.4";

// ---------- utilidades ----------

// QuickJS no tiene fetch: todo pasa por kino.fetch. La respuesta ofrece
// .text() y .json() síncronos. Primera instrucción de toda función async:
// un await (regla de Kino 0.9.49-).

async function fetchTexto(url) {
  await null;
  /* 0.5.4 — timeout propio (10 s): antes el fetch heredaba el tope
   * largo de Kino y una fuente colgada se comía el reloj de la
   * llamada entera (908 TIMEOUT de home en el Monitor). */
  const r = await kino.fetch(url, { timeoutMs: 10000 });
  if (!r.ok) throw new Error("http " + r.status);
  return r.text();
}

async function fetchJson(url, options) {
  await null;
  const o = options || {};
  const r = await kino.fetch(url, Object.assign({ timeoutMs: 10000 }, o));
  if (!r.ok) throw new Error("http " + r.status);
  return r.json();
}

// Zona horaria del usuario (Colombia por defecto).
function offsetUTC() {
  const v = parseInt(String(kino.config.get("utcOffset") || "").trim(), 10);
  return isNaN(v) ? -5 : v;
}

function limpiarHTML(s) {
  return String(s || "")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Hora local (HH:MM) de un momento en segundos Unix UTC.
function horaLocal(seg) {
  const t = new Date((seg + offsetUTC() * 3600) * 1000);
  return ("0" + t.getUTCHours()).slice(-2) + ":" + ("0" + t.getUTCMinutes()).slice(-2);
}

const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

function fechaLocal(seg) {
  const t = new Date((seg + offsetUTC() * 3600) * 1000);
  const meses = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  return DIAS[t.getUTCDay()] + " " + t.getUTCDate() + " " + meses[t.getUTCMonth()];
}

// Inicio (medianoche) del día local de hoy + desplazamiento, en segundos UTC.
function inicioDia(desplazamientoDias) {
  const ahora = new Date(Date.now() + offsetUTC() * 3600000);
  const medianoche = Date.UTC(ahora.getUTCFullYear(), ahora.getUTCMonth(), ahora.getUTCDate());
  return Math.floor(medianoche / 1000) + desplazamientoDias * 86400 - offsetUTC() * 3600;
}

// Día de semana local: 0 = lunes ... 6 = domingo.
function diaSemanaLocal() {
  const ahora = new Date(Date.now() + offsetUTC() * 3600000);
  return (ahora.getUTCDay() + 6) % 7;
}

// ---------- AniList: calendario, tendencias, próximos ----------

const QMEDIA = "id title { romaji english } description(asHtml: false) episodes format status averageScore genres coverImage { extraLarge } startDate { year }";

async function anilist(query, variables) {
  await null;
  const r = await fetchJson("https://graphql.anilist.co", {
    method: "POST",
    body: { json: { query: query, variables: variables } }
  });
  if (!r.data) throw new Error("sin datos");
  return r.data;
}

// Episodios que se emiten entre dos momentos (segundos Unix UTC).
async function emisiones(desdeSeg, hastaSeg) {
  await null;
  const d = await anilist(
    "query ($f: Int, $t: Int) { Page(perPage: 50) { airingSchedules(airingAt_greater: $f, airingAt_lesser: $t, sort: TIME) { airingAt episode media { " + QMEDIA + " } } } }",
    { f: desdeSeg, t: hastaSeg }
  );
  return (d.Page && d.Page.airingSchedules) || [];
}

// Lista de anime con un filtro libre (tendencias, próximos, etc.).
async function listaAnime(filtro, pagina) {
  await null;
  const d = await anilist(
    "query ($p: Int) { Page(page: $p, perPage: 30) { media(" + filtro + ", type: ANIME, isAdult: false) { " + QMEDIA + " } } }",
    { p: pagina }
  );
  return (d.Page && d.Page.media) || [];
}

// Ficha de un anime. La sinopsis (en inglés en AniList) se traduce al
// español; si la traducción falla, queda el original.
async function itemAnime(m) {
  await null;
  const titulo = (m.title && (m.title.romaji || m.title.english)) || "Sin título";
  const sinopsis = limpiarHTML(m.description).slice(0, 450);
  const sinopsisEs = sinopsis ? await traducirSeguro(sinopsis) : "";
  return {
    id: "al" + m.id,
    ref: "anime:" + m.id,
    title: titulo,
    kind: "movie",
    year: m.startDate && m.startDate.year ? m.startDate.year : undefined,
    poster: m.coverImage && m.coverImage.extraLarge ? m.coverImage.extraLarge : undefined,
    overview: sinopsisEs ? "Sinopsis:\n" + sinopsisEs : "Sinopsis:\nSin descripción.",
    genres: (m.genres || []).slice(0, 5),
    rating: m.averageScore ? Math.round(m.averageScore) / 10 : undefined
  };
}

// Un anime con su episodio y hora de emisión, con la info visible y ordenada.
async function itemEmision(e) {
  await null;
  const base = await itemAnime(e.media);
  base.badges = ["Ep " + e.episode, horaLocal(e.airingAt)];
  base.overview = "📺 Episodio " + e.episode + " de " + (e.media.episodes || "?") +
    "\n🕰️ " + fechaLocal(e.airingAt).charAt(0).toUpperCase() + fechaLocal(e.airingAt).slice(1) +
    " a las " + horaLocal(e.airingAt) + " (UTC" + (offsetUTC() >= 0 ? "+" : "") + offsetUTC() + ")" +
    "\n\n" + base.overview;
  return base;
}

// ---------- Noticias de MyAnimeList (RSS), traducidas al español ----------

// Traducción gratuita (Google, endpoint público). Con caché en storage para
// no repetir ni saturar: cada texto se traduce una vez y queda guardado.
function hashCorto(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (((h << 5) + h) + s.charCodeAt(i)) & 0x7fffffff;
  return h.toString(36);
}

async function traducir(texto) {
  await null;
  if (!texto) return "";
  const clave = "tr:" + hashCorto(texto);
  const cache = kino.storage.get(clave);
  if (cache) return cache;
  const r = await fetchJson("https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=es&dt=t&q=" + encodeURIComponent(texto.slice(0, 500)), {});
  const partes = (r && r[0]) || [];
  let salida = "";
  for (let i = 0; i < partes.length; i++) {
    if (partes[i] && partes[i][0]) salida += partes[i][0];
  }
  if (!salida) throw new Error("sin traducción");
  try { kino.storage.set(clave, salida, { ttlMs: 2592000000 }); } catch (e2) { /* cache lleno */ }
  return salida;
}

// Traduce y si algo falla devuelve el original (nunca rompe la fila).
async function traducirSeguro(texto) {
  await null;
  try { return await traducir(texto); } catch (e) { return texto; }
}

// Traduce textos largos por trozos (500 caracteres) en paralelo y los une.
async function traducirLargo(texto) {
  await null;
  const partes = [];
  let resto = String(texto || "");
  while (resto.length > 0) {
    let trozo = resto.slice(0, 500);
    resto = resto.slice(500);
    if (resto.length > 0 && resto[0] !== " ") {
      const corte = trozo.lastIndexOf(" ");
      if (corte > 200) { resto = trozo.slice(corte + 1) + resto; trozo = trozo.slice(0, corte); }
    }
    partes.push(trozo);
  }
  const traducidos = await Promise.all(partes.map((p) => traducirSeguro(p)));
  return traducidos.join(" ");
}

function haceCuanto(fechaRSS) {
  const t = Date.parse(fechaRSS);
  if (isNaN(t)) return "nuevo";
  const h = Math.max(0, Math.floor((Date.now() - t) / 3600000));
  if (h < 1) return "ahora";
  if (h < 24) return "hace " + h + " h";
  return "hace " + Math.floor(h / 24) + " d";
}

// 0.5.3: limite opcional y conCompleto opcional. Con limite N solo se
// traducen las primeras N de la lista (el home muestra 15). Con
// conCompleto === false, ni un artículo completo: el home sirve el resumen
// traducido y el artículo entero llega al abrir la noticia (episodes lo
// trae bajo demanda) — la ráfaga fría del home baja de ~120 fetches a ~35.
// Sin argumentos, todo como siempre (browse «noticias» y la puerta).
async function noticias(limite, conCompleto) {
  await null;
  const xml = await fetchTexto("https://myanimelist.net/rss/news.xml");
  const brutas = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const bloque = m[1];
    const saca = (tag) => {
      const r = bloque.match(new RegExp("<" + tag + ">([\\s\\S]*?)</" + tag + ">"));
      return r ? r[1].trim() : "";
    };
    const titulo = limpiarHTML(saca("title"));
    if (!titulo) continue;
    const desc = limpiarHTML(saca("description"));
    const guid = saca("guid");
    const link = saca("link") || guid;
    let thumb = (bloque.match(/<media:thumbnail>([^<]+)<\/media:thumbnail>/) || [])[1] || "";
    if (!thumb) thumb = (bloque.match(/<media:thumbnail[^>]*url="([^"]+)"/) || [])[1] || "";
    brutas.push({ titulo: titulo, desc: desc, guid: guid, link: link, thumb: thumb, fecha: saca("pubDate") });
  }
  // Título y resumen traducidos en paralelo (la caché evita repetir).
  const activas = (limite && brutas.length > limite) ? brutas.slice(0, limite) : brutas;
  await Promise.all(activas.map(async (b) => {
    b.tituloEs = await traducirSeguro(b.titulo);
    b.descEs = b.desc ? await traducirSeguro(b.desc.slice(0, 450)) : "";
  }));
  // Las 12 más recientes se enriquecen con el artículo completo traducido:
  // es lo que llena la ficha. El resto muestra su resumen. Con caché, esto
  // solo es pesado la primera vez. El home pide conCompleto:false (basta el
  // resumen; el artículo llega al abrir la noticia).
  if (conCompleto !== false) {
    await Promise.all(activas.slice(0, 12).map(async (b) => {
      b.completo = await articuloCompleto(b.guid.replace(/\D+/g, ""));
    }));
  }
  const items = [];
  for (let i = 0; i < activas.length; i++) {
    const b = activas[i];
    const traducida = b.tituloEs !== b.titulo || !!b.completo;
    const nid = b.guid.replace(/\D+/g, "") || String(i);
    // El resumen ya traducido se guarda para el respaldo del artículo completo.
    try { kino.storage.set("notresumen-es:" + nid, b.descEs || b.desc || "", { ttlMs: 172800000 }); } catch (e2) { /* cache llena */ }
    const cuerpo = b.completo || b.descEs || "";
    items.push({
      id: "not-" + nid,
      ref: "noticia:" + nid,
      title: b.tituloEs,
      kind: "movie",
      poster: b.thumb.indexOf("https://") === 0 ? b.thumb : undefined,
      overview: (cuerpo ? "📰 " + cuerpo : "Sin resumen.") +
        "\n\n🌐 Fuente:\n" + b.link +
        "\n\nFuente: MyAnimeList News" + (traducida ? " · traducción automática" : ""),
      badges: [haceCuanto(b.fecha)]
    });
  }
  return items;
}

// ---------- Puerta de protocolo «noticias» (apiVersion 20, enhancements) ----------
// Otros plugins (AniJing y hermanos) piden la puerta «noticias», llamada
// «list». Versión ligera de noticias(): RSS + títulos y resúmenes traducidos,
// SIN los artículos completos (cada llamada vive bajo un reloj de 10 s y las
// 12 fichas largas se lo comen). El paquete entero se guarda 1 h para que las
// llamadas repetidas no toquen la red.
async function noticiasPuerta() {
  await null;
  /* 0.5.4 — TTL DE VERDAD: kino.storage.set acepta ttlMs SOLO como
   * objeto { ttlMs }; antes viajaba un NÚMERO y el set tronaba en
   * silencio: la puerta jamás guardaba nada. La hora ahora viaja
   * dentro del registro y caduca a la hora. */
  const cache = kino.storage.get("notpuerta:v1");
  if (cache) {
    try {
      const guardados = JSON.parse(cache);
      if (guardados && Array.isArray(guardados.items) && guardados.t &&
          Date.now() - guardados.t < 3600000) return guardados.items;
    } catch (e0) { /* cache ilegible: se re-arma */ }
  }
  const xml = await fetchTexto("https://myanimelist.net/rss/news.xml");
  const brutas = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const bloque = m[1];
    const saca = (tag) => {
      const r = bloque.match(new RegExp("<" + tag + ">([\\s\\S]*?)</" + tag + ">"));
      return r ? r[1].trim() : "";
    };
    const titulo = limpiarHTML(saca("title"));
    if (!titulo) continue;
    const desc = limpiarHTML(saca("description"));
    const link = saca("link") || saca("guid");
    let thumb = (bloque.match(/<media:thumbnail>([^<]+)<\/media:thumbnail>/) || [])[1] || "";
    if (!thumb) thumb = (bloque.match(/<media:thumbnail[^>]*url="([^"]+)"/) || [])[1] || "";
    brutas.push({ titulo: titulo, desc: desc, link: link, thumb: thumb, fecha: saca("pubDate") });
  }
  // Solo los 20 primeros, y en paralelo: la traducción ya trae su propia
  // caché eterna, así que la primera llamada es la cara y las demás caen.
  await Promise.all(brutas.slice(0, 20).map(async (b) => {
    b.tituloEs = await traducirSeguro(b.titulo);
    b.descEs = b.desc ? await traducirSeguro(b.desc.slice(0, 300)) : "";
  }));
  const items = brutas.slice(0, 20).map((b) => ({
    title: b.tituloEs,
    texto: b.descEs || b.desc || "",
    enlace: b.link,
    imagen: b.thumb.indexOf("https://") === 0 ? b.thumb : undefined,
    fecha: haceCuanto(b.fecha)
  }));
  try { kino.storage.set("notpuerta:v1", JSON.stringify({ t: Date.now(), items: items })); } catch (e2) { /* cache llena */ }
  return items;
}

// La puerta no recibe argumentos: el manifiesto declara «list» sin «in».
export async function proto_noticias_list(arg) {
  await null;
  return await noticiasPuerta();
}

// ---------- Puerta de protocolo «emision» (apiVersion 20, enhancements) ----------
// El calendario de AniList de UN día local: qué se emite y a qué hora.
// Sin traducción (los títulos van en romaji, como en AniList) para quedar
// muy por debajo del reloj de 10 s; cada día viaja cacheado 30 min.
export async function proto_emision_dia(arg) {
  await null;
  const a = arg || {};
  let dia = Number(a.dia);
  if (!isFinite(dia)) dia = 0;
  dia = Math.max(0, Math.min(6, Math.floor(dia)));
  const clave = "empuerta:v1:" + dia;
  const cache = kino.storage.get(clave);
  if (cache) {
    try {
      const guardados = JSON.parse(cache);
      if (guardados && Array.isArray(guardados.items) && guardados.t &&
          Date.now() - guardados.t < 1800000) return guardados.items;
    } catch (e0) { /* cache ilegible: se re-arma */ }
  }
  const desde = inicioDia(dia);
  const crudos = await emisiones(desde, desde + 86399);
  const items = [];
  for (const e of crudos.slice(0, 24)) {
    const m = e.media || {};
    items.push({
      title: (m.title && (m.title.romaji || m.title.english)) || "Sin título",
      hora: horaLocal(e.airingAt),
      episodio: e.episode ? "Ep " + e.episode : "",
      imagen: m.coverImage && m.coverImage.extraLarge ? m.coverImage.extraLarge : undefined
    });
  }
  try { kino.storage.set(clave, JSON.stringify({ t: Date.now(), items: items })); } catch (e2) { /* cache llena */ }
  return items;
}

// Descarga la página de la noticia y devuelve el artículo completo traducido.
// Vacío si algo falla (la ficha usa entonces el resumen del RSS).
async function articuloCompleto(nid) {
  await null;
  if (!nid) return "";
  const cache = kino.storage.get("notart-es:" + nid);
  if (cache) return cache;
  try {
    const html = await fetchTexto("https://myanimelist.net/news/" + nid);
    const cuerpo = extraerArticulo(html);
    if (cuerpo.length >= 300) {
      const trad = await traducirLargo(cuerpo);
      try { kino.storage.set("notart-es:" + nid, trad, { ttlMs: 172800000 }); } catch (e2) { /* cache llena */ }
      return trad;
    }
  } catch (e) {
    kino.log("artículo falló:", e.code || e.message);
  }
  return "";
}

// Extrae el texto del artículo completo de la página de la noticia en MAL.
// Solo párrafos largos, sin basura de cookies, avisos o pie de página.
function extraerArticulo(html) {
  const paras = [];
  const re = /<p[^>]*>([\s\S]*?)<\/p>/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const t = limpiarHTML(m[1]);
    if (!t || t.length < 60) continue;
    if (t.indexOf("cookie") >= 0 || t.indexOf("privacy") >= 0 || t.indexOf("consent") >= 0 ||
        t.indexOf("Terms of Service") >= 0 || t.indexOf("advertis") >= 0) continue;
    paras.push(t);
  }
  return paras.join("\n\n").slice(0, 2500);
}

// ---------- Categorías (las pestañas de días, como en la app de la captura) ----------

export async function categories() {
  await null;
  const dias = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo"];
  const lista = [
    { id: "cat-hoy", title: "Hoy en emisión", ref: "emision:hoy" },
    { id: "cat-noticias", title: "Noticias de anime", ref: "noticias" },
    { id: "cat-tendencias", title: "En tendencia", ref: "tendencias" },
    { id: "cat-proximos", title: "Próximos estrenos", ref: "proximos" }
  ];
  for (let i = 0; i < 7; i++) {
    lista.push({ id: "cat-dia-" + i, title: dias[i], ref: "emision:" + i });
  }
  return lista;
}

// ---------- Home ----------

export /* v0.5.0 «LAS CUATRO A LA VEZ»: las 4 secciones del Inicio corrían EN
   * SERIE (emisiones → noticias → tendencias → próximos): la SUMA de los
   * 4 viajes de red pasaba del reloj de Kino (1.1k TIMEOUT de home en 7
   * días según el Monitor). Ahora corren EN PARALELO con campana de 8 s
   * (el mismo truco probado de AniJing): la sección que no llega a tiempo
   * se cae del Inicio y Kino recibe lo que haya. Además cada ítem se
   * mapea con chaleco salvavidas: uno malo ya no tumba su fila entera
   * (43 RUNTIME de home en el Monitor). */
function campanaAnifeed(ms) {
  if (!(typeof kino !== "undefined" && kino && typeof kino.sleep === "function")) return null;
  return (async () => {
    const tic = 2000;
    for (let t = 0; t < ms; t += tic) { await kino.sleep(tic); }
  })();
}

async function mapeaSalvo(lista, fn) {
  const rtas = await Promise.all((lista || []).map(async (x) => {
    try { return await fn(x); } catch (e) { kino.log("item falló, se omite:", (e && e.message) || e); return null; }
  }));
  return rtas.filter(Boolean);
}

// ---------- Despensa del home (0.5.3) ----------
// El ensamblado se guarda con la fecha DENTRO y TTL largo: «fresca» es de
// menos de 5 min. Una apertura repetida se sirve al instante (0 fetches);
// si la red falla en las 4 secciones, la copia vieja se sirve igual
// (blindaje). Guard de 48000 chars: si no cabe, no se guarda y no pasa nada.
const HOME_KEY = "anifeed:home:v1";
/* 0.5.4 — 15 min (antes 5): el home en frío son 4 viajes a AniList y
 * MyAnimeList; pedirlos cada 5 min multiplica los TIMEOUT. */
const HOME_TTL = 900000;
const HOME_MAX = 48000;

function homeDe() {
  try {
    const cruda = kino.storage.get(HOME_KEY);
    if (!cruda) return null;
    const rec = JSON.parse(cruda);
    if (!rec || !Array.isArray(rec.filas)) return null;
    return rec;
  } catch (e) { return null; }
}

function homeGuarda(filas) {
  try {
    const json = JSON.stringify({ t: Date.now(), filas: filas });
    if (json.length > HOME_MAX) { kino.log("home: despensa grande, no se guarda"); return; }
    kino.storage.set(HOME_KEY, json, { ttlMs: 2592000000 });
  } catch (e) { /* despensa llena */ }
}

// El overview de las noticias DEL HOME viaja recortado: el artículo entero
// llega al abrir la noticia (episodes lo trae bajo demanda). browse sirve
// el overview completo, como siempre.
function noticiaLigera(it) {
  if (!it || !it.overview) return it;
  return Object.assign({}, it, { overview: String(it.overview).slice(0, 600) });
}

export async function home() {
  await null;
  const recuerdo = homeDe();
  if (recuerdo && Date.now() - recuerdo.t < HOME_TTL) return recuerdo.filas;

  const campana = campanaAnifeed(8000);
  const conCampana = (promesa) => campana ? Promise.race([promesa, campana.then(() => null)]) : promesa;

  const seccionEmisiones = (async () => {
    try {
      const hoy = await emisiones(inicioDia(0), inicioDia(1) - 1);
      if (!hoy.length) return null;
      return {
        id: "hoy",
        title: "Hoy en emisión",
        genre: "anime",
        items: (await mapeaSalvo(hoy, itemEmision)).slice(0, 30),
        ref: "emision:hoy"
      };
    } catch (e) { kino.log("home: emisiones falló:", e.code || e.message); return null; }
  })();

  const seccionNoticias = (async () => {
    try {
      const n = await noticias(15, false);
      if (!n.length) return null;
      return {
        id: "noticias",
        title: "Noticias de anime",
        genre: "noticias",
        items: n.slice(0, 15).map(noticiaLigera),
        ref: "noticias"
      };
    } catch (e) { kino.log("home: noticias falló:", e.code || e.message); return null; }
  })();

  const seccionTendencias = (async () => {
    try {
      const t = await listaAnime("sort: TRENDING_DESC", 1);
      if (!t.length) return null;
      return {
        id: "tendencias",
        title: "En tendencia",
        genre: "anime",
        items: (await mapeaSalvo(t, itemAnime)).slice(0, 20),
        ref: "tendencias"
      };
    } catch (e) { kino.log("home: tendencias falló:", e.code || e.message); return null; }
  })();

  const seccionProximos = (async () => {
    try {
      const p2 = await listaAnime("status: NOT_YET_RELEASED, sort: POPULARITY_DESC", 1);
      if (!p2.length) return null;
      return {
        id: "proximos",
        title: "Próximos estrenos",
        genre: "anime",
        items: (await mapeaSalvo(p2, itemAnime)).slice(0, 20),
        ref: "proximos"
      };
    } catch (e) { kino.log("home: próximos falló:", e.code || e.message); return null; }
  })();

  const [a, b, c, d] = await Promise.all([
    conCampana(seccionEmisiones),
    conCampana(seccionNoticias),
    conCampana(seccionTendencias),
    conCampana(seccionProximos),
  ]);
  const filas = [a, b, c, d].filter(Boolean);
  if (filas.length) {
    homeGuarda(filas);
    return filas;
  }
  if (recuerdo) {
    kino.log("home: la red falló, se sirve la despensa vieja");
    return recuerdo.filas;
  }
  return [];
}

// ---------- Ver más ----------

export async function browse(ref, cursor) {
  await null;
  if (ref === "noticias") {
    return { items: await noticias() };
  }
  if (ref === "tendencias" || ref === "proximos") {
    const pagina = parseInt(cursor || "1", 10) || 1;
    const filtro = ref === "tendencias"
      ? "sort: TRENDING_DESC"
      : "status: NOT_YET_RELEASED, sort: POPULARITY_DESC";
    const medios = await listaAnime(filtro, pagina);
    const items = await Promise.all(medios.map(itemAnime));
    if (medios.length >= 30) {
      return { items: items, next: String(pagina + 1) };
    }
    return { items: items };
  }
  if (ref === "emision:hoy") {
    const es = await emisiones(inicioDia(0), inicioDia(1) - 1);
    return { items: await Promise.all(es.map(itemEmision)) };
  }
  if (ref.indexOf("emision:") === 0) {
    const n = parseInt(ref.slice(9), 10);
    if (!isNaN(n) && n >= 0 && n < 7) {
      const hoy = diaSemanaLocal();
      const delta = (n - hoy + 7) % 7;
      const es = await emisiones(inicioDia(delta), inicioDia(delta + 1) - 1);
      return { items: await Promise.all(es.map(itemEmision)) };
    }
  }
  return { items: [] };
}

// ---------- Búsqueda ----------

export async function search(query) {
  await null;
  /* 0.5.4 — campana de 8 s y error honesto: la búsqueda global de Kino
   * le da 15 s a esta llamada; un AniList colgado la reventaba. */
  try {
    const cam = campanaAnifeed(8000);
    const d = await Promise.race([
      anilist(
        "query ($s: String) { Page(perPage: 20) { media(search: $s, type: ANIME, isAdult: false) { " + QMEDIA + " } } }",
        { s: query.q }
      ),
      cam ? cam.then(() => null) : Promise.resolve(null)
    ]);
    if (!d) return [];
    return await Promise.all(((d.Page && d.Page.media) || []).map(itemAnime));
  } catch (e) {
    kino.log("search falló:", (e && (e.code || e.message)) || e);
    return [];
  }
}

// ---------- Episodios: la noticia completa ----------

// Al abrir una noticia, Kino pide sus episodios: el único episodio es
// «📰 Leer la noticia completa», con el artículo entero traducido (bajo
// demanda, solo para la noticia que la persona abre, con caché).
export async function episodes(ref) {
  await null;
  if (ref.indexOf("noticia:") === 0) {
    const nid = ref.slice(8);
    const url = "https://myanimelist.net/news/" + nid.replace(/\D+/g, "");
    let texto = kino.storage.get("notart-es:" + nid);
    if (!texto) {
      let cuerpo = "";
      let espanol = false;
      try {
        const html = await fetchTexto(url);
        cuerpo = extraerArticulo(html);
      } catch (e) {
        kino.log("episodios: artículo falló:", e.code || e.message);
      }
      if (cuerpo.length < 300) {
        // Respaldo: el resumen ya traducido que se guardó al listar noticias.
        cuerpo = kino.storage.get("notresumen-es:" + nid) || "No se pudo cargar la noticia.";
        espanol = true;
      }
      texto = espanol ? cuerpo : await traducirLargo(cuerpo.slice(0, 6000));
      try { kino.storage.set("notart-es:" + nid, texto, { ttlMs: 172800000 }); } catch (e2) { /* cache llena */ }
    }
    return {
      episodes: [{
        season: 1,
        number: 1,
        ref: "notexto:" + nid,
        title: "📰 Leer la noticia completa",
        overview: texto + "\n\n🌐 Fuente:\n" + url + "\n\nFuente: MyAnimeList News · traducción automática"
      }]
    };
  }
  return { episodes: [] };
}

// ---------- Ficha completa (apiVersion 8, Kino 0.9.54+) ----------

// Kino pide details(ref) al abrir la ficha de un ítem movie. Para animes:
// la ficha completa desde AniList (sinopsis traducida, banner, ids anilist/
// mal para el emparejamiento de Kino). Para noticias: null (la ficha ya trae
// el artículo en su overview). Si AniList falla: null, sin romper la ficha.
const QDETALLE = "id idMal title { romaji english } description(asHtml: false) genres averageScore startDate { year } coverImage { extraLarge } bannerImage";

export async function details(ref) {
  await null;
  const r = /^anime:(\d+)$/.exec(String(ref || ""));
  if (!r) return null;
  let d;
  try {
    d = await anilist(
      "query ($id: Int) { Media(id: $id, type: ANIME) { " + QDETALLE + " } }",
      { id: parseInt(r[1], 10) }
    );
  } catch (e) { return null; }
  const m = d && d.Media;
  if (!m) return null;
  const titulo = (m.title && (m.title.romaji || m.title.english)) || "";
  const sinopsis = limpiarHTML(m.description).slice(0, 600);
  const sinopsisEs = sinopsis ? await traducirSeguro(sinopsis) : "";
  return {
    title: titulo || undefined,
    poster: m.coverImage && m.coverImage.extraLarge ? m.coverImage.extraLarge : undefined,
    backdrop: m.bannerImage || undefined,
    overview: sinopsisEs || sinopsis || undefined,
    ids: { anilist: m.id, mal: m.idMal || undefined },
    genres: (m.genres || []).slice(0, 5),
    year: m.startDate && m.startDate.year ? String(m.startDate.year) : undefined,
    rating: m.averageScore ? Math.round(m.averageScore) / 10 : undefined
  };
}

// ---------- Reproducción ----------

// Las fichas de AniFeed son informativas (horarios y noticias): no hay
// video. Al tocar "ver" se explica amablemente en lugar de fallar raro.
export async function resolve(ref) {
  await null;
  throw kino.error("not_found", "sin video", { userMessage: "Esta ficha es informativa, no tiene video." });
}

