"use strict";
// Данные лежат зашифрованными. Ключ приходит в адресе после «#»: эту часть браузер на сервер не отправляет.
const $ = id => document.getElementById(id);
const FEED_STEP = 7;
const STALE_MS = 10 * 60 * 1000;
const KINDS = [["fact", "Факты"], ["claim", "Высказывания"], ["view", "Трактовки и прогнозы"]];
const state = { day: "", cat: "all", mode: "day", opened: new Set(), feedDays: FEED_STEP };
const loaded = new Map();
let INDEX, cryptoKey, keyText, drawing = 0, checkedAt = Date.now();

// ---------- данные ----------
class KeyError extends Error {}

async function importKey(text) {
  if (!/^[\w-]{43}$/.test(text || "")) throw new KeyError();
  const raw = Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/") + "="), c => c.charCodeAt(0));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
}
async function read(name, version) {
  const r = await fetch(`data/${name}.bin${version ? "?v=" + version : ""}`, { cache: version ? "default" : "no-cache" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const bytes = await r.arrayBuffer();
  let packed;
  try {
    packed = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: new TextEncoder().encode(name) }, cryptoKey, bytes.slice(12));
  } catch { throw new KeyError(); }
  return new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
}
function loadDay(day) {
  if (!loaded.has(day.date)) {
    const request = read(day.date, day.v);
    request.catch(() => loaded.delete(day.date));  // чтобы «Попробовать ещё раз» действительно пробовало
    loaded.set(day.date, request);
  }
  return loaded.get(day.date);
}

// ---------- карточки ----------
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in node ? node[k] = v : node.setAttribute(k, v);
  node.append(...children.filter(c => c !== null && c !== undefined && c !== ""));
  return node;
}
const plural = (n, one, few, many) => {
  const d = n % 10, h = n % 100;
  return n + " " + (d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many);
};
const isWeb = url => /^https?:\/\//.test(url || "");
const link = s => el("a", { href: isWeb(s.url) ? s.url : "#", target: "_blank", rel: "noopener noreferrer" }, s.label);

function labelled(sources) {
  const seen = {};
  return sources.map(s => {
    const n = seen[s.publisher] = (seen[s.publisher] || 0) + 1;
    return { ...s, label: n === 1 ? s.publisher : `${s.publisher} ${n}` };
  });
}
function trust(s) {
  if (!s.points) return null;
  const p = el("p", { className: "trust" });
  if (s.confirmed_by <= 1) p.append(el("b", {}, "Пока один источник"));
  else p.append(plural(s.confirmed_by, "источник", "источника", "источников"));
  if (s.dispute) p.append(" · ", el("b", {}, "версии расходятся"));
  return p;
}
function points(s) {
  const out = [];
  if (s.dispute) out.push(el("p", { className: "dispute" }, el("b", {}, "Где расходятся: "), s.dispute));
  for (const [kind, name] of KINDS) {
    const list = s.points.filter(p => p.kind === kind);
    if (!list.length) continue;
    out.push(el("p", { className: "kind " + kind }, name), el("ul", { className: "points" }, ...list.map(p => el("li", {},
      p.who ? el("b", {}, p.who + ": ") : null, p.text,
      p.publishers.length ? el("span", {}, " " + (p.publishers.length === 1 && kind === "fact" ? "только " : "") + p.publishers.join(", ")) : null))));
  }
  return out;
}
function card(s) {
  const text = el("div", {}, el("h3", {}, s.title), s.summary ? el("p", { className: "lead" }, s.summary) : null, trust(s),
    s.trailer && isWeb(s.trailer.url) ? el("p", { className: "trailer" }, link({ url: s.trailer.url, label: "▶ Трейлер" }), el("span", {}, ` ${s.trailer.publisher}`)) : null);
  const top = el("div", { className: "top" }, text);
  if (isWeb(s.image)) {
    const img = el("img", { alt: "", loading: "lazy" });
    img.onerror = () => img.remove();
    img.src = s.image;
    top.append(img);
  }
  const body = s.points ? points(s) : (s.details || []).map(p => el("p", {}, p));
  return el("article", { className: "card" }, top, el("details", {}, el("summary", {}, "Подробнее"), ...body,
    el("div", { className: "links" }, ...labelled(s.sources).map(link))));
}
function section(day, cat, everything) {
  const all = day.sections[cat.id] || [];
  if (!all.length) return null;
  const key = day.date + cat.id, open = everything || state.opened.has(key);
  const node = el("section", {}, el("h2", {}, `${cat.emoji} ${cat.name}`), ...(open ? all : all.slice(0, cat.show)).map(card));
  const rest = all.length - cat.show;
  if (rest > 0 && !everything) node.append(el("button", { className: "more", "aria-expanded": open,
    onclick: () => { open ? state.opened.delete(key) : state.opened.add(key); render(true); } },
    open ? "Свернуть" : `Показать ещё ${rest}`));
  return node;
}

// ---------- экран ----------
const note = text => el("p", { className: "note" }, text);

function showError(error) {
  const byKey = error instanceof KeyError;
  $("main").replaceChildren(note(!byKey ? "Не получилось загрузить новости. Проверь интернет."
    : keyText ? "Ключ в ссылке не подходит. Открой страницу кнопкой из последнего сообщения бота."
    : "Страница зашифрована. Открой её кнопкой из сообщения бота: в той ссылке есть ключ."));
  if (!byKey) $("main").append(el("button", { className: "more", onclick: () => location.reload() }, "Попробовать ещё раз"));
}
function dayView(day, info, cats) {
  const parts = cats.map(c => section(day, c, false)).filter(Boolean);
  const problems = day.problems.length ? ` Проблемы выпуска: ${day.problems.join("; ")}.` : "";
  return [...(parts.length ? parts : [note("В этом выпуске таких новостей нет.")]),
    note(`Выбрано из ${plural(day.candidates, "публикации", "публикаций", "публикаций")}. Пересказ сделан ИИ, важное сверяй по ссылкам.${problems}`)];
}
function feedView(days, infos, more, cats) {
  const out = days.flatMap((d, i) => [el("h2", { className: "day" }, infos[i].label),
    ...cats.map(c => section(d, c, state.cat !== "all")).filter(Boolean)]);
  if (!out.length) out.push(note("Таких новостей пока не было."));
  if (more) out.push(el("button", { className: "more", onclick: () => { state.feedDays += FEED_STEP; render(true); } }, "Показать более ранние дни"));
  return out;
}
function drawBar(index) {
  $("dates").hidden = state.mode === "feed";
  $("day").value = state.day;
  $("older").disabled = index === INDEX.days.length - 1;
  $("newer").disabled = index === 0;
  document.querySelectorAll("[data-mode]").forEach(b => b.setAttribute("aria-pressed", b.dataset.mode === state.mode));
  document.querySelectorAll("[data-cat]").forEach(b => b.setAttribute("aria-pressed", b.dataset.cat === state.cat));
}
async function render(keepScroll) {
  const mine = ++drawing, y = scrollY;
  const cats = INDEX.categories.filter(c => state.cat === "all" || c.id === state.cat);
  const index = INDEX.days.findIndex(d => d.date === state.day), info = INDEX.days[index];
  drawBar(index);
  saveHash(index);
  let view;
  try {
    if (state.mode === "day") view = dayView(await loadDay(info), info, cats);
    else {
      const found = INDEX.days.filter(d => cats.some(c => d.counts[c.id])), infos = found.slice(0, state.feedDays);
      view = feedView(await Promise.all(infos.map(loadDay)), infos, found.length > infos.length, cats);
    }
  } catch (error) { if (mine === drawing) showError(error); return; }
  if (mine !== drawing) return;  // пока грузилось, выбрали другое
  $("main").replaceChildren(...view);
  scrollTo(0, keepScroll ? y : 0);
}
function go(change) { Object.assign(state, change, { feedDays: FEED_STEP }); render(false); }

// Последний выпуск в адрес не пишем: сохранённая закладка должна открывать сегодняшний, а не тот день.
function saveHash(index) {
  const p = new URLSearchParams({ k: keyText });
  if (index > 0) p.set("day", state.day);
  if (state.cat !== "all") p.set("cat", state.cat);
  if (state.mode !== "day") p.set("mode", state.mode);
  history.replaceState(null, "", "#" + p);
}
async function start() {
  const p = new URLSearchParams(location.hash.slice(1));
  keyText = p.get("k") || "";
  try {
    cryptoKey = await importKey(keyText);
    INDEX = await read("index");
  } catch (error) { showError(error); return; }
  state.day = INDEX.days.some(d => d.date === p.get("day")) ? p.get("day") : INDEX.days[0].date;
  if (INDEX.categories.some(c => c.id === p.get("cat"))) state.cat = p.get("cat");
  if (p.get("mode") === "feed") state.mode = "feed";
  $("day").append(...INDEX.days.map(d => el("option", { value: d.date }, d.label)));
  $("day").onchange = e => go({ day: e.target.value });
  const step = n => { const d = INDEX.days[INDEX.days.findIndex(x => x.date === state.day) + n]; if (d) go({ day: d.date }); };
  $("older").onclick = () => step(1);
  $("newer").onclick = () => step(-1);
  document.querySelectorAll("[data-mode]").forEach(b => b.onclick = () => go({ mode: b.dataset.mode }));
  $("chips").append(el("button", { "data-cat": "all" }, "Все"), ...INDEX.categories.map(c => el("button", { "data-cat": c.id }, `${c.emoji} ${c.short}`)));
  document.querySelectorAll("[data-cat]").forEach(b => b.onclick = () => { go({ cat: b.dataset.cat }); b.scrollIntoView({ inline: "center", block: "nearest" }); });
  $("bar").hidden = false;
  render(false);
}
// Вкладка могла остаться открытой со вчера: вернулись к ней — проверяем, нет ли нового выпуска.
document.addEventListener("visibilitychange", async () => {
  if (document.hidden || !INDEX || Date.now() - checkedAt < STALE_MS) return;
  checkedAt = Date.now();
  try { if ((await read("index")).days[0].date !== INDEX.days[0].date && state.day === INDEX.days[0].date) location.reload(); } catch { /* нет сети — останемся на том, что есть */ }
});
addEventListener("hashchange", () => location.reload());  // вставили полную ссылку в уже открытую страницу
start();
