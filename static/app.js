"use strict";
// Gaia DR4 residual images: visual classification front end (no build step, no dependencies).
// Works with app.py (labels saved on the server) or as static files (labels in localStorage; export/import by file).

const APP_VERSION = "0.4.0";   // must match APP_VERSION in app.py: an older running server lacks newer endpoints
const PKG = "package/";
const ATLAS = "https://seawander.github.io/diskatlas/";
const N = 102, PIX = 0.03, PLANE = N * N;
// maps16.npy: one record per star = scale (float32) | flux, error (float16, x scale) | n_obs (uint16) | segregation mask (uint8)
const MAPS = "maps16.npy", REC = 4 + 2 * PLANE * 2 + PLANE * 2 + PLANE, O_FE = 4, O_NOBS = O_FE + 4 * PLANE, O_SEG = O_NOBS + 2 * PLANE;
const HALF = (() => {   // float16 bit pattern -> float32
  const t = new Float32Array(65536);
  for (let h = 0; h < 65536; h++) {
    const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023;
    t[h] = e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15);
  }
  return t;
})();
// classes are stored by key; the label is what the buttons show
const CLASSES = [["disk", "disk"], ["ambient", "ambient"], ["contamination", "contamination (companion, leak from a nearby star)"], ["non-detection", "non-detection"], ["evolved", "evolved"]];
const CKEYS = CLASSES.map((c) => c[0]);
const classLabel = (v) => (v == null || v === "" ? "—" : CKEYS.includes(v) ? v : `old class ${v}`);
const MORPH = ["ring", "gap/cavity", "spiral", "one-sided", "inclined/edge-on", "arc", "multiple peaks", "asymmetric", "compact (<0.2″)", "extended (>0.5″)"];
const EXTMATCH = ["matches", "partly matches", "does not match", "no usable external image"];
// catalogue memberships (manifest columns): selectable sample chips, shown per star
const TAGS = [["in_garufi", "Garufi+26"], ["in_stapper", "Stapper+26"], ["in_blakely27", "Blakely+27"], ["in_diskatlas", "disk atlas"], ["in_H373", "H373"], ["in_ALMA_disks", "ALMA"], ["in_SPHERE_irdis_dpi", "SPHERE"], ["in_master_TD", "master TD"], ["in_resTD", "res TD"], ["in_resexcess", "res excess"], ["in_peterpan", "Peter Pan"], ["in_DR4_exoplanet", "DR4 exoplanet"], ["in_hot_subdwarf", "hot subdwarf"]];
// memberships shown per star and offered as parameter-plot samples: the sample tags plus DZSBM, which is a property rather than a sample
// CMD + RVS groups (cmd_group, all 7.04 M stars; rule in the flags-row title in index.html): properties like DZSBM, shown as memberships and as flags
// CMD group v3 (cmd_group, all 7.04 M stars; rules in the type-row title in index.html): the "type" row of chips, a star is kept if its
// group is selected; also shown as a membership chip and offered as parameter-plot samples
// temporary tags from imported source_id lists (import a csv with a source_id or dr4_source_id column): kept for this browser tab only
// (sessionStorage), shown at the end of include/exclude with an x to delete; never sent to the server
const USERTAGS = [];   // { key, name, ids: [source_id strings], missing }
function addUserTag(name, ids, missing) {
  let key = "utag_" + name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 40); while (TAGS.some(([t]) => t === key)) key += "_";
  const set = new Set(ids); for (const s of S.all) s[key] = set.has(s.source_id) ? "True" : "False";
  TAGS.push([key, "my: " + name]); MEMB.splice(MEMB.length, 0, [key, "my: " + name]); USERTAGS.push({ key, name, ids, missing });
  S.tagOn.add(key); saveUserTags(); return key;
}
function removeUserTag(key) {
  const i = USERTAGS.findIndex((u) => u.key === key); if (i < 0) return; USERTAGS.splice(i, 1);
  for (const A of [TAGS, MEMB]) { const j = A.findIndex(([t]) => t === key); if (j >= 0) A.splice(j, 1); }
  for (const s of S.all) delete s[key]; S.tagOn.delete(key); S.tagEx.delete(key);
  if (S.tagOn.size === 0) TAGS.forEach(([c]) => { if (!S.tagEx.has(c)) S.tagOn.add(c); });   // deleting the only included tag would otherwise list nothing
  saveUserTags(); saveChips(); if (S.cur) renderStarText();
}
const saveUserTags = () => sessionStorage.setItem("ric_usertags", JSON.stringify(USERTAGS.map(({ name, ids, missing }) => ({ name, ids, missing }))));
const restoreUserTags = () => { for (const u of JSON.parse(sessionStorage.getItem("ric_usertags") || "[]")) addUserTag(u.name, u.ids, u.missing); };
// a csv that lists stars (not a labels file): { ids } with its source_ids read as strings (19-digit ids stay exact), { error } when
// it names stars but cannot be used, or null for a labels file (it has primary_class). Accepts a BOM and ; or tab separators (spreadsheet exports)
function idsFromCSV(text) {
  text = text.replace(/^\ufeff/, ""); const first = text.trimStart().split(/\r?\n/, 1)[0];
  const sep = [",", ";", "\t"].map((c) => [c, first.split(c).length]).sort((x, y) => y[1] - x[1])[0][0];
  const lines = text.trim().split(/\r?\n/), head = lines[0].split(sep).map((h) => h.trim().replace(/^"|"$/g, "").toLowerCase());
  if (head.includes("primary_class")) return null;
  const col = ["dr4_source_id", "source_id"].map((c) => head.indexOf(c)).find((i) => i >= 0);
  if (col === undefined) return { error: `no source_id or dr4_source_id column; the header is: ${head.slice(0, 8).join(", ")}${head.length > 8 ? ", ..." : ""}` };
  const rows = sep === "," ? parseCSV(text).map((r) => String(r[Object.keys(r)[col]] ?? "")) : lines.slice(1).map((l) => l.split(sep)[col] ?? "");
  const vals = rows.map((x) => x.trim().replace(/^"|"$/g, "")).filter((x) => x !== "");
  if (vals.some((x) => /^\d(\.\d+)?e\+?\d+$/i.test(x))) return { error: "the source_ids are in E+18 notation (a spreadsheet rounded them, e.g. 4.48212E+18), so the stars cannot be identified; import the csv as exported, without saving it in a spreadsheet" };
  return { ids: [...new Set(vals.filter((x) => /^\d{1,20}$/.test(x)))] };
}
const GROUPS = [["giant", "giant"], ["hotlum", "hot luminous"], ["dwarf", "dwarf/PMS"], ["sdob", "hot subdwarf", "hot subdwarf (Culpan)"], ["wd", "white dwarf"], ["unknown", "unknown"]];
const grpLab = ([, g, lab]) => lab || g;
const MEMB = [...TAGS, ["in_DZSBM", "young star (DZSBM)"], ...GROUPS.filter(([k]) => k !== "unknown").map((G) => ["grp_" + G[0], grpLab(G) + (G[2] ? "" : " (CMD)")])];
const addGroup = (s) => { for (const [k, g] of GROUPS) s["grp_" + k] = (s.cmd_group || "unknown") === g ? "True" : "False"; return s; };
// extension points for static/private.js (local server only; build_site.py does not publish it): it may add to TAGS and MEMB,
// HOOK.names (manifest columns searched by name), HOOK.evidence ((star, kv) => nodes for the External evidence card),
// HOOK.overlay ((ctx, star, sx, sy, lim, opt) => draws on the residual image) and HOOK.opts (option ids that redraw)
const HOOK = { names: [], evidence: [], overlay: [], opts: [] };
// flags (not samples): each is any / only / none in the Classify filters. contaminant = w_cont, or a most likely contaminating source in cont_*
const FLAGS = [["young", "young star", (s) => yes(s.in_DZSBM)], ["cont", "contaminant", (s) => yes(s.w_cont) || (s.cont_source_id ?? "") !== ""], ["nss", "NSS", (s) => num(s.non_single_star) > 0]];
const SNR_STEPS = ["none", "-3", "0", "3", "5", "10", "15"];   // "none": every observed pixel (negative flux too); "-3": SNR >= -3; "0": flux >= 0

const ge = (id) => document.getElementById(id);   // not "$": jQuery (needed by the Aladin Lite v2 fallback) claims it
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) { if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v); }
  for (const c of kids) e.append(c instanceof Node ? c : document.createTextNode(c ?? ""));
  return e;
};
const num = (v) => (v === "" || v == null ? NaN : +v);
const fmt = (v, d = 2) => (Number.isFinite(num(v)) ? num(v).toFixed(d) : "n/a");
const noRuweNSS = (s) => !Number.isFinite(num(s.ruwe)) && num(s.non_single_star) > 0;   // DR4 gives no RUWE for non-single-star (NSS) solutions
const NC = { cache: "no-cache" };   // package files: always revalidate (GitHub Pages lets browsers reuse them for 10 min; unchanged files come back as 304)
const yes = (v) => v === "True" || v === "true" || v === true;
const LUT = Array.from({ length: 256 }, (_, i) => [0, 2, 4].map((o) => parseInt(MAGMA_HEX.substr(i * 6 + o, 2), 16)));
const FONT = "13px sans-serif";

// ---------------- state ----------------
const S = {
  server: false, annotator: "", stars: [], byId: new Map(), ext: new Map(), records: [], mapOffset: 0, sed: {}, bg: [],
  maps: new Map(), queue: [], pos: 0, cur: null, shownAt: 0, spent: new Map(),
  view: "classify", tagOn: new Set(), tagEx: new Set(), tagAnd: false, flag: {}, typeOff: new Set(),
};
const PK = () => "pending_" + S.annotator;   // labels not yet acknowledged by the server, per annotator
const LS = (k, v) => (v === undefined ? JSON.parse(localStorage.getItem("ric_" + k) || "null") : localStorage.setItem("ric_" + k, JSON.stringify(v)));

// ---------------- CSV ----------------
function parseCSV(text) {
  const rows = []; let row = [], f = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  const head = rows.shift();
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}
const CSV_COLS = ["source_id", "annotator", "stage", "timestamp", "primary_class", "morph_tags", "external_match", "comment", "blind", "time_spent_s", "app_version", "display", "ext_snapshot"];
const sortKeysJSON = (o) => JSON.stringify(Object.keys(o || {}).sort().reduce((a, k) => ((a[k] = o[k]), a), {})).replace(/":/g, '": ').replace(/,"/g, ', "');
function csvCell(v) { v = v == null ? "" : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
function toCSV(records) {   // same layout as app.py to_csv (used in static mode)
  const lines = [CSV_COLS.join(",")];
  for (const r of latestRecords(records)) {
    const row = { ...r, morph_tags: (r.morph_tags || []).join(";"), display: sortKeysJSON(r.display), blind: r.blind == null ? "" : String(!!r.blind) };
    lines.push(CSV_COLS.map((c) => csvCell(row[c])).join(","));
  }
  return lines.join("\n") + "\n";
}

// ---------------- labels ----------------
const rkey = (r) => `${r.source_id}|${r.annotator}|${r.stage}`;
function latestRecords(records) {
  const best = new Map();
  for (const r of records) { const k = rkey(r), b = best.get(k); if (!b || String(r.timestamp) >= String(b.timestamp)) best.set(k, r); }
  return [...best.values()].sort((a, b) => (a.source_id < b.source_id ? -1 : a.source_id > b.source_id ? 1 : a.annotator < b.annotator ? -1 : a.annotator > b.annotator ? 1 : a.stage - b.stage));
}
let LATEST = new Map();
function reindex() { LATEST = new Map(latestRecords(S.records).map((r) => [rkey(r), r])); }
function indexOne(r) { const k = rkey(r), b = LATEST.get(k); if (!b || String(r.timestamp) >= String(b.timestamp)) LATEST.set(k, r); }
const lab = (sid, stage, ann = S.annotator) => LATEST.get(`${sid}|${ann}|${stage}`);
const finalLab = (sid, ann = S.annotator) => lab(sid, 2, ann) || lab(sid, 1, ann);
const isLabelled = (sid) => { const r = lab(sid, 1); return !!(r && r.primary_class); };

async function saveRecord(rec) {
  S.records.push(rec); indexOne(rec); LS("records_" + S.annotator, S.records.filter((r) => r.annotator === S.annotator));
  if (!S.server) { setSave("saved (browser)"); return; }
  const pend = LS(PK()) || []; pend.push(rec); LS(PK(), pend); await flushPending();
}
async function flushPending() {
  const pend = LS(PK()) || []; if (!pend.length) return;
  try { await post("api/labels", pend); LS(PK(), []); setSave(`saved ${new Date().toLocaleTimeString()}`); }
  catch (e) {
    if (e.status === 409 || e.status === 403) { LS(PK(), []); setSave("refused: " + e.message); }
    else if (e.status === 401) { setSave("logged out: label kept in browser, log in again"); showLogin().then(flushPending); }
    else setSave(e.status ? "server error, kept in browser" : `offline: ${pend.length} label(s) kept in browser`);
  }
}
function setSave(t) { ge("savestate").textContent = t; }
async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || (r.status === 404 ? "the running app.py is too old, restart it" : "HTTP " + r.status)), { status: r.status, j });
  return j;
}

// ---------------- encrypted static site (builder/build_site.py) ----------------
// package/crypto.json present: the files that name stars are AES-GCM encrypted with a key derived from the password
// (PBKDF2-SHA256); a wrong password fails the check value. The derived key is kept in localStorage until log out.
const ENC = { cfg: null, key: null };
const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64e = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
async function deriveKey(pw) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: b64d(ENC.cfg.salt), iterations: ENC.cfg.iter }, base, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
}
const unseal = (key, u) => crypto.subtle.decrypt({ name: "AES-GCM", iv: u.slice(0, 12) }, key, u.slice(12));
const keyOK = (key) => unseal(key, b64d(ENC.cfg.check)).then(() => true, () => false);
async function savedKey() {
  const k = LS("key"); if (!k) return null;
  const key = await crypto.subtle.importKey("raw", b64d(k), "AES-GCM", true, ["decrypt"]).catch(() => null);
  return key && (await keyOK(key)) ? key : null;   // a rebuilt site has a new salt: log in again
}
// a package file as text, decrypted when the site encrypts it
async function pkgText(name) {
  if (!(ENC.cfg && ENC.cfg.files.includes(name))) { const r = await fetch(PKG + name, NC); if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`); return r.text(); }
  const r = await fetch(PKG + name + ".enc", NC); if (!r.ok) throw new Error(`${name}.enc: HTTP ${r.status}`);
  const plain = await unseal(ENC.key, new Uint8Array(await r.arrayBuffer()));
  return new Response(new Blob([plain]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

// ---------------- data loading ----------------
async function loadAll() {
  try { const c = await (await fetch("api/config")).json(); S.server = !!c.server; S.annotator = c.annotator; S.serverVersion = c.app_version; } catch (e) { S.server = false; }
  if (S.server && S.serverVersion !== APP_VERSION) alert(`The running app.py is version ${S.serverVersion}, this page is ${APP_VERSION}. Restart app.py (stop it with Ctrl+C and start it again), otherwise saving, deleting and login may not work.`);
  if (!S.server) {
    ENC.cfg = await fetch(PKG + "crypto.json", NC).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    S.annotator = LS("annotator");
    if (ENC.cfg && !(ENC.key = await savedKey())) S.annotator = null;
  }
  if (!S.annotator) S.annotator = await showLogin();
  const old = LS("pending"); if (old && old.length) { LS(PK(), [...(LS(PK()) || []), ...old.filter((r) => r.annotator === S.annotator)]); LS("pending", null); }   // pre-login queue
  ge("annot").textContent = `annotator ${S.annotator}${S.server ? "" : " (browser only)"}`;
  const opt = (name, dflt) => pkgText(name).catch(() => dflt);
  const [meta, man, ext, sed, bg, chunks] = await Promise.all([opt("package_meta.json", "{}"), pkgText("manifest.csv"), opt("external_images.csv", "ext_id\n"),
    opt("sed.json", "{}"), opt("background.csv", "bg\n"), opt("maps_chunks.json", null)]);
  S.extSnapshot = JSON.parse(meta).diskatlas_snapshot || null; S.sed = JSON.parse(sed); S.bg = parseCSV(bg);
  S.all = parseCSV(man).map(addGroup); S.all.forEach((s) => S.byId.set(s.source_id, s)); S.noimg = !!LS("noimg"); visibleStars();
  for (const e of parseCSV(ext)) { if (!S.ext.has(e.source_id)) S.ext.set(e.source_id, []); S.ext.get(e.source_id).push(e); }
  if (chunks) { S.chunks = JSON.parse(chunks); if (S.chunks.record_bytes !== REC) alert("maps_chunks.json has an unexpected record size: " + S.chunks.record_bytes); }   // static site: maps in chunk files
  else await readMapsHeader();
  if (S.server) { S.records = await (await fetch("api/labels")).json(); await flushPending(); }
  else S.records = LS("records_" + S.annotator) || [];
  if (S.server) { try { for (const x of await (await fetch("api/extras")).json()) addExtra(x); } catch (e) { console.warn("outside stars:", e); } }
  reindex();
}
// maps16.npy (server): npy header -> data offset; records are read with HTTP Range
async function readMapsHeader() {
  const h = new Uint8Array(await (await fetch(PKG + MAPS, { headers: { Range: "bytes=0-1023" } })).arrayBuffer());
  const major = h[6], hl = major === 1 ? h[8] | (h[9] << 8) : h[8] | (h[9] << 8) | (h[10] << 16) | (h[11] << 24);
  S.mapOffset = (major === 1 ? 10 : 12) + hl;
  const hdr = new TextDecoder().decode(h.slice(major === 1 ? 10 : 12, S.mapOffset));
  if (!(hdr.includes("'scale', '<f4'") && hdr.includes("'fe', '<f2'") && hdr.includes("'nobs', '<u2'") && hdr.includes("'seg', '|u1'"))) alert(MAPS + " has an unexpected layout: " + hdr);
}
const CHUNKS = new Map();   // chunk index -> Promise<ArrayBuffer>, a few kept
function chunk(c) {
  if (!CHUNKS.has(c)) {
    const p = fetch(PKG + S.chunks.name.replace("{:03d}", String(c).padStart(3, "0")), NC).then((r) => { if (!r.ok) throw new Error("map chunk " + c); return r.arrayBuffer(); });
    p.catch(() => CHUNKS.delete(c)); CHUNKS.set(c, p); if (CHUNKS.size > 24) CHUNKS.delete(CHUNKS.keys().next().value);
  }
  return CHUNKS.get(c);
}
async function mapRecord(i) {   // one star's 72,832-byte record
  if (S.chunks) { const c = Math.floor(i / S.chunks.chunk), o = (i % S.chunks.chunk) * REC; return (await chunk(c)).slice(o, o + REC); }
  const a = S.mapOffset + i * REC, r = await fetch(PKG + MAPS, { headers: { Range: `bytes=${a}-${a + REC - 1}` } });
  const buf = await r.arrayBuffer();
  return r.status === 200 && buf.byteLength > REC ? buf.slice(a, a + REC) : buf;   // server ignored Range
}
// stars without a residual image (has_resid False; Garufi+26, Stapper+26, DR4 exoplanet hosts, Peter Pan): shown only with the global switch
// "+ no residual image" on; their residual-image panels and statistics stay empty. Packages built before the column count as all with image.
const hasImg = (s) => !!s._extra || s.has_resid !== "False";
function visibleStars() { S.stars = S.noimg ? S.all : S.all.filter(hasImg); }
function setNoImg(on) {
  S.noimg = !!on; LS("noimg", S.noimg); ge("noimg").checked = S.noimg; visibleStars(); PCACHE.clear(); SCACHE.clear();
  const n = S.all.length - S.all.filter(hasImg).length; ge("noimgn").textContent = String(n);
  const pb = ge("pbg"); if (pb) { const v = pb.value; pb.replaceChildren(...bgSamples().map(([k, t]) => el("option", { value: k }, t))); if ([...pb.options].some((o) => o.value === v)) pb.value = v; }
  setupChips(); refilter(); drawScatter();
}
function drawNoImage(id, W, H) {
  const ctx = hiDPI(id, W, H); ctx.fillStyle = "#f4f4f4"; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#888"; ctx.font = "15px sans-serif"; ctx.textAlign = "center"; ctx.fillText("no Gaia DR4 residual image", W / 2, H / 2);
}
async function getMap(star) {
  const k = star.source_id; if (S.maps.has(k)) return S.maps.get(k);
  const p = (async () => {
    const buf = star._extra ? await (await fetch(`api/starmap/${star.source_id}`)).arrayBuffer() : await mapRecord(+star.map_index);
    const sc = new DataView(buf).getFloat32(0, true), hf = new Uint16Array(buf, O_FE, 2 * PLANE), fe = new Float32Array(2 * PLANE);
    for (let i = 0; i < 2 * PLANE; i++) fe[i] = HALF[hf[i]] * sc;
    return { flux: fe.subarray(0, PLANE), err: fe.subarray(PLANE), nobs: new Uint16Array(buf, O_NOBS, PLANE), seg: new Uint8Array(buf, O_SEG, PLANE) };
  })();
  S.maps.set(k, p); p.catch(() => S.maps.delete(k)); if (S.maps.size > 400) S.maps.delete(S.maps.keys().next().value);
  return p;
}

// ---------------- rendering helpers ----------------
const stretchFn = { linear: (x) => x, asinh: (x) => Math.asinh(10 * x) / Math.asinh(10), log: (x) => Math.log10(1 + 1000 * x) / 3.0004340 };
function niceTicks(a, b, n = 5) {
  const span = b - a; if (!(span > 0)) return [a];
  const step0 = span / n, mag = 10 ** Math.floor(Math.log10(step0)), st = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0);
  const out = []; for (let t = Math.ceil(a / st) * st; t <= b + 1e-12 * span; t += st) out.push(+t.toPrecision(10)); return out;
}
const tickLabel = (t) => (Math.abs(t) >= 1e4 || (Math.abs(t) < 1e-2 && t !== 0) ? t.toExponential(1) : +t.toPrecision(4) + "");
function hiDPI(id, W, H) {
  const cv = ge(id), dpr = window.devicePixelRatio || 1; cv.width = W * dpr; cv.height = H * dpr;
  const ctx = cv.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); ctx.font = FONT; return ctx;
}
function vtext(ctx, s, x, y) { ctx.save(); ctx.translate(x, y); ctx.rotate(-Math.PI / 2); ctx.textAlign = "center"; ctx.fillText(s, 0, 0); ctx.restore(); }

function selectPixels(m, snr) {
  const show = new Uint8Array(PLANE); let n = 0, n10 = 0, lo = Infinity, hi = -Infinity;
  for (let i = 0; i < PLANE; i++) {
    const e = m.err[i], f = m.flux[i]; if (!(e > 0) || !Number.isFinite(f)) continue;
    const s = f / e; if (s >= 10) n10++;
    if (snr !== null && !(s >= snr)) continue;   // snr null = no cut
    show[i] = 1; n++; if (f < lo) lo = f; if (f > hi) hi = f;
  }
  return { show, n, n10, lo, hi: Math.max(hi, lo + 1e-6) };
}
// draw a 102x102 plane into an offscreen canvas with east left / north up
function planeImage(ctx, vals, show, lo, hi, stretch, lut) {
  const img = ctx.createImageData(N, N), f = stretchFn[stretch];
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = y * N + x, o = ((N - 1 - y) * N + (N - 1 - x)) * 4;   // row 0 on screen = north (y=101), column 0 = east (x=101)
    const d = img.data; d[o + 3] = 255;
    if (!show[i]) { d[o] = d[o + 1] = d[o + 2] = 255; continue; }
    const t = Math.min(1, Math.max(0, (vals[i] - lo) / (hi - lo))), c = lut[Math.min(255, Math.floor(f(t) * 255.999))];
    d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2];
  }
  const oc = document.createElement("canvas"); oc.width = oc.height = N; oc.getContext("2d").putImageData(img, 0, 0); return oc;
}
const LUT_R = [...LUT].reverse(), lutFor = (name) => (name === "magma_r" ? LUT_R : LUT);
const GREY = Array.from({ length: 256 }, (_, i) => [255 - i, 255 - i, 255 - i]);

// the star's most likely contaminating Gaia DR4 source (manifest cont_*), drawn as plot_residual.py draws it:
// inside the ±lim field a cyan cross with "G | sep PA" below it, outside an arrow on the field edge pointing towards it
function drawCont(ctx, s, sx, sy, lim, sz, label) {
  const dx = num(s.cont_dx), dy = num(s.cont_dy); if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
  const lines = label ? [`G ${num(s.cont_g).toFixed(2)}`, `${num(s.cont_sep).toFixed(2)}″ PA ${num(s.cont_pa).toFixed(0)}`] : [];
  const halo = (draw, w, col) => { ctx.strokeStyle = "#fff"; ctx.lineWidth = w + 3; draw(); ctx.strokeStyle = col; ctx.lineWidth = w; draw(); };
  const text = (x, y, col) => lines.forEach((t, i) => { const yy = y + i * 15; ctx.lineWidth = 3.5; ctx.strokeStyle = "#fff"; ctx.strokeText(t, x, yy); ctx.fillStyle = col; ctx.fillText(t, x, yy); });
  ctx.save(); ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.font = "bold 12px sans-serif";
  if (Math.abs(dx) <= lim && Math.abs(dy) <= lim) {
    const x = sx(dx), y = sy(dy);
    halo(() => { ctx.beginPath(); ctx.moveTo(x - sz, y - sz); ctx.lineTo(x + sz, y + sz); ctx.moveTo(x + sz, y - sz); ctx.lineTo(x - sz, y + sz); ctx.stroke(); }, Math.max(1.6, sz * 0.4), "#00bcd4");
    ctx.textAlign = "center"; ctx.textBaseline = "top"; text(x, y + sz + 4, "#006064");
  } else {
    const k = (0.9 * lim) / Math.max(Math.abs(dx), Math.abs(dy)), X2 = sx(dx * k), Y2 = sy(dy * k);
    const u = Math.hypot(dx, dy), X1 = sx(dx * k - 0.28 * lim * dx / u), Y1 = sy(dy * k - 0.28 * lim * dy / u);
    const L = Math.hypot(X2 - X1, Y2 - Y1), vx = (X2 - X1) / L, vy = (Y2 - Y1) / L, h = Math.max(4, sz * 1.1);
    halo(() => { ctx.beginPath(); ctx.moveTo(X1, Y1); ctx.lineTo(X2 - vx * h, Y2 - vy * h); ctx.stroke(); }, Math.max(1.5, sz * 0.3), "#00838f");
    ctx.fillStyle = "#00838f"; ctx.beginPath(); ctx.moveTo(X2, Y2); ctx.lineTo(X2 - vx * h * 1.8 - vy * h, Y2 - vy * h * 1.8 + vx * h); ctx.lineTo(X2 - vx * h * 1.8 + vy * h, Y2 - vy * h * 1.8 - vx * h); ctx.closePath(); ctx.fill();
    if (lines.length) {   // label beyond the tail, extending towards the centre
      ctx.textAlign = vx < -0.3 ? "left" : vx > 0.3 ? "right" : "center";
      const hb = 15 * lines.length, y0 = vy > 0.3 ? Y1 - 4 - hb : vy < -0.3 ? Y1 + 4 : Y1 - hb / 2;
      ctx.textBaseline = "top"; text(X1 - vx * 4, y0, "#004d55");
    }
  }
  ctx.restore();
}
function drawMain(m, opt, star) {
  const W = 600, H = 518, ctx = hiDPI("main", W, H);
  const L = 62, T = 14, P = 460, LIM = +opt.lim;
  const sx = (ox) => L + ((LIM - ox) / (2 * LIM)) * P, sy = (oy) => T + ((LIM - oy) / (2 * LIM)) * P;
  const sel = selectPixels(m, opt.snr === "none" ? null : +opt.snr), blank = sel.n < 10, lut = lutFor(opt.cmap);
  ctx.save(); ctx.beginPath(); ctx.rect(L, T, P, P); ctx.clip();
  if (!blank) {
    ctx.imageSmoothingEnabled = false;
    const oc = planeImage(ctx, m.flux, sel.show, sel.lo, sel.hi, opt.stretch, lut);
    ctx.drawImage(oc, sx(1.53), sy(1.53), sx(-1.53) - sx(1.53), sy(-1.53) - sy(1.53));
  }
  if (opt.segout) {   // outline of segregation mask
    ctx.strokeStyle = "#00c8ff"; ctx.lineWidth = 2.2; ctx.beginPath();
    const inm = (x, y) => x >= 0 && y >= 0 && x < N && y < N && m.seg[y * N + x] > 0;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      if (!inm(x, y)) continue;
      const x0 = (x - 51) * PIX, x1 = (x - 50) * PIX, y0 = (y - 51) * PIX, y1 = (y - 50) * PIX;   // pixel edges in arcsec
      if (!inm(x + 1, y)) { ctx.moveTo(sx(x1), sy(y0)); ctx.lineTo(sx(x1), sy(y1)); }
      if (!inm(x - 1, y)) { ctx.moveTo(sx(x0), sy(y0)); ctx.lineTo(sx(x0), sy(y1)); }
      if (!inm(x, y + 1)) { ctx.moveTo(sx(x0), sy(y1)); ctx.lineTo(sx(x1), sy(y1)); }
      if (!inm(x, y - 1)) { ctx.moveTo(sx(x0), sy(y0)); ctx.lineTo(sx(x1), sy(y0)); }
    }
    ctx.stroke();
  }
  for (const r of [0.5, 1.0]) {   // dashed circles, white/black alternating as in panels.py
    const rr = (r / (2 * LIM)) * P;
    for (const [col, off] of [["#fff", 0], ["#000", 7]]) { ctx.setLineDash([6, 8]); ctx.lineDashOffset = -off; ctx.strokeStyle = col; ctx.lineWidth = 2.4; ctx.beginPath(); ctx.arc(sx(0), sy(0), rr, 0, 2 * Math.PI); ctx.stroke(); }
  }
  ctx.setLineDash([]);
  if (opt.cont && star) drawCont(ctx, star, sx, sy, LIM, 9, true);
  if (star) for (const f of HOOK.overlay) f(ctx, star, sx, sy, LIM, opt);
  ctx.restore();
  // axes
  ctx.strokeStyle = "#000"; ctx.lineWidth = 2; ctx.strokeRect(L, T, P, P); ctx.fillStyle = "#000";
  for (const t of niceTicks(-LIM, LIM, 4)) {
    ctx.beginPath(); ctx.moveTo(sx(t), T + P); ctx.lineTo(sx(t), T + P - 7); ctx.moveTo(L, sy(t)); ctx.lineTo(L + 7, sy(t)); ctx.stroke();
    ctx.textAlign = "center"; ctx.fillText(tickLabel(t), sx(t), T + P + 16); ctx.textAlign = "right"; ctx.fillText(tickLabel(t), L - 6, sy(t) + 4);
  }
  ctx.textAlign = "center"; ctx.fillText("ΔRA cos(Dec) [″]  (east ←)", L + P / 2, T + P + 34);
  vtext(ctx, "ΔDec [″]  (north ↑)", 16, T + P / 2);
  // colour bar
  const cx = L + P + 14, cw = 16;
  if (!blank) {
    const f = stretchFn[opt.stretch];
    for (let k = 0; k < P; k++) { const c = lut[Math.min(255, Math.floor((1 - k / P) * 255.999))]; ctx.fillStyle = `rgb(${c})`; ctx.fillRect(cx, T + k, cw, 1); }
    ctx.fillStyle = "#000"; ctx.textAlign = "left";
    for (const t of niceTicks(sel.lo, sel.hi, 6)) { const yy = T + P - f((t - sel.lo) / (sel.hi - sel.lo)) * P; ctx.beginPath(); ctx.moveTo(cx + cw, yy); ctx.lineTo(cx + cw + 5, yy); ctx.stroke(); ctx.fillText(tickLabel(t), cx + cw + 7, yy + 4); }
  }
  ctx.strokeRect(cx, T, cw, P);
  ctx.fillStyle = "#000"; vtext(ctx, "Uncalibrated Flux (EPS)", W - 6, T + P / 2);
  return sel;
}

function drawSmall(m, mode) {
  const W = 380, ctx = hiDPI("small", W, W);
  const vals = new Float32Array(PLANE), show = new Uint8Array(PLANE); let lo = Infinity, hi = -Infinity, lut = lutFor("magma_r");
  for (let i = 0; i < PLANE; i++) {
    const e = m.err[i], obs = e > 0 && Number.isFinite(m.flux[i]);
    let v = mode === "flux" ? m.flux[i] : mode === "snr" ? m.flux[i] / e : mode === "nobs" ? m.nobs[i] : m.seg[i];
    if ((mode === "flux" || mode === "snr") && !obs) continue;
    if (!Number.isFinite(v)) continue; vals[i] = v; show[i] = 1; lo = Math.min(lo, v); hi = Math.max(hi, v);
  }
  if (mode === "snr") { lo = Math.max(lo, -5); hi = Math.max(Math.min(hi, 50), lo + 1); }
  if (mode === "nobs" || mode === "seg") { lut = GREY; lo = Math.min(lo, 0); }
  if (!(hi > lo)) hi = lo + 1;
  const oc = planeImage(ctx, vals, show, lo, hi, "linear", lut); ctx.imageSmoothingEnabled = false;
  const LIM = 1.53, sc = W / (2 * LIM); ctx.drawImage(oc, 0, 0, W, W);
  ctx.strokeStyle = "#777"; ctx.lineWidth = 2; ctx.setLineDash([5, 5]); for (const r of [0.5, 1.0]) { ctx.beginPath(); ctx.arc(W / 2, W / 2, r * sc, 0, 2 * Math.PI); ctx.stroke(); } ctx.setLineDash([]);
  ctx.strokeStyle = "#000"; ctx.strokeRect(1, 1, W - 2, W - 2);
  ge("p2info").textContent = `${mode}: ${tickLabel(lo)} … ${tickLabel(hi)}${mode === "snr" ? " (clipped −5…50)" : ""}; full field ±1.53″, east left`;
}

// SED: log10 lambda*F_lambda (W m^-2) against log10 lambda (um). v2 entries come from SPHEREx/sed_dr4_master (builder/sed_master.py):
// XP + SPHEREx spectra, photometry 0.3-500 um, fitted photosphere + up to two blackbodies; older entries (XP + 2MASS + AllWISE) as sed_inset.py
const SEDCAT = { G: ["#000", "Gaia G/BP/RP", "d"], tm: ["#d95f02", "2MASS", "o"], w: ["#1b7837", "WISE", "s"], sp: ["#2166ac", "Spitzer", "o"],
  ak: ["#35978f", "AKARI", "o"], ir: ["#8c510a", "IRAS", "o"], ms: ["#777", "MSX", "o"], he: ["#c51b7d", "Herschel", "o"], o: ["#555", "other", "o"] };
const SEDMOD = { ph: ["#888", [7, 5], "photosphere"], warm: ["#d6604d", [3, 3], "warm BB"], cold: ["#4393c3", [3, 3], "cold BB"], tot: ["#000", [], "total model"] };
const SEDCLS = { secure: "secure IR excess", tentative_weak_bic: "tentative (weak BIC)", tentative_single_band: "tentative (single band)",
  not_secure_hot_only: "not secure (hot component only)", none: "no IR excess" };
function sedCaption(s) {
  const c = ge("sedcap"); if (!c) return;
  const sym = (col, sh, t) => el("span", { style: `color:${col}` }, (sh === "s" ? "■" : sh === "d" ? "◆" : "●") + " " + t);
  if (!s) { c.replaceChildren("no SED data"); return; }
  if (s.v !== 2) { c.replaceChildren("SED: line XP · ● 2MASS · ■ AllWISE · open = cc_flags set · ▼ upper limit (no sed_dr4_master fit)"); return; }
  const cats = [...new Set((s.pts || []).map((p) => p[2]))], parts = [];
  parts.push("line XP", s.spx ? el("span", { style: "color:#7b3294" }, " · SPHEREx") : "", s.spxr ? el("span", { style: "color:#bbb", title: s.spxr_why }, " · SPHEREx rejected") : "");
  for (const k of Object.keys(SEDCAT)) if (cats.includes(k)) parts.push(" · ", sym(SEDCAT[k][0], SEDCAT[k][2], SEDCAT[k][1]));
  parts.push(" · open = cc_flags · ▼ upper limit", (s.pts || []).some((p) => p[5]) ? " · ✕ removed by fit" : "");
  const f = s.fit || {}, fx = (v, d) => (v == null ? "n/a" : (+v).toFixed(d));
  const fit = [`Teff ${fx(f.teff, 0)} K, A_V ${fx(f.av, 2)}, R ${fx(f.r, 2)} R☉${f.plx_bad ? " (bad parallax)" : ""}, χ²_red ${fx(f.chi2, 2)}`];
  const bb = [f.tw != null ? `T_warm ${fx(f.tw, 0)} K` : "", f.tc != null ? `T_cold ${fx(f.tc, 0)} K` : ""].filter(Boolean).join(", ");
  fit.push(`excess: ${SEDCLS[f.cls] || f.cls || "n/a"}${bb ? " (" + bb + ")" : ""}`);
  const rm = (s.pts || []).filter((p) => p[5] && p[6]).map((p) => p[6]);
  c.replaceChildren(...parts, el("br"), el("b", {}, fit.join(" · ")), ...(rm.length ? [el("br"), el("span", { class: "muted" }, "removed: " + rm.join("; "))] : []));
}
function drawSED(sid) {
  const W = 460, H = 460, ctx = hiDPI("sed", W, H), s = S.sed[sid], v2 = s && s.v === 2;
  const L = 66, R = 12, T = 12, B = 42, PW = W - L - R, PH = H - T - B;
  ctx.strokeStyle = "#000"; ctx.lineWidth = 2; ctx.fillStyle = "#000"; sedCaption(s);
  if (!s) { ctx.strokeRect(L, T, PW, PH); ctx.textAlign = "center"; ctx.fillText("no SED data", L + PW / 2, T + PH / 2); return; }
  const pts = s.pts || [], ys = pts.filter((p) => !p[5]).map((p) => p[1]);
  for (const sp of [s.xp, s.spx]) if (sp && sp.length) { const v = sp.map((p) => p[1]).sort((a, b) => a - b); ys.push(v[Math.floor(0.02 * (v.length - 1))], v[v.length - 1]); }
  // every photometric point stays inside: the range goes 0.4 dex past the lowest point (a bare photosphere drops ~4 dex from
  // the XP peak to W4), at most 7 dex below the top so that one bad value cannot squash the plot
  const hi = Math.max(...ys) + 0.4, lo = Math.max(Math.min(...ys) - 0.4, hi - 7);
  const far = pts.some((p) => p[0] > 30), x0 = Math.log10(0.3), x1 = Math.log10(far ? 700 : 30);
  const X = (lx) => L + ((lx - x0) / (x1 - x0)) * PW, Y = (ly) => T + ((hi - ly) / (hi - lo)) * PH;
  const line = (arr, col, w, dash = []) => { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.setLineDash(dash); ctx.beginPath(); let pen = false;
    for (const [lx, ly] of arr) { if (ly == null) { pen = false; continue; } pen ? ctx.lineTo(X(lx), Y(ly)) : ctx.moveTo(X(lx), Y(ly)); pen = true; } ctx.stroke(); ctx.setLineDash([]); };
  ctx.save(); ctx.beginPath(); ctx.rect(L, T, PW, PH); ctx.clip();
  if (v2 && s.m && s.mg) {
    const [a, b, n] = s.mg, gx = Array.from({ length: n }, (_, i) => a + ((b - a) * i) / (n - 1));
    for (const k of ["warm", "cold", "ph", "tot"]) if (s.m[k]) line(gx.map((x, i) => [x, s.m[k][i]]), SEDMOD[k][0], k === "tot" ? 1.6 : 1.8, SEDMOD[k][1]);
  }
  if (s.spxr && s.spxr.length) line(s.spxr, "#bbb", 1.6);
  if (s.xp && s.xp.length) line(s.xp, "#000", 2.2);
  if (s.spx && s.spx.length) line(s.spx, "#7b3294", 2.2);
  for (const [lam, ly, kind, flagged, upper, removed] of pts) {
    const [col0, , sh] = v2 ? SEDCAT[kind] || SEDCAT.o : [kind === "tm" ? "#d95f02" : "#1b7837", "", kind === "tm" ? "o" : "s"];
    const col = removed ? "#999" : col0, x = X(Math.log10(lam)), y = Y(ly), r = 5;
    ctx.beginPath(); ctx.lineWidth = 2; ctx.strokeStyle = col;
    if (removed) { ctx.moveTo(x - r, y - r); ctx.lineTo(x + r, y + r); ctx.moveTo(x + r, y - r); ctx.lineTo(x - r, y + r); ctx.stroke(); continue; }
    if (upper) { ctx.moveTo(x - 6, y - 4); ctx.lineTo(x + 6, y - 4); ctx.lineTo(x, y + 6); ctx.closePath(); }
    else if (sh === "o") ctx.arc(x, y, 5.5, 0, 2 * Math.PI);
    else if (sh === "d") { ctx.moveTo(x, y - 6); ctx.lineTo(x + 6, y); ctx.lineTo(x, y + 6); ctx.lineTo(x - 6, y); ctx.closePath(); }
    else ctx.rect(x - 5, y - 5, 10, 10);
    ctx.fillStyle = flagged || upper ? "#fff" : col; ctx.fill(); ctx.stroke();
  }
  ctx.restore();
  if (v2 && s.fit) {   // fit labels, top right, in the colours of the model lines
    const f = s.fit, rows = [];
    if (f.teff != null) rows.push([`T_eff = ${Math.round(f.teff)} K`, "#000"]);
    if (f.av != null) rows.push([`A_V = ${(+f.av).toFixed(2)}`, "#000"]);
    if (f.tw != null) rows.push([`T_warm = ${Math.round(f.tw)} K`, SEDMOD.warm[0]]);
    if (f.tc != null) rows.push([`T_cold = ${Math.round(f.tc)} K`, SEDMOD.cold[0]]);
    ctx.textAlign = "right"; const wd = Math.max(...rows.map(([t]) => ctx.measureText(t).width), 0);
    if (rows.length) { ctx.fillStyle = "rgba(255,255,255,0.85)"; ctx.fillRect(L + PW - wd - 12, T + 4, wd + 8, rows.length * 16 + 4); }
    rows.forEach(([t, c], i) => { ctx.fillStyle = c; ctx.fillText(t, L + PW - 8, T + 18 + i * 16); });
  }
  ctx.strokeStyle = "#000"; ctx.fillStyle = "#000"; ctx.lineWidth = 2; ctx.strokeRect(L, T, PW, PH); ctx.lineWidth = 1.5;
  for (const t of far ? [0.3, 1, 3, 10, 30, 100, 300] : [0.3, 0.5, 1, 2, 3, 5, 10, 20, 30]) { const x = X(Math.log10(t)); ctx.beginPath(); ctx.moveTo(x, T + PH); ctx.lineTo(x, T + PH - 6); ctx.stroke(); ctx.textAlign = "center"; ctx.fillText(String(t), x, T + PH + 15); }
  for (let d = Math.ceil(lo); d <= Math.floor(hi); d++) { const y = Y(d); ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + 6, y); ctx.stroke(); ctx.textAlign = "right"; ctx.fillText(`1e${d}`, L - 5, y + 4); }
  ctx.textAlign = "center"; ctx.fillText("λ [μm]", L + PW / 2, H - 6); vtext(ctx, "λF_λ [W m⁻²]", 12, T + PH / 2);
}

// ---------------- parameter plot ----------------
const mag = (r, c) => num(r[c]);
const diff = (a, b) => (r) => mag(r, a) - mag(r, b);
const PARAMS = {
  g: ["G [mag]", (r) => mag(r, "phot_g_mean_mag"), "mag"],
  bprp: ["BP−RP", (r) => num(r.bp_rp)],
  mg: ["M_G [mag]", (r) => { const p = num(r.parallax); return p > 0 ? mag(r, "phot_g_mean_mag") + 5 * Math.log10(p / 100) : NaN; }, "mag"],
  jh: ["J−H", diff("j_m", "h_m")], hk: ["H−Ks", diff("h_m", "ks_m")], kw1: ["Ks−W1", diff("ks_m", "w1mpro")],
  w1w2: ["W1−W2", diff("w1mpro", "w2mpro")], w2w3: ["W2−W3", diff("w2mpro", "w3mpro")], w1w4: ["W1−W4", diff("w1mpro", "w4mpro")],
  kw3: ["Ks−W3", diff("ks_m", "w3mpro")], kw4: ["Ks−W4", diff("ks_m", "w4mpro")],
  npix: ["N(SNR≥10)", (r) => num(r.n_pix_snr10), "", true], maxsnr: ["max SNR", (r) => num(r.max_snr), "", true], fedge: ["f_edge", (r) => num(r.f_edge)],
  nobs: ["median N_obs", (r) => num(r.nobs_med)],
  ha: ["EW(Hα) − model [nm]", (r) => num(r.halpha_resid_nm)], ruwe: ["RUWE", (r) => num(r.ruwe), "", true],
  dist: ["distance [pc]", (r) => num(r.distance_pc), "", true], plx: ["parallax [mas]", (r) => num(r.parallax), "", true],
  bar_fill_fraction: ["bar_fill_fraction", (r) => num(r.bar_fill_fraction)], flux_concentration: ["flux_concentration", (r) => num(r.flux_concentration)],
  mask_fraction: ["mask_fraction", (r) => num(r.mask_fraction)], mask_significant_fraction: ["mask_significant_fraction", (r) => num(r.mask_significant_fraction)],
  max_flux_radial_dist: ["max_flux_radial_dist [″]", (r) => num(r.max_flux_radial_dist)], max_flux_radial_dist_ratio: ["max_flux_radial_dist_ratio", (r) => num(r.max_flux_radial_dist_ratio)],
  n_significant: ["n_significant (SNR>15)", (r) => num(r.n_significant), "", true],
  ra: ["RA [h]", (r) => num(r.ra) / 15, "ra"], dec: ["Dec [°]", (r) => num(r.dec)],   // DR4 J2017.5; RA increases to the right
};
const PRESETS = { cmd: ["bprp", "mg"], wise: ["w1w4", "w1w2"], nir: ["hk", "jh"], fcbf: ["flux_concentration", "bar_fill_fraction"], sky: ["ra", "dec"] };
function bgSamples() {
  const out = [["allsky", "all-sky residual-image stars (random 20k)"], ["DZSBM", "DZSBM young stars (random 20k)"], ["pkg", `this package (${S.stars.length})`]];
  for (const [c, t] of MEMB) out.push(["pkg:" + c, `package: ${t} (${S.stars.filter((s) => yes(s[c])).length})`]);
  return out.filter(([k]) => !["allsky", "DZSBM"].includes(k) || S.bg.some((r) => r.bg === k));
}
function bgRows(key) {
  if (key === "pkg") return S.stars;
  if (key.startsWith("pkg:")) { const c = key.slice(4); return S.stars.filter((s) => yes(s[c])); }
  return S.bg.filter((r) => r.bg === key);
}
const PCACHE = new Map();
function pvals(key, p) {
  const k = key + "|" + p; if (!PCACHE.has(k)) PCACHE.set(k, Float64Array.from(bgRows(key), PARAMS[p][1])); return PCACHE.get(k);
}
function quant(v, q) { return v.length ? v[Math.min(v.length - 1, Math.max(0, Math.round(q * (v.length - 1))))] : NaN; }   // v sorted
// background points with both values, and the 0.5-99.5 % range of each axis; cached per (sample, x, y, log x, log y)
const SCACHE = new Map();
function scatterData(key, px, py, lx, ly) {
  const k = [key, px, py, lx, ly].join("|"); if (SCACHE.has(k)) return SCACHE.get(k);
  const tr = (v, lg) => (lg ? (v > 0 ? Math.log10(v) : NaN) : v), xs = pvals(key, px), ys = pvals(key, py), fx = [], fy = [];
  for (let i = 0; i < xs.length; i++) { const x = tr(xs[i], lx), y = tr(ys[i], ly); if (Number.isFinite(x) && Number.isFinite(y)) { fx.push(x); fy.push(y); } }
  const q = (a) => { const v = Float64Array.from(a).sort(); return [quant(v, 0.005), quant(v, 0.995)]; };
  const d = { fx, fy, n: xs.length, qx: q(fx), qy: q(fy) }; SCACHE.set(k, d); return d;
}
// axis transforms for a plot box: magnitudes run down; RA runs left to right like every other axis
function plotAxes(px, py, [x0, x1], [y0, y1], L, T, PW, PH) {
  const invY = PARAMS[py][2] === "mag";
  return { X: (v) => L + ((v - x0) / (x1 - x0)) * PW, Y: (v) => (invY ? T + ((v - y0) / (y1 - y0)) * PH : T + ((y1 - v) / (y1 - y0)) * PH), invY };
}
function plotFrame(ctx, W, H, L, T, PW, PH, X, Y, [x0, x1], [y0, y1], px, py, lx, ly) {
  ctx.strokeStyle = "#000"; ctx.fillStyle = "#000"; ctx.lineWidth = 2; ctx.strokeRect(L, T, PW, PH); ctx.lineWidth = 1.5;
  const lab = (t, lg) => (lg ? (Number.isInteger(t) ? (t >= 0 && t <= 4 ? String(10 ** t) : `1e${t}`) : "") : tickLabel(t));
  const ticks = (a, b, lg) => (lg ? niceTicks(a, b, 5).filter((t) => b - a < 1.5 || Number.isInteger(t)) : niceTicks(a, b, 5));
  for (const t of ticks(x0, x1, lx)) { const x = X(t); ctx.beginPath(); ctx.moveTo(x, T + PH); ctx.lineTo(x, T + PH - 6); ctx.stroke(); ctx.textAlign = "center"; ctx.fillText(lx && !Number.isInteger(t) ? tickLabel(10 ** t) : lab(t, lx), x, T + PH + 15); }
  for (const t of ticks(y0, y1, ly)) { const y = Y(t); ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + 6, y); ctx.stroke(); ctx.textAlign = "right"; ctx.fillText(ly && !Number.isInteger(t) ? tickLabel(10 ** t) : lab(t, ly), L - 5, y + 4); }
  ctx.textAlign = "center"; ctx.fillText(PARAMS[px][0], L + PW / 2, H - 8); vtext(ctx, PARAMS[py][0], 14, T + PH / 2);
}
const padLim = ([lo, hi]) => { if (!(hi > lo)) { lo = Number.isFinite(lo) ? lo - 0.5 : 0; hi = Number.isFinite(hi) ? hi + 0.5 : 1; } const d = 0.05 * (hi - lo); return [lo - d, hi + d]; };
function drawScatter() {
  if (!S.cur) return;
  const W = 460, H = 380, ctx = hiDPI("scatter", W, H), L = 60, R = 12, T = 12, B = 44, PW = W - L - R, PH = H - T - B;
  const px = ge("px").value, py = ge("py").value, lx = ge("plogx").checked, ly = ge("plogy").checked, key = ge("pbg").value;
  LS("plot", { px, py, lx, ly, key });
  const tr = (v, lg) => (lg ? (v > 0 ? Math.log10(v) : NaN) : v);
  const { fx, fy, n: nall, qx, qy } = scatterData(key, px, py, lx, ly);
  const tx = tr(PARAMS[px][1](S.cur), lx), ty = tr(PARAMS[py][1](S.cur), ly);
  const lim = ([lo, hi], t) => { if (Number.isFinite(t)) { lo = Number.isFinite(lo) ? Math.min(lo, t) : t - 1; hi = Number.isFinite(hi) ? Math.max(hi, t) : t + 1; } if (!(hi > lo)) { lo -= 0.5; hi += 0.5; } const d = 0.05 * (hi - lo); return [lo - d, hi + d]; };
  const xr = lim(qx, tx), yr = lim(qy, ty), { X, Y, invY } = plotAxes(px, py, xr, yr, L, T, PW, PH);
  ctx.save(); ctx.beginPath(); ctx.rect(L, T, PW, PH); ctx.clip();
  const big = !["allsky", "DZSBM"].includes(key);
  ctx.fillStyle = big ? "rgba(35,78,140,0.55)" : "rgba(60,60,60,0.22)"; const r = big ? 2.2 : 1.3;
  // 20k background points as small squares (fillRect is far faster than arcs; overlaps still add up to show density)
  if (big) for (let i = 0; i < fx.length; i++) { ctx.beginPath(); ctx.arc(X(fx[i]), Y(fy[i]), r, 0, 2 * Math.PI); ctx.fill(); }
  else for (let i = 0; i < fx.length; i++) ctx.fillRect(X(fx[i]) - r, Y(fy[i]) - r, 2 * r, 2 * r);
  if (Number.isFinite(tx) && Number.isFinite(ty)) {   // target: red star
    const cx = X(tx), cy = Y(ty); ctx.beginPath();
    for (let k = 0; k < 10; k++) { const a = -Math.PI / 2 + (k * Math.PI) / 5, rr = k % 2 ? 4.5 : 11; ctx.lineTo(cx + rr * Math.cos(a), cy + rr * Math.sin(a)); }
    ctx.closePath(); ctx.fillStyle = "#e3170a"; ctx.fill(); ctx.lineWidth = 1.8; ctx.strokeStyle = "#000"; ctx.stroke();
  }
  ctx.restore();
  plotFrame(ctx, W, H, L, T, PW, PH, X, Y, xr, yr, px, py, lx, ly);
  const tv = (v, lg) => (Number.isFinite(v) ? tickLabel(+(lg ? 10 ** v : v).toPrecision(4)) : "n/a");
  ge("pinfo").textContent = `${fx.length} of ${nall} stars with both values · target (red star): x = ${tv(tx, lx)}, y = ${tv(ty, ly)}${invY ? " · y axis inverted (magnitude)" : ""}`;
}
function setPlot(px, py) { ge("px").value = px; ge("py").value = py; ge("plogx").checked = !!PARAMS[px][3]; ge("plogy").checked = !!PARAMS[py][3]; drawScatter(); }
function setupPlot() {
  const opts = Object.entries(PARAMS).map(([k, v]) => [k, v[0]]);
  for (const id of ["px", "py"]) ge(id).replaceChildren(...opts.map(([k, t]) => el("option", { value: k }, t)));
  ge("pbg").replaceChildren(...bgSamples().map(([k, t]) => el("option", { value: k }, t)));
  const p = LS("plot");
  if (p && PARAMS[p.px] && PARAMS[p.py]) { ge("px").value = p.px; ge("py").value = p.py; ge("plogx").checked = p.lx; ge("plogy").checked = p.ly; if ([...ge("pbg").options].some((o) => o.value === p.key)) ge("pbg").value = p.key; }
  else { const [a, b] = PRESETS.cmd; ge("px").value = a; ge("py").value = b; }
  for (const id of ["plogx", "plogy", "pbg"]) ge(id).addEventListener("change", drawScatter);
  for (const id of ["px", "py"]) ge(id).addEventListener("change", () => { ge(id === "px" ? "plogx" : "plogy").checked = !!PARAMS[ge(id).value][3]; drawScatter(); });
  document.querySelectorAll(".presets button").forEach((b) => (b.onclick = () => setPlot(...PRESETS[b.dataset.p])));
}

async function drawThumb(canvas, star) {
  if (!hasImg(star)) { const d = window.devicePixelRatio || 1; canvas.width = canvas.height = 72 * d; const c = canvas.getContext("2d"); c.setTransform(d, 0, 0, d, 0, 0); c.fillStyle = "#f4f4f4"; c.fillRect(0, 0, 72, 72); c.fillStyle = "#999"; c.font = "11px sans-serif"; c.textAlign = "center"; c.fillText("no image", 36, 40); return; }
  const m = await getMap(star), dpr = window.devicePixelRatio || 1, W = 72;
  canvas.width = canvas.height = W * dpr; const ctx = canvas.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const sel = selectPixels(m, 10); ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, W);
  if (sel.n >= 10) { ctx.imageSmoothingEnabled = false; const oc = planeImage(ctx, m.flux, sel.show, sel.lo, sel.hi, "linear", lutFor("magma_r")); const s = W * 1.53 / 1.08; ctx.drawImage(oc, (W - s) / 2, (W - s) / 2, s, s); }
  const c = (o) => W / 2 - (o / 1.08) * (W / 2); drawCont(ctx, star, c, (o) => c(o), 1.08, 4, false);   // east left, north up
}

// ---------------- classify view ----------------
const tagNames = (s) => MEMB.filter(([c]) => yes(s[c])).map(([, t]) => t);
// include row: a star is kept if it has any switched-on tag, or with "intersection" on every one ("all" on = every star, also untagged ones);
// exclude row: a star is dropped if it has any switched-on tag; flags row: young star / contaminant / NSS, each any, only or none; type row: CMD groups
function chip(t, n, on, cls, fn) { const b = el("button", { class: `tagchip ${cls}` + (on ? " on" : "") }, `${t} `, n == null ? "" : el("span", { class: "n" }, String(n))); b.onclick = fn; return b; }
function setupChips() {
  const cnt = (c) => S.stars.filter((s) => yes(s[c])).length, all = S.tagOn.size === TAGS.length;
  // a tag is in include or in exclude, never both: selecting it in one row clears it in the other
  const flip = (set, other, c) => { if (set.has(c)) set.delete(c); else { set.add(c); other.delete(c); } saveChips(); };
  ge("tagchips").replaceChildren(
    ...TAGS.flatMap(([c, t]) => [chip(t, cnt(c), S.tagOn.has(c), "", () => flip(S.tagOn, S.tagEx, c)),
      ...(c.startsWith("utag_") ? [Object.assign(el("button", { class: "tagdel", title: `delete the temporary tag ${t}` }, "✕"), { onclick: () => removeUserTag(c) })] : [])]),
    chip("all", null, all, "allchip", () => { if (all) S.tagOn = new Set(); else { S.tagOn = new Set(TAGS.map(([c]) => c)); S.tagEx = new Set(); } saveChips(); }),
    Object.assign(chip("∩ intersection", null, S.tagAnd, "andchip", () => { S.tagAnd = !S.tagAnd; saveChips(); }), { title: "on: keep stars that have every selected tag; off: any selected tag (union; with all tags selected that keeps every star)" }));
  ge("exchips").replaceChildren(...TAGS.map(([c, t]) => chip(t, cnt(c), S.tagEx.has(c), "ex", () => flip(S.tagEx, S.tagOn, c))),
    Object.assign(chip("clear", null, false, "allchip", () => { S.tagEx.forEach((c) => S.tagOn.add(c)); S.tagEx = new Set(); saveChips(); }), { title: "switch every exclude tag off (they go back into include, where selecting them here had taken them out)" }));
  // one chip per flag, cycling on click: any (grey) -> only (blue) -> none (red) -> any
  const NEXT = { any: "only", only: "none", none: "any" };
  ge("flagchips").replaceChildren(...FLAGS.map(([k, t, f]) => { const v = S.flag[k] || "any";
    return Object.assign(chip(t, S.stars.filter(f).length, v !== "any", v === "none" ? "ex" : "", () => { S.flag[k] = NEXT[v]; saveChips(); }), { title: `${t}: ${v} (click: ${NEXT[v]})` }); }),
    Object.assign(chip("clear", null, false, "allchip", () => { FLAGS.forEach(([k]) => (S.flag[k] = "any")); saveChips(); }), { title: "set every flag back to any" }));
  const typeN = (g) => S.stars.filter((s) => (s.cmd_group || "unknown") === g).length;
  // grey = included (default), click = red = excluded; clear puts every group back to grey
  ge("typechips").replaceChildren(...GROUPS.filter((G) => typeN(G[1]) > 0).map((G) => chip(grpLab(G), typeN(G[1]), S.typeOff.has(G[1]), "ex", () => { if (S.typeOff.has(G[1])) S.typeOff.delete(G[1]); else S.typeOff.add(G[1]); saveChips(); })),
    Object.assign(chip("clear", null, false, "allchip", () => { S.typeOff = new Set(); saveChips(); }), { title: "include every group again" }));
}
function saveChips() { LS("typeoff", [...S.typeOff]); LS("tagon", [...S.tagOn]); LS("tagex", [...S.tagEx]); LS("tagand", S.tagAnd); LS("flags", S.flag); setupChips(); refilter(); }
function refilter() { buildQueue(false); if (S.queue.length) show(S.queue[0]); else if (S.cur) renderStarText(); if (S.view === "target") renderTarget(); }
const opts = () => ({ snr: ge("snr").value, stretch: ge("stretch").value, cmap: ge("cmap").value, lim: ge("lim").value, segout: ge("segout").checked, cont: ge("contmk").checked, panel2: ge("panel2").value });

async function show(sid) {
  const star = S.byId.get(sid); if (!star) return;
  stopClock(); S.cur = star; S.shownAt = performance.now(); LS("cur_" + S.annotator, sid);
  if (S.queue[S.pos] !== sid) { const qi = S.queue.indexOf(sid); if (qi >= 0) S.pos = qi; }
  renderStarText(); renderForm(); drawSED(sid); drawScatter();
  const pre = () => { for (let k = 1; k <= 3; k++) { const n = S.queue[S.pos + k]; if (n && hasImg(S.byId.get(n))) getMap(S.byId.get(n)); } };
  if (!hasImg(star)) { redraw(); pre(); return; }
  const m = await getMap(star); if (S.cur !== star) return;
  redraw(m); pre();
}
async function redraw(m) {
  if (!S.cur) return;
  if (!hasImg(S.cur)) { drawNoImage("main", 600, 518); drawNoImage("small", 380, 380); return; }
  m = m || (await getMap(S.cur)); const o = opts();
  drawMain(m, o, S.cur); drawSmall(m, o.panel2);
}
function renderStarText() {
  const s = S.cur;
  ge("stitle").textContent = `Gaia DR4 ${s.source_id}` + (s.name ? `   ${s.name}` : "");
  ge("memb").replaceChildren(...(s._extra ? [el("span", { class: "chip memb", title: "looked up on the local server from the 7.04 M residual images; not one of the package stars" }, "outside the package")] : []), ...(hasImg(s) ? [] : [el("span", { class: "chip memb noimg", title: "this star has no Gaia DR4 residual image; it is in the package because of its tag (Garufi+26, Stapper+26 or DR4 exoplanet host)" }, "no residual image")]), ...tagNames(s).map((t) => el("span", { class: "chip memb" }, t)));
  const cid = s.cont_source_id ?? "";   // Bhumi page of the most likely contaminating source, if any
  ge("contlink").replaceChildren(...(cid !== "" ? [" (", el("a", { href: `https://bhumi.flatironinstitute.org/dr4/?source_id=${cid}`, target: "_blank", rel: "noopener", title: `Gaia DR4 ${cid}` }, "Bhumi"), ")"] : []));
  renderStatus(); renderInfo(); renderFacts(); renderEvidence(); renderSky();
}
// queue position and progress: what a saved label can change
function renderStatus() {
  const s = S.cur;
  ge("qpos").textContent = S.queue[S.pos] === s.source_id ? `${S.pos + 1} / ${S.queue.length} in queue` : `${S.queue.length} in queue${S.queue.length ? "" : " (no star matches the filters)"} · this star is outside it`;
  updateProgress();
}
// positions: DR4 is at J2017.5; WISE images are compared at the AllWISE mean epoch (~2010.5), using the DR4 proper motion
const DR4_EPOCH = 2017.5, ALLWISE_EPOCH = 2010.5;
function atEpoch(s, ep) {
  const pa = num(s.pmra), pd = num(s.pmdec), dec = num(s.dec); if (!Number.isFinite(pa) || !Number.isFinite(pd)) return null;
  const dt = ep - DR4_EPOCH; return [num(s.ra) + (pa * dt) / 3.6e6 / Math.cos((dec * Math.PI) / 180), dec + (pd * dt) / 3.6e6];
}
// embedded Aladin Lite (loaded on first use): v3 (needs WebGL2), else v2 as on Bhumi (canvas, needs jQuery).
const SKY = { a: null, load: null, v2: false }, SKY_FOV = 3 / 60;   // 3 arcmin (the panel is square, so 3' x 3')
const script = (src) => new Promise((ok, no) => { const sc = el("script", { src }); sc.onload = ok; sc.onerror = no; document.head.append(sc); });
const AL = "https://aladin.cds.unistra.fr/AladinLite/api/";
function loadAladin() {
  if (!SKY.load) SKY.load = script(AL + "v3/latest/aladin.js").then(() => A.init).catch(async () => {
    SKY.v2 = true; document.head.append(el("link", { rel: "stylesheet", href: AL + "v2/latest/aladin.min.css" }));
    await script("https://code.jquery.com/jquery-3.7.1.min.js"); await script(AL + "v2/latest/aladin.min.js");
  });
  return SKY.load;
}
const surveyId = (id) => (SKY.v2 ? id.replace(/^CDS\//, "") : id);
async function renderSky() {
  const box = ge("aladin"), s = S.cur;
  try { await loadAladin(); } catch (e) { SKY.load = null; box.textContent = "sky viewer unavailable (Aladin Lite could not be loaded)"; return; }
  if (S.cur !== s) return;
  const ra = num(s.ra), dec = num(s.dec), w = atEpoch(s, ALLWISE_EPOCH), c = w || [ra, dec];
  if (!SKY.a) {
    box.replaceChildren();
    SKY.a = A.aladin("#aladin", { survey: surveyId(ge("skysurvey").value), fov: SKY_FOV, target: `${c[0]} ${c[1]}`, showReticle: false, showCooGridControl: false, showSimbadPointerControl: false });
    SKY.dr4 = A.catalog({ name: "Gaia DR4 (J2017.5)", shape: "cross", color: "#ffcc00", sourceSize: 18 });
    SKY.wise = A.catalog({ name: "DR4 at 2010.5", shape: "circle", color: "#00b7ff", sourceSize: 22 });
    SKY.a.addCatalog(SKY.dr4); SKY.a.addCatalog(SKY.wise);
  } else { SKY.a.gotoRaDec(c[0], c[1]); SKY.a.setFoV(SKY_FOV); }   // every star opens at 3' x 3', whatever the zoom was
  SKY.dr4.removeAll(); SKY.wise.removeAll();
  SKY.dr4.addSources([A.source(ra, dec)]); if (w) SKY.wise.addSources([A.source(w[0], w[1])]);
}
function setSurvey() { LS("survey", ge("skysurvey").value); if (SKY.a) (SKY.a.setBaseImageLayer || SKY.a.setImageSurvey).call(SKY.a, surveyId(ge("skysurvey").value)); }
// outside links. SIMBAD: Harvard mirror (the Strasbourg site is often down).
function links(s) {
  const a = (href, t) => el("a", { href, target: "_blank", rel: "noopener" }, t);
  return [a(`https://simbad.cfa.harvard.edu/simbad/sim-coo?Coord=${s.ra}+${s.dec}&Radius=5&Radius.unit=arcsec`, "SIMBAD"),
    a(`https://bhumi.flatironinstitute.org/dr4/?source_id=${s.source_id}`, "Bhumi"),
    // ALMA archive: observations whose footprint overlaps 0.1 arcmin around the DR4 position
    a(`https://almascience.org/aq/?raDec=${encodeURIComponent(`${num(s.ra).toFixed(6)} ${num(s.dec).toFixed(6)}, 0.1`)}`, "ALMA"),
    // ESO archive, SPHERE raw-data form: IRDIS polarimetric (DPI) science frames whose pointing is within a 24" box of the DR4 position (IRDIS FoV is about 11")
    a(`https://archive.eso.org/wdb/wdb/eso/sphere/query?coord_sys=eq&format=decimal&coord1=${num(s.ra).toFixed(6)}&coord2=${num(s.dec).toFixed(6)}&box=00+00+24&seq_arm=IRDIS&dp_cat=SCIENCE&dp_tech=POLARIMETRY%25&max_rows_returned=10000`, "IRDIS/DPI"),
    a(`https://exopo.st/#/star/DR4-${s.source_id}`, "exopost"),
    a(`https://mocadb.ca/en/search/results?search-query=Gaia+DR4+${s.source_id}&search-type=star`, "MOCA")]
    .flatMap((x, i) => (i ? [" · ", x] : [x]));
}
// per-star table: AllWISE Source Catalog first, else WISE All-Sky Source Catalog, else AllWISE Reject Table
const WISE_SRC = { allwise: "AllWISE", allsky: "WISE All-Sky", allwise_reject: "AllWISE Reject" };
// top: the basic facts, in three blocks
function renderInfo() {
  const s = S.cur, box = ge("info");
  const blk = (cap, rows, extra) => el("div", { class: "iblk" }, el("div", { class: "icap" }, cap, extra || ""), el("div", { class: "igrid" }, ...rows.flatMap(([k, v]) => [el("span", { class: "k" }, k), el("span", { class: "v" }, v)])));
  const plx = num(s.parallax), dist = num(s.distance_pc);
  const pd = ["parallax (distance)", Number.isFinite(plx) ? `${plx.toFixed(3)} mas (${Number.isFinite(dist) ? dist.toFixed(0) + " pc" : "n/a"})` : "n/a"];
  const star = blk("Star", [["G", fmt(s.phot_g_mean_mag)], ["BP−RP", el("span", {}, fmt(s.bp_rp) + "  · ν_eff ", el("span", num(s.nu_eff) < 1.24 ? { style: "color:#c62828;font-weight:600", title: "ν_eff < 1.24 µm⁻¹: very red source, systematic residuals likely (DPACP-284)" } : {}, fmt(s.nu_eff, 3)))], ["RUWE", noRuweNSS(s) ? "NSS" : fmt(s.ruwe)], ["N(SNR≥10)", hasImg(s) ? fmt(s.n_pix_snr10, 0) + (yes(s.w_cont) ? "  · w_cont" : "") : "no residual image"]], s.spt_espels ? el("span", { class: "sptnote", title: "ESP-ELS spectral type from the BP/RP spectrum (spectraltype_espels) and its quality flag flags_espels_spectraltype (0-7; DPACP-239 uses ≤ 4 for its reference samples)" }, ` · ESP-ELS ${s.spt_espels}, flag ${s.spt_espels_flag}`) : "");
  const pos = blk("Position", [["DR4, J2017.5", `${fmt(s.ra, 6)}°  ${fmt(s.dec, 6)}°`],
      ["pmRA, pmDec", Number.isFinite(num(s.pmra)) ? `${fmt(s.pmra, 2)}, ${fmt(s.pmdec, 2)} mas/yr` : "n/a (no DR4 proper motion)"], pd, ["links", el("span", { class: "links" }, ...links(s))]]);
  const ha = Number.isFinite(num(s.halpha_resid_nm)) ? `${fmt(s.halpha_resid_nm)} ± ${fmt(s.halpha_resid_err_nm)} nm (${s.halpha_class || "n/a"})` : "n/a";
  const ir = blk("2MASS / WISE / Hα", [["J−H, H−Ks", `${fmt(num(s.j_m) - num(s.h_m))}, ${fmt(num(s.h_m) - num(s.ks_m))}`], ["W1−W2, W1−W4", `${fmt(s.w1_w2)}, ${fmt(s.w1_w4)}`],
    ["ph_qual / cc", WISE_SRC[s.wise_src] ? `${s.wise_ph_qual || "n/a"} / ${s.wise_cc_flags || "n/a"} (${WISE_SRC[s.wise_src]})` : "n/a (no WISE match)"], ["EW(Hα)", ha]]);
  box.replaceChildren(star, ir, pos);
}
// likely binary: an elongated (nearly resolved) PSF leaves a bright, compact residual; tested on Garufi+26/H373 disks (4 % flagged, mostly disk hosts in binaries)
const LB_RULE = "likely binary = ipd_gof_harmonic_amplitude > 0.8 and (RUWE > 1.4 or NSS solution) and residual peak > 1e-4 of the G flux and ≥ 60 % of the residual (SNR ≥ 10) within 0.25″";
function likelyBinary(s) {
  const a = num(s.ipd_gof_harmonic_amplitude), pk = num(s.res_peak), c = num(s.res_conc);
  if (!Number.isFinite(a) || !Number.isFinite(pk)) return null;
  return a > 0.8 && (num(s.ruwe) > 1.4 || num(s.non_single_star) > 0) && pk > 1 && c > 0.6;
}
// single by the DPACP-284 §5 single-star reference criteria (their DR3-DR4 proper-motion anomaly cut is not checked)
const SG_RULE = "single = RUWE < 1.2 and ipd_frac_multi_peak = 0 and ipd_gof_harmonic_amplitude < 0.5 and no NSS solution (DPACP-284 single-star reference criteria; the DR3–DR4 proper-motion anomaly is not checked)";
const single284 = (s) => num(s.ruwe) < 1.2 && num(s.ipd_frac_multi_peak) === 0 && num(s.ipd_gof_harmonic_amplitude) < 0.5 && !(num(s.non_single_star) > 0);
function renderFacts() {
  const s = S.cur, box = ge("facts"); box.replaceChildren();
  const tbl = (cap, rows) => el("table", {}, el("caption", {}, cap), ...rows.map(([k, v, st, ti]) => el("tr", st ? { style: st, ...(ti ? { title: ti } : {}) } : {}, el("td", st ? { style: st } : {}, k), el("td", {}, v))));
  const g = el("div", { class: "facts" });
  const ri = hasImg(s), E = (v) => (ri ? v : "");
  if (!ri) g.append(tbl("DPACP-284 statistics", [["no residual image", ""]]), tbl("Residual-image metrics", [["no residual image", ""]]));
  else g.append(tbl("DPACP-284 statistics", [["bar_fill_fraction", fmt(s.bar_fill_fraction, 3)], ["flux_concentration", fmt(s.flux_concentration, 3)], ["mask_fraction", fmt(s.mask_fraction, 3)],
    ["mask_significant_frac", fmt(s.mask_significant_fraction, 3)], ["max_flux_radial_dist", fmt(s.max_flux_radial_dist, 3) + "″"], ["max_flux_radial_ratio", fmt(s.max_flux_radial_dist_ratio, 3)],
    ["n_significant (SNR>15)", fmt(s.n_significant, 0)]]));
  if (ri) g.append(tbl("Residual-image metrics", [["max SNR", fmt(s.max_snr, 1)], ["f_edge", fmt(s.f_edge, 3)], ["median N_obs", fmt(s.nobs_med, 0)], ["w_cont", s.w_cont]]));
  // likely: binary (red, with the criteria it meets), single (blue, all its criteria), or blank
  const lb = likelyBinary(s) === true, sg = !lb && single284(s);
  const RED = "color:#c62828;font-weight:600", BLUE = "color:#1565c0;font-weight:600";
  const on = (inBin) => (lb && inBin ? RED : sg ? BLUE : null);
  g.append(tbl("Binarity indicators", [
    ["likely", lb ? "binary" : sg ? "single" : "", lb ? RED : sg ? BLUE : null, lb ? LB_RULE : sg ? SG_RULE : ""],
    ["RUWE", noRuweNSS(s) ? "NSS" : fmt(s.ruwe), on(num(s.ruwe) > 1.4)],
    ["ipd_frac_multi_peak", s.ipd_frac_multi_peak || "n/a", sg ? BLUE : null],
    ["ipd_gof_harmonic_amp", fmt(s.ipd_gof_harmonic_amplitude, 3), on(true)],
    ["non_single_star", s.non_single_star || "n/a", on(num(s.non_single_star) > 0)],
    ["residual peak / conc.", E(`${fmt(s.res_peak, 2)}e-4 / ${fmt(s.res_conc, 2)}`), lb ? RED : null]]));
  box.append(g);
}
function renderEvidence() {
  const box = ge("evidence"); box.replaceChildren();
  const s = S.cur;
  const card = el("div", { class: "card" }, el("div", { class: "h" }, "External evidence"));
  const kv = (k, v) => el("div", { class: "kv" }, el("b", {}, k), v || "—");
  card.append(kv("name", s.name), kv("SPHERE names", s.sphere_names), kv("Garufi+26", s.garufi_name ? `${s.garufi_name}: ${s.garufi_image_type}${s.garufi_features ? " [" + s.garufi_features + "]" : ""}` : ""),
    kv("Stapper+26", s.stapper_name), kv("Blakely+27", s.blakely27_name), kv("res excess", yes(s.in_resexcess) ? `p_tpl = ${num(s.resexcess_p).toExponential(1)}, most like ${s.resexcess_template} · group ${s.cmd_group}` : ""), ...HOOK.evidence.flatMap((f) => f(s, kv)), kv("disk atlas", s.diskatlas_name ? `${s.diskatlas_name} [${s.diskatlas_categories}]${s.diskatlas_scattered_instruments ? " · " + s.diskatlas_scattered_instruments : ""}` : ""));
  const all = S.ext.get(s.source_id) || [];
  const ims = all.filter((e) => e.available === "True" || e.url).sort((a, b) => (a.type === "disk_scattered" ? 0 : 1) - (b.type === "disk_scattered" ? 0 : 1));
  const th = el("div", { class: "thumbs" });
  for (const e of ims) {
    const cap = `${e.instrument} ${e.band}`.trim() + ` · ${e.reference}` + (e.type && e.type !== "disk_scattered" ? ` · ${e.type}` : "");
    const t = el("div", { class: "thumb", title: e.credit }, extImg(e, { loading: "lazy" }), cap);
    t.addEventListener("click", () => openModal(e, cap));
    th.append(t);
  }
  // all published images come from the disk atlas; link its card for this system (#s=<id>), else the atlas itself
  const atlas = el("a", { href: ATLAS + (s.diskatlas_id ? "#s=" + encodeURIComponent(s.diskatlas_id) : ""), target: "_blank", rel: "noopener" }, s.diskatlas_id ? `disk atlas: ${s.diskatlas_name || s.diskatlas_id}` : "disk atlas");
  card.append(el("div", { class: "h" }, `Published images from the `, atlas, ` (${ims.length})`), ims.length ? th : el("div", { class: "muted" }, "none in the disk atlas"));
  box.append(card);
}
// external image: the published copy (disk atlas URL) first, the package cache (ext/) if that fails
function extSources(e) { const loc = e.available === "True" ? PKG + e.file : null; return [e.url || loc, e.url ? loc : null].filter(Boolean); }
function extImg(e, attrs = {}, img = null) {
  const src = extSources(e); img = img || el("img", { alt: "", ...attrs }); let k = 0;
  img.onerror = () => { if (++k < src.length) img.src = src[k]; else { img.onerror = null; img.removeAttribute("src"); img.alt = "image not available"; img.title = e.url || e.file; } };
  img.src = src[0]; return img;
}
function openModal(e, cap) {
  const img = ge("mimg"), bar = ge("mbar"); bar.style.display = "none";
  img.onload = () => { const aps = num(e.arcsec_per_px); if (aps > 0) { bar.style.width = (img.clientWidth / img.naturalWidth) / aps + "px"; bar.style.display = "block"; } };
  extImg(e, {}, img); ge("mcap").textContent = cap + (e.credit ? ` — ${e.credit}` : "") + (num(e.arcsec_per_px) > 0 ? ` · ${e.arcsec_per_px}″/px` : " · scale unknown");
  ge("modal").hidden = false;
}

// ---------------- label form ----------------
// labels are written as stage 1; a star that already has a stage-2 label (from the former blind two-stage workflow) keeps editing that one
function editStage(sid) { return lab(sid, 2) ? 2 : 1; }
function current(sid) { return lab(sid, editStage(sid)) || {}; }
function renderForm() {
  const r = current(S.cur.source_id);
  ge("classbtns").replaceChildren(...CLASSES.map(([k, t], i) => { const x = el("button", { class: r.primary_class === k ? "on" : "" }, `${i + 1}  ${t}`); x.onclick = () => setFields({ primary_class: k }); return x; }),
    (() => { const x = el("button", { class: "clear" }, "q  clear"); x.onclick = clearChoices; return x; })());
  ge("tagbox").replaceChildren(...MORPH.map((t) => { const c = el("input", { type: "checkbox" }); c.checked = (r.morph_tags || []).includes(t); c.onchange = () => toggleTag(t, c.checked); return el("label", {}, c, " " + t); }));
  ge("extbtns").replaceChildren(...EXTMATCH.map((t) => { const x = el("button", { class: r.external_match === t ? "on" : "" }, t); x.onclick = () => setFields({ external_match: t }); return x; }));
  if (document.activeElement !== ge("comment")) ge("comment").value = r.comment || "";
}
function stopClock() { if (S.cur && S.shownAt) { const k = S.cur.source_id; S.spent.set(k, (S.spent.get(k) || 0) + (performance.now() - S.shownAt) / 1000); S.shownAt = performance.now(); } }
function newRecord(sid, stage, base) {
  stopClock(); const o = opts();
  return { source_id: sid, annotator: S.annotator, stage, timestamp: new Date().toISOString(), app_version: APP_VERSION, ext_snapshot: S.extSnapshot,
    primary_class: base.primary_class ?? null, morph_tags: base.morph_tags || [], external_match: base.external_match ?? null, comment: base.comment ?? null,
    time_spent_s: +(S.spent.get(sid) || 0).toFixed(1), display: { snr: o.snr === "none" ? null : +o.snr, stretch: o.stretch, cmap: o.cmap, lim: +o.lim, segout: o.segout, cont: o.cont, panel2: o.panel2 } };
}
function setFields(f) {
  const sid = S.cur.source_id, st = editStage(sid);
  saveRecord(newRecord(sid, st, { ...current(sid), ...f })); renderForm(); renderStatus();
}
function clearChoices() {
  const r = current(S.cur.source_id); if (!r.primary_class && !(r.morph_tags || []).length && !r.external_match) return;
  setFields({ primary_class: null, morph_tags: [], external_match: null });
}
function toggleTag(t, on) {
  const cur = current(S.cur.source_id).morph_tags || []; setFields({ morph_tags: on ? [...new Set([...cur, t])] : cur.filter((x) => x !== t) });
}
let commentTimer = null;

// ---------------- queue ----------------
function hashStr(s) { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
let RANDOM_ORDER = null;
// range filters (empty = no limit). RA in hours and Dec in degrees (DR4 J2017.5; RA min > max wraps through 0 h), distance in pc,
// and two free ones on any parameter-plot quantity. A star without a value is dropped once that range has a limit.
const RANGES = ["ra", "dec", "dist", "c1", "c2"], RANGE_INPUTS = RANGES.flatMap((k) => [k + "min", k + "max"]);
let RG = {};
const rparam = (k) => (k === "c1" || k === "c2" ? ge(k + "p").value : k === "dist" ? "dist" : null);
function readRanges() {
  RG = {};
  for (const k of RANGES) { const v = (x) => (ge(k + x).value.trim() === "" ? NaN : +ge(k + x).value); const lo = v("min"), hi = v("max"); if (Number.isFinite(lo) || Number.isFinite(hi)) RG[k] = [lo, hi]; }
}
function inRanges(s) {
  for (const [k, [lo, hi]] of Object.entries(RG)) {
    const x = k === "ra" ? num(s.ra) / 15 : k === "dec" ? num(s.dec) : PARAMS[rparam(k)][1](s);
    if (!Number.isFinite(x)) return false;
    if (k === "ra" && Number.isFinite(lo) && Number.isFinite(hi) && lo > hi) { if (!(x >= lo || x <= hi)) return false; continue; }
    if ((Number.isFinite(lo) && !(x >= lo)) || (Number.isFinite(hi) && !(x <= hi))) return false;
  }
  return true;
}
const filtersOn = () => S.tagAnd || S.tagOn.size !== TAGS.length || S.tagEx.size > 0 || FLAGS.some(([k]) => S.flag[k] !== "any") || S.typeOff.size > 0 || Object.keys(RG).length > 0;
const inSel = (s) => {
  if (!S.noimg && !hasImg(s)) return false;
  for (const c of S.tagEx) if (yes(s[c])) return false;
  if (S.tagAnd || S.tagOn.size !== TAGS.length) {   // with every tag on, union keeps all stars; intersection still needs every tag
    const on = [...S.tagOn]; if (!(S.tagAnd ? on.length > 0 && on.every((c) => yes(s[c])) : on.some((c) => yes(s[c])))) return false;
  }
  for (const [k, , f] of FLAGS) { const v = S.flag[k]; if (v !== "any" && f(s) !== (v === "only")) return false; }
  if (S.typeOff.has(s.cmd_group || "unknown")) return false;
  return inRanges(s);
};
function setupRanges() {
  const opts = Object.entries(PARAMS).map(([k, v]) => el("option", { value: k }, v[0]));
  ge("c1p").replaceChildren(...opts.map((o) => o.cloneNode(true))); ge("c2p").replaceChildren(...opts);
  const saved = LS("ranges_h") || {};   // new key: RA was in degrees before
  ge("c1p").value = PARAMS[saved.c1p] ? saved.c1p : "w1w4"; ge("c2p").value = PARAMS[saved.c2p] ? saved.c2p : "ha";
  for (const k of RANGE_INPUTS) { ge(k).value = saved[k] ?? ""; ge(k).addEventListener("change", applyRanges); }
  for (const k of ["c1p", "c2p"]) ge(k).addEventListener("change", applyRanges);
  ge("rangeclear").onclick = () => { RANGE_INPUTS.forEach((k) => (ge(k).value = "")); applyRanges(); };
  readRanges();
}
function applyRanges() {
  for (const k of RANGE_INPUTS) { const v = ge(k).value.trim(); ge(k).style.background = v !== "" && !Number.isFinite(+v) ? "#fdd" : ""; }
  readRanges(); LS("ranges_h", Object.fromEntries([...RANGE_INPUTS, "c1p", "c2p"].map((k) => [k, ge(k).value.trim()])));
  refilter();
}
function buildQueue(keep = true) {
  if (!RANDOM_ORDER) { const r = rng(hashStr("seed:" + S.annotator)), a = S.all.map((s) => s.source_id); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } RANDOM_ORDER = a; }
  let q = RANDOM_ORDER.slice(); const ord = ge("order").value, fs = ge("fstatus").value, fc = ge("fclass").value;
  q = q.filter((sid) => {
    const s = S.byId.get(sid), r2 = lab(sid, 2), f = finalLab(sid);
    if (!inSel(s)) return false;
    if (fs === "unlabelled" && isLabelled(sid)) return false;
    if (fs === "labelled" && !isLabelled(sid)) return false;
    if (fc && !(f && String(f.primary_class) === fc)) return false;
    return true;
  });
  if (ord === "unlabelled") q.sort((a, b) => isLabelled(a) - isLabelled(b));
  const npx = (sid) => { const v = num(S.byId.get(sid).n_pix_snr10); return Number.isFinite(v) ? v : -1; };   // no residual image: last
  if (ord === "npix") q.sort((a, b) => npx(b) - npx(a));
  if (ord === "g") q.sort((a, b) => num(S.byId.get(a).phot_g_mean_mag) - num(S.byId.get(b).phot_g_mean_mag));
  S.queue = q;
  const i = keep && S.cur ? q.indexOf(S.cur.source_id) : -1; S.pos = Math.max(i, 0);
}
function step(d) { if (!S.queue.length) return; S.pos = Math.max(0, Math.min(S.queue.length - 1, S.pos + d)); show(S.queue[S.pos]); }
function updateProgress() {
  let n = 0, k = 0;
  for (const s of S.stars) if (inSel(s)) { n++; if (isLabelled(s.source_id)) k++; }
  ge("progbar").style.width = n ? (100 * k) / n + "%" : "0";
  ge("progtxt").textContent = `${k} / ${n} labelled${filtersOn() ? " (selected sample)" : ""}`;
}

// ---------------- My label and Target views ----------------
const cellText = (v) => (v == null || (typeof v === "number" && !Number.isFinite(v)) ? "" : String(v));
// generic sortable table with lazily drawn thumbnails; a row click opens the star in Classify
function fillTable(tid, cols, rows, sort, rerender) {
  const tb = ge(tid);
  tb.tHead.replaceChildren(el("tr", {}, ...cols.map(([c, t]) => el("th", { onclick: () => { sort.dir = sort.col === c ? -sort.dir : 1; sort.col = c; rerender(); } }, t + (sort.col === c ? (sort.dir > 0 ? " ▲" : " ▼") : "")))));
  const top = document.querySelector("header").offsetHeight + "px"; tb.tHead.querySelectorAll("th").forEach((th) => (th.style.top = top));   // header height varies
  const bad = (v) => cellText(v) === "";   // missing values sort last either way
  rows.sort((a, b) => { const x = a.v[sort.col], y = b.v[sort.col]; if (bad(x) || bad(y)) return bad(x) - bad(y); return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * sort.dir; });
  if (tb._io) tb._io.disconnect();
  const io = (tb._io = new IntersectionObserver((ents) => ents.forEach((e) => { if (e.isIntersecting) { io.unobserve(e.target); drawThumb(e.target, S.byId.get(e.target.dataset.sid)); } }), { rootMargin: "300px" }));
  const body = tb.tBodies[0]; body.replaceChildren();
  for (const x of rows.slice(0, 3000)) {
    const cv = el("canvas", { "data-sid": x.s.source_id }); io.observe(cv);
    const tr = el("tr", {}, ...cols.map(([c]) => el("td", {}, c === "thumb" ? cv : c === "del" ? x.del || "" : c === "timestamp" ? String(x.v[c]).replace("T", " ").slice(0, 19) : cellText(x.v[c]))));
    tr.onclick = () => { setView("classify"); show(x.s.source_id); }; body.append(tr);
  }
}
const rowFilter = (rows, cols, id) => { const f = ge(id).value.toLowerCase(); return f ? rows.filter((x) => cols.some(([c]) => String(x.v[c] ?? "").toLowerCase().includes(f))) : rows; };

// My label: the labels (latest record per star × annotator)
let TSORT = { col: "timestamp", dir: -1 };
function renderTable() {
  const cols = [["del", ""], ["thumb", ""], ["source_id", "source_id"], ["name", "name"], ["samples", "samples"], ["annotator", "annotator"], ["primary_class", "class"], ["morph_tags", "tags"], ["external_match", "external"], ["comment", "comment"], ["time_spent_s", "s"], ["timestamp", "time"]];
  const recs = latestRecords(S.records).filter((r) => S.byId.has(String(r.source_id)));
  const rows = rowFilter(recs.map((r) => { const s = S.byId.get(String(r.source_id)); return { r, s, v: { ...r, name: s.name, samples: tagNames(s).join(", "), primary_class: r.primary_class ? classLabel(r.primary_class) : "", morph_tags: (r.morph_tags || []).join(", ") },
    del: r.annotator === S.annotator ? el("button", { class: "del", title: "delete this label", onclick: (e) => { e.stopPropagation(); deleteRow(r); } }, "✕") : null }; }), cols, "tfilter");
  fillTable("ltable", cols, rows, TSORT, renderTable);
  ge("tcount").textContent = `${rows.length} label rows (latest per star × annotator)`;
}

function labelsChanged() { reindex(); buildQueue(); if (S.cur) { renderStarText(); renderForm(); } renderTable(); }
// delete one row of My label at once: every record of (star, own annotator, stage); the server appends them to labels_deleted.jsonl
async function deleteRow(r) {
  const k = rkey(r);
  if (S.server) {
    try { await post("api/delete", { source_id: String(r.source_id), stage: r.stage }); }
    catch (e) { ge("clrres").textContent = "delete failed: " + e.message; return; }
  }
  S.records = S.records.filter((x) => rkey(x) !== k); LS("records_" + S.annotator, S.records.filter((x) => x.annotator === S.annotator));
  LS(PK(), (LS(PK()) || []).filter((x) => rkey(x) !== k));
  labelsChanged(); ge("clrres").textContent = `deleted ${r.source_id} stage ${r.stage}`;
}

// clear all of this annotator's labels, after an inline confirmation (the server keeps a backup file)
function askClear() {
  const n = S.records.filter((r) => r.annotator === S.annotator).length;
  ge("clrres").textContent = "";
  if (!n) { ge("clrres").textContent = "no labels to clear"; return; }
  ge("clrmsg").textContent = `Delete all ${n} label records of annotator ${S.annotator}?`;
  ge("clrall").hidden = true; ge("clrask").hidden = false;
}
function cancelClear() { ge("clrask").hidden = true; ge("clrall").hidden = false; }
async function doClear() {
  cancelClear(); let msg;
  if (S.server) {
    try { const j = await post("api/clear"); msg = `cleared ${j.removed} records` + (j.backup ? ` (backup: ${j.backup} in the labels folder)` : ""); }
    catch (e) { ge("clrres").textContent = "clear failed: " + e.message; return; }
  } else msg = "cleared (browser storage)";
  S.records = S.records.filter((r) => r.annotator !== S.annotator); LS("records_" + S.annotator, []); LS(PK(), []);
  labelsChanged(); ge("clrres").textContent = msg;
}

// Target: stars in the current Classify queue (same filters) whose own final label is disk or missing
const NOT_TARGET = new Set(["ambient", "contamination", "non-detection", "evolved"]);
let GSORT = { col: "order", dir: 1 };
// Target photometry, Gaia to WISE: [table key, manifest column, header]; exported under the manifest column name
const TMAGS = [["g", "phot_g_mean_mag", "G"], ["bp", "phot_bp_mean_mag", "BP"], ["rp", "phot_rp_mean_mag", "RP"], ["j", "j_m", "J"], ["h", "h_m", "H"], ["ks", "ks_m", "Ks"],
  ["w1", "w1mpro", "W1"], ["w2", "w2mpro", "W2"], ["w3", "w3mpro", "W3"], ["w4", "w4mpro", "W4"]];
let GLAST = null;   // rows as shown (filter + sort), for export
function exportTarget() {
  if (!GLAST) return;
  const names = { order: "queue_pos", source_id: "dr4_source_id", ra: "ra_dr4_j2017p5", dec: "dec_dr4_j2017p5", dist: "distance_pc", ...Object.fromEntries(TMAGS.map(([c, m]) => [c, m])), ruwe: "ruwe", npix: "n_pix_snr10", cls: "my_label", comment: "comment", name: "name", samples: "samples" };
  const lines = [GLAST.cols.map(([c]) => names[c] || c).join(","), ...GLAST.rows.map((x) => GLAST.cols.map(([c]) => csvCell(cellText(x.v[c]))).join(","))];
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "_");
  download(`target_${S.annotator}_${stamp}.csv`, lines.join("\n") + "\n", "text/csv");
  setTimeout(() => download(`target_${S.annotator}_${stamp}.json`, JSON.stringify(viewSettings(GLAST.rows.length), null, 1) + "\n", "application/json"), 400);
}
// the filter settings that produce the current Target list; import applies them again (applyView)
function viewSettings(nRows) {
  return { kind: "target_view", version: 1, app_version: APP_VERSION, exported: new Date().toISOString(), annotator: S.annotator,
    n_rows: nRows, n_package: S.stars.length, include: [...S.tagOn], exclude: [...S.tagEx], intersection: S.tagAnd, flags: { ...S.flag },
    type_excluded: [...S.typeOff], ranges: Object.fromEntries([...RANGE_INPUTS, "c1p", "c2p"].map((k) => [k, ge(k).value.trim()])),
    order: ge("order").value, status: ge("fstatus").value, class: ge("fclass").value, text_filter: ge("gfilter").value, sort: { ...GSORT },
    user_tags: USERTAGS.map((u) => u.name), no_residual_image: !!S.noimg };
}
function applyView(v) {
  const known = (a) => (a || []).filter((c) => TAGS.some(([t]) => t === c)), miss = [...(v.include || []), ...(v.exclude || [])].filter((c) => !TAGS.some(([t]) => t === c));
  S.tagOn = new Set(known(v.include)); S.tagEx = new Set(known(v.exclude)); S.tagAnd = !!v.intersection;
  S.flag = { ...Object.fromEntries(FLAGS.map(([k]) => [k, "any"])), ...(v.flags || {}) }; S.typeOff = new Set((v.type_excluded || []).filter((t) => GROUPS.some((G) => G[1] === t)));
  for (const [k, val] of Object.entries(v.ranges || {})) if (ge(k)) ge(k).value = val;
  for (const [id, val] of [["order", v.order], ["fstatus", v.status], ["fclass", v.class]]) if (val != null && [...ge(id).options].some((o) => o.value === val)) ge(id).value = val;
  ge("gfilter").value = v.text_filter || ""; if (v.sort?.col) GSORT = { col: v.sort.col, dir: v.sort.dir || 1 };
  if (v.no_residual_image != null && !!v.no_residual_image !== !!S.noimg) setNoImg(v.no_residual_image);
  saveChips(); applyRanges(); setView("target");
  const n = GLAST ? GLAST.rows.length : 0, notes = [];
  if (miss.length) notes.push(`tags not available here (left out): ${miss.join(", ")}`);
  if (v.n_package !== S.stars.length) notes.push(`package had ${v.n_package} stars when exported, now ${S.stars.length}`);
  alert(`view from ${v.exported ? v.exported.slice(0, 16).replace("T", " ") : "?"} (${v.annotator || "?"}) applied: ${n} stars listed now, ${v.n_rows} when exported` + (notes.length ? "\n" + notes.join("\n") : ""));
}
// two parameter plots of the stars listed in Target (blue), over all package stars (grey); default CMD and RA/Dec
const TPLOT_DEF = [PRESETS.cmd, PRESETS.sky];
function drawTargetPlot(k) {
  // the canvas fills its box (half the width of the Classify panel row), so it is drawn at the box's own pixel size
  const W = Math.max(380, Math.round(ge(`tp${k}`).parentElement.clientWidth) || 460), H = Math.round(W * 0.72), L = 60, R = 12, T = 12, B = 44, PW = W - L - R, PH = H - T - B, ctx = hiDPI(`tp${k}`, W, H);
  const px = ge(`tp${k}x`).value, py = ge(`tp${k}y`).value, lx = ge(`tp${k}lx`).checked, ly = ge(`tp${k}ly`).checked;
  LS(`tplot${k}`, { px, py, lx, ly });
  const tr = (v, lg) => (lg ? (v > 0 ? Math.log10(v) : NaN) : v);
  const pts = (rows, get) => { const out = []; for (const r of rows) { const s = get(r), x = tr(PARAMS[px][1](s), lx), y = tr(PARAMS[py][1](s), ly); if (Number.isFinite(x) && Number.isFinite(y)) out.push([x, y, r]); } return out; };
  const all = pts(S.stars, (s) => s), tg = pts(GLAST ? GLAST.rows : [], (r) => r.s);
  const q = (i) => { const v = Float64Array.from(all, (p) => p[i]).sort(); return [quant(v, 0.002), quant(v, 0.998)]; };
  const xr = padLim(q(0)), yr = padLim(q(1)), { X, Y, invY } = plotAxes(px, py, xr, yr, L, T, PW, PH);
  ctx.save(); ctx.beginPath(); ctx.rect(L, T, PW, PH); ctx.clip();
  ctx.fillStyle = "rgba(120,120,120,0.30)"; for (const [x, y] of all) ctx.fillRect(X(x) - 1.3, Y(y) - 1.3, 2.6, 2.6);
  ctx.fillStyle = "rgba(255,140,26,0.9)"; ctx.strokeStyle = "#000"; ctx.lineWidth = 0.8;   // listed stars: orange circles with a black edge
  for (const [x, y] of tg) { ctx.beginPath(); ctx.arc(X(x), Y(y), 3.8, 0, 2 * Math.PI); ctx.fill(); ctx.stroke(); }
  ctx.restore();
  ge(`tp${k}`)._hits = { W, pts: tg.map(([x, y, r]) => [X(x), Y(y), r]).filter(([a, b]) => a >= L && a <= L + PW && b >= T && b <= T + PH) };   // for hover and click
  plotFrame(ctx, W, H, L, T, PW, PH, X, Y, xr, yr, px, py, lx, ly);
  ge(`tp${k}info`).textContent = `orange: ${tg.length} of ${GLAST ? GLAST.rows.length : 0} listed stars with both values · grey: all ${all.length} package stars${invY ? " · y inverted (magnitude)" : ""}`;
}
function drawTargetPlots() { if (S.view === "target") for (const k of [1, 2]) drawTargetPlot(k); }
let TPRESIZE = 0; window.addEventListener("resize", () => { clearTimeout(TPRESIZE); TPRESIZE = setTimeout(drawTargetPlots, 200); });
function setupTargetPlots() {
  const opts = () => Object.entries(PARAMS).map(([k, v]) => el("option", { value: k }, v[0]));
  for (const k of [1, 2]) {
    for (const a of ["x", "y"]) ge(`tp${k}${a}`).replaceChildren(...opts());
    const set = (px, py, lx, ly) => { ge(`tp${k}x`).value = px; ge(`tp${k}y`).value = py; ge(`tp${k}lx`).checked = lx ?? !!PARAMS[px][3]; ge(`tp${k}ly`).checked = ly ?? !!PARAMS[py][3]; };
    const p = LS(`tplot${k}`); if (p && PARAMS[p.px] && PARAMS[p.py]) set(p.px, p.py, p.lx, p.ly); else set(...TPLOT_DEF[k - 1]);
    for (const a of ["x", "y"]) ge(`tp${k}${a}`).addEventListener("change", () => { ge(`tp${k}l${a}`).checked = !!PARAMS[ge(`tp${k}${a}`).value][3]; drawTargetPlot(k); });
    for (const a of ["lx", "ly"]) ge(`tp${k}${a}`).addEventListener("change", () => drawTargetPlot(k));
    // the listed star nearest to the pointer (within 8 px): hover shows it, click opens it in Classify
    const cv = ge(`tp${k}`), near = (e) => {
      const h = cv._hits; if (!h) return null; const f = h.W / cv.clientWidth, mx = e.offsetX * f, my = e.offsetY * f; let best = null, bd = 64;
      for (const p of h.pts) { const d = (p[0] - mx) ** 2 + (p[1] - my) ** 2; if (d < bd) { bd = d; best = p[2]; } }
      return best;
    };
    cv.addEventListener("mousemove", (e) => { const r = near(e); cv.style.cursor = r ? "pointer" : ""; cv.title = r ? `#${r.v.order}  ${r.s.source_id}${r.s.name ? "  " + r.s.name : ""} (click to open)` : ""; });
    cv.addEventListener("click", (e) => { const r = near(e); if (r) { setView("classify"); show(r.s.source_id); } });
    ge(`tp${k}pre`).replaceChildren(...[["cmd", "CMD"], ["sky", "RA / Dec"], ["wise", "W1−W2 / W1−W4"], ["fcbf", "bar_fill / flux_conc."]].map(([pk, t]) => el("button", { onclick: () => { set(...PRESETS[pk]); drawTargetPlot(k); } }, t)));
  }
}
let PLOTJOB = null;   // running panel-plot job of this page
async function plotTarget() {
  const m = ge("gplotmsg");
  if (!GLAST || !GLAST.rows.length) { m.textContent = "no stars listed"; return; }
  const n = GLAST.rows.length, pages = Math.ceil(n / 16);
  if (n > 160 && !confirm(`Plot ${n} stars on ${pages} pages? This takes roughly ${Math.max(1, Math.round(n / 300))}-${Math.round(n / 100) + 1} min on mpcdf.`)) return;
  const rows = GLAST.rows.filter((x) => hasImg(x.s)).map((x) => ({ source_id: x.v.source_id, number: x.v.order, label: x.s.name || "" }));
  if (!rows.length) { m.textContent = "none of the listed stars has a residual image"; return; }
  const title = `Target list of ${S.annotator}, ${rows.length} stars, ${new Date().toISOString().slice(0, 10)}`;
  try { PLOTJOB = (await post("api/plot", { rows, title })).job; } catch (e) { m.textContent = "panel plot: " + e.message; return; }
  ge("gplot").disabled = true; pollPlot();
}
async function pollPlot() {
  const m = ge("gplotmsg"); let st;
  try { st = await (await fetch("api/plot/" + PLOTJOB, NC)).json(); } catch (e) { m.textContent = "panel plot: lost contact with the server"; ge("gplot").disabled = false; return; }
  if (st.state === "running") { m.textContent = `plotting ${st.n} stars… ${st.elapsed_s} s`; setTimeout(pollPlot, 3000); return; }
  ge("gplot").disabled = false;
  if (st.state === "done") m.replaceChildren(`${st.n} stars plotted in ${st.elapsed_s} s: `, ...st.files.flatMap((f) => [el("a", { href: "plots/" + f, target: "_blank" }, f.endsWith(".pdf") ? "PDF" : f.endsWith("_page1.png") ? "page 1 (PNG)" : "PNG"), " "]));
  else { m.textContent = "panel plot failed: " + (st.log || "").trim().split("\n").pop(); console.log(st.log); }
}
function renderTarget() {
  buildQueue();
  const cols = [["thumb", ""], ["order", "#"], ["source_id", "source_id"], ["name", "name"], ["samples", "samples"], ["ra", "RA (°)"], ["dec", "Dec (°)"], ["dist", "d (pc)"],
    ...TMAGS.map(([c, , t]) => [c, t]), ["ruwe", "RUWE"], ["npix", "N(SNR≥10)"], ["cls", "my label"], ["comment", "comment"]];
  // with a class chosen in the Classify filters the queue holds only that class: list all of it; with "any", leave out NOT_TARGET classes
  const fc = ge("fclass").value;
  const all = S.queue.map((sid, i) => ({ sid, i, f: finalLab(sid) })).filter((x) => fc || !(x.f && NOT_TARGET.has(String(x.f.primary_class))));
  const r1 = (v, d) => (Number.isFinite(num(v)) ? +num(v).toFixed(d) : NaN);
  const rows = rowFilter(all.map(({ sid, i, f }) => { const s = S.byId.get(sid); return { s, v: { order: i + 1, source_id: s.source_id, name: s.name, samples: tagNames(s).join(", "), ra: r1(s.ra, 6), dec: r1(s.dec, 6), dist: r1(s.distance_pc, 0), ...Object.fromEntries(TMAGS.map(([c, m]) => [c, r1(s[m], 3)])), ruwe: noRuweNSS(s) ? "NSS" : r1(s.ruwe, 2), npix: num(s.n_pix_snr10), cls: f ? classLabel(f.primary_class) : "", comment: f ? f.comment || "" : "" } }; }), cols, "gfilter");
  fillTable("gtable", cols, rows, GSORT, renderTarget);
  GLAST = { cols: cols.filter(([c]) => c !== "thumb"), rows }; drawTargetPlots();
  const nd = all.filter((x) => x.f && String(x.f.primary_class) === "disk").length;
  ge("gcount").textContent = fc ? `${rows.length} stars labelled ${classLabel(fc)} (all of the Classify queue)` : `${rows.length} stars (${nd} labelled disk, ${all.length - nd} with no class yet) of ${S.queue.length} in the Classify queue`;
}

// ---------------- agreement view ----------------
function confusion(pairs) {
  const K = CKEYS.length, M = Array.from({ length: K }, () => Array(K).fill(0)); let n = 0, agree = 0;
  for (const [a, b] of pairs) { const i = CKEYS.indexOf(a), j = CKEYS.indexOf(b); if (i < 0 || j < 0) continue; M[i][j]++; n++; if (i === j) agree++; }
  const ra = M.map((r) => r.reduce((x, y) => x + y, 0)), cb = M[0].map((_, j) => M.reduce((x, r) => x + r[j], 0));
  const pe = n ? ra.reduce((s, v, i) => s + v * cb[i], 0) / (n * n) : 0, po = n ? agree / n : 0;
  return { M, n, po, kappa: pe < 1 ? (po - pe) / (1 - pe) : NaN };
}
function cmTable(title, c, la, lb) {
  return el("div", {}, el("b", {}, title), el("div", { class: "muted small" }, `${c.n} stars · agreement ${(100 * c.po).toFixed(1)}% · Cohen's κ ${Number.isFinite(c.kappa) ? c.kappa.toFixed(3) : "n/a"} · rows ${la}, columns ${lb}`),
    el("table", { class: "cm" }, el("tr", {}, el("th", {}, ""), ...CKEYS.map((t) => el("th", {}, t))),
      ...c.M.map((r, i) => el("tr", {}, el("th", {}, CKEYS[i]), ...r.map((v, j) => el("td", { class: i === j ? "d" : "" }, v ? String(v) : ""))))));
}
function renderAgree() {
  const box = ge("agree"); box.replaceChildren();
  const anns = [...new Set(S.records.map((r) => r.annotator))].sort(), sids = S.stars.map((s) => s.source_id);
  box.append(el("p", { class: "muted" }, `annotators with labels: ${anns.join(", ") || "none"}`));
  for (let i = 0; i < anns.length; i++) for (let j = i + 1; j < anns.length; j++)
    box.append(cmTable(`${anns[i]} vs ${anns[j]}`, confusion(sids.map((s) => [finalLab(s, anns[i])?.primary_class, finalLab(s, anns[j])?.primary_class])), anns[i], anns[j]));
}

// ---------------- export / import ----------------
function download(name, text, type) { const a = el("a", { href: URL.createObjectURL(new Blob([text], { type })), download: name }); document.body.append(a); a.click(); a.remove(); }
function setupExport() {
  if (S.server) { ge("exp_csv").href = "api/export/labels.csv"; ge("exp_jsonl").href = "api/export/labels.jsonl"; }
  else {
    ge("exp_csv").onclick = () => download("labels.csv", toCSV(S.records), "text/csv");
    ge("exp_jsonl").onclick = () => download("labels.jsonl", S.records.map((r) => JSON.stringify(r)).join("\n") + "\n", "application/x-ndjson");
  }
  ge("importfile").onchange = async (ev) => {
    const f = ev.target.files[0]; if (!f) return; const text = await f.text(); ev.target.value = "";
    if (/\.json$/i.test(f.name)) { let v = null; try { v = JSON.parse(text); } catch (e) { /* not a view */ } if (v?.kind === "target_view") return applyView(v); }
    const got = /\.(csv|tsv|txt)$/i.test(f.name) ? idsFromCSV(text) : null;
    if (got?.error) return alert(`${f.name}: ${got.error}`);
    const ids = got?.ids;
    if (ids) {
      const inPkg = ids.filter((x) => S.byId.has(x) && !S.byId.get(x)._extra), name = f.name.replace(/\.csv$/i, "");
      if (!inPkg.length) return alert(`${f.name}: none of its ${ids.length} source_ids is in the package` + (ids.length ? "" : " (no usable source_ids found)"));
      addUserTag(name, inPkg, ids.length - inPkg.length); saveChips();
      return alert(`tag "my: ${name}": ${inPkg.length} stars` + (ids.length > inPkg.length ? `; ${ids.length - inPkg.length} source_ids not in the package were left out` : "") + "\n(temporary: kept for this browser tab; x after the tag deletes it)");
    }
    if (S.server) {
      const j = await (await fetch("api/import", { method: "POST", body: text })).json();
      if (j.error) return alert(j.error);
      S.records = await (await fetch("api/labels")).json(); alert(`read ${j.read} records, added ${j.added}`);
    } else {
      const recs = text.trimStart().startsWith("source_id") ? parseCSV(text).map((r) => ({ ...r, stage: +r.stage, primary_class: r.primary_class || null,
        morph_tags: r.morph_tags ? r.morph_tags.split(";") : [], display: r.display ? JSON.parse(r.display) : {}, blind: r.blind === "" ? null : r.blind === "true", time_spent_s: r.time_spent_s ? +r.time_spent_s : null,
        external_match: r.external_match || null, comment: r.comment || null, ext_snapshot: r.ext_snapshot || null })) : text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
      const have = new Set(S.records.map((r) => JSON.stringify(r))); const add = recs.filter((r) => !have.has(JSON.stringify(r)));
      S.records.push(...add); LS("records_" + S.annotator, S.records); alert(`read ${recs.length}, added ${add.length}`);
    }
    reindex(); buildQueue(); if (S.cur) show(S.cur.source_id); if (S.view !== "classify") setView(S.view);
  };
}

// ---------------- wiring ----------------
function setView(v) {
  S.view = v; for (const x of ["classify", "table", "target", "agree"]) ge("v-" + x).hidden = x !== v;
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("on", b.dataset.view === v));
  if (v === "table") renderTable(); if (v === "target") renderTarget(); if (v === "agree") renderAgree();
}
// local server only: a star outside the package (any of the 7.04 M residual-image sources), looked up by app.py and cached there.
// It is not in S.stars (counts, queue, plots, Target), only in S.byId, so it can be shown, labelled and listed in My label.
function addExtra({ row, sed }) {
  const s = addGroup({ ...row, _extra: true }); if (S.byId.has(s.source_id) && !S.byId.get(s.source_id)._extra) return S.byId.get(s.source_id);
  S.byId.set(s.source_id, s); if (sed) S.sed[s.source_id] = sed; return s;
}
async function lookupOutside(q) {
  ge("search").style.background = "#ffd"; ge("qpos").textContent = `looking up Gaia DR4 ${q} in the 7.04 M residual images…`;
  try {
    const r = await fetch(`api/star/${q}`), j = await r.json(); ge("search").style.background = "";
    if (!r.ok) { ge("qpos").textContent = j.error || "lookup failed"; return null; }
    return addExtra(j);
  } catch (e) { ge("search").style.background = ""; ge("qpos").textContent = "lookup failed: " + e.message; return null; }
}
async function search(q) {
  q = q.trim(); if (!q) return;
  let hit = S.byId.get(q);
  if (!hit && S.server && /^\d{6,20}$/.test(q)) hit = await lookupOutside(q);
  hit = hit || S.all.find((s) => s.source_id.startsWith(q));
  if (!hit) { const l = q.toLowerCase().replace(/\s+/g, ""); hit = S.all.find((s) => [s.name, s.sphere_names, s.garufi_name, s.stapper_name, s.blakely27_name, s.diskatlas_name, ...HOOK.names.map((k) => s[k])].some((n) => (n || "").toLowerCase().replace(/\s+/g, "").includes(l))); }
  if (!hit) { ge("search").style.background = "#fdd"; setTimeout(() => (ge("search").style.background = ""), 600); return; }
  setView("classify"); show(hit.source_id);
}
function onKey(e) {
  const t = e.target; if (e.key === "Escape") { ge("modal").hidden = true; ge("help").hidden = true; t.blur && t.blur(); return; }
  if (t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && t.type !== "checkbox") || t.tagName === "SELECT" || S.view !== "classify" || !S.cur) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key;
  if (k === "ArrowRight" || k === "n") step(1);
  else if (k === "ArrowLeft" || k === "p") step(-1);
  else if (k.length === 1 && k >= "1" && k <= String(CLASSES.length)) setFields({ primary_class: CKEYS[+k - 1] });
  else if (k === "q") clearChoices();
  else if (k === "s") { const i = SNR_STEPS.indexOf(ge("snr").value); ge("snr").value = SNR_STEPS[(i + 1) % SNR_STEPS.length]; redraw(); }
  else return;
  e.preventDefault();
}
// ---------------- login ----------------
// with the server: name + shared password checked there, a signed cookie keeps the login.
// encrypted static site: the password must open the check value (and is the key to the target list).
// plain static files: only the name matters.
function showLogin() {
  return new Promise((done) => {
    const box = ge("login"); box.hidden = false; ge("lerr").textContent = "";
    ge("lname").value = S.annotator || LS("lastname") || ""; ge("lpass").value = ""; (ge("lname").value ? ge("lpass") : ge("lname")).focus();
    ge("loginform").onsubmit = async (e) => {
      e.preventDefault(); const name = ge("lname").value.trim(), password = ge("lpass").value;
      if (!/^[A-Za-z0-9][A-Za-z0-9 _.\-]{0,39}$/.test(name)) { ge("lerr").textContent = "name: 1-40 characters, letters, digits, space, _ . -"; return; }
      if (S.server) {
        try { await post("api/login", { name, password }); } catch (err) { ge("lerr").textContent = err.message || "login failed"; return; }
      } else {
        if (ENC.cfg) {
          ge("lerr").textContent = "checking…"; const key = await deriveKey(password);
          if (!(await keyOK(key))) { ge("lerr").textContent = "wrong password"; return; }
          ENC.key = key; LS("key", b64e(await crypto.subtle.exportKey("raw", key))); ge("lerr").textContent = "";
        }
        LS("annotator", name);
      }
      LS("lastname", name);
      if (S.annotator && S.annotator !== name) { location.reload(); return; }   // a different person after a lost login: start clean
      box.hidden = true; done(name);
    };
  });
}
async function logout() {
  if (S.server) await post("api/logout").catch(() => {}); else { LS("annotator", null); LS("key", null); }
  location.reload();
}

async function main() {
  await loadAll();
  if (S.server) await script("static/private.js").catch(() => {});   // absent on the public site
  ge("fclass").append(...CLASSES.map(([k], i) => el("option", { value: k }, `${i + 1} ${k}`)));
  for (const id of ["snr", "stretch", "cmap", "lim", "segout", "contmk", "panel2", ...HOOK.opts]) ge(id).addEventListener("change", () => redraw());
  for (const id of ["order", "fstatus", "fclass"]) ge(id).addEventListener("change", refilter);
  ge("logout").onclick = logout;
  ge("search").addEventListener("keydown", (e) => { if (e.key === "Enter") search(e.target.value); });
  ge("comment").addEventListener("input", () => { clearTimeout(commentTimer); commentTimer = setTimeout(() => setFields({ comment: ge("comment").value || null }), 600); });
  document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => setView(b.dataset.view)));
  const debounce = (fn, ms = 200) => { let h; return () => { clearTimeout(h); h = setTimeout(fn, ms); }; };
  ge("tfilter").addEventListener("input", debounce(renderTable));
  ge("clrall").onclick = askClear; ge("clrno").onclick = cancelClear; ge("clryes").onclick = doClear;
  ge("gfilter").addEventListener("input", debounce(renderTarget));
  ge("gexport").onclick = exportTarget; ge("gplot").onclick = plotTarget; ge("gplot").hidden = !S.server;   // panel plots need app.py on mpcdf
  ge("modal").onclick = () => (ge("modal").hidden = true); ge("help").onclick = () => (ge("help").hidden = true); ge("helpbtn").onclick = () => (ge("help").hidden = false);
  document.addEventListener("keydown", onKey);
  window.addEventListener("beforeunload", () => { if (commentTimer) { clearTimeout(commentTimer); setFields({ comment: ge("comment").value || null }); } });
  setInterval(flushPending, 15000);
  setupExport();
  const sv = LS("survey"); if (sv && [...ge("skysurvey").options].some((o) => o.value === sv)) ge("skysurvey").value = sv; ge("skysurvey").addEventListener("change", setSurvey);
  S.tagOn = new Set(); restoreUserTags();   // temporary tags of this tab first, so the saved include/exclude sets can name them
  const tags = (k, d) => new Set((LS(k) ?? d).filter((c) => TAGS.some(([t]) => t === c)));
  const exOld = LS("tagex") ?? [];
  S.tagOn = tags("tagon", TAGS.map(([c]) => c)); S.tagEx = tags("tagex", []); S.tagEx.forEach((c) => S.tagOn.delete(c));
  S.typeOff = new Set((LS("typeoff") ?? []).filter((t) => GROUPS.some((G) => G[1] === t))); S.tagAnd = !!LS("tagand"); S.flag = { ...Object.fromEntries(FLAGS.map(([k]) => [k, "any"])), ...(LS("flags") || (exOld.includes("in_DZSBM") ? { young: "none" } : {})) };   // DZSBM used to be an exclude chip
  const known = (LS("tagknown") ?? ["in_garufi", "in_diskatlas", "in_H373", "in_ALMA_disks", "in_SPHERE_irdis_dpi", "in_master_TD"]).filter((c) => TAGS.some(([t]) => t === c));   // a tag added after a browser saved "include all" starts included
  if (known.every((c) => S.tagOn.has(c))) for (const [c] of TAGS) if (!known.includes(c) && !S.tagEx.has(c)) S.tagOn.add(c);
  ge("noimg").checked = S.noimg; ge("noimg").onchange = (e) => setNoImg(e.target.checked); ge("noimgn").textContent = String(S.all.length - S.all.filter(hasImg).length);
  LS("tagknown", TAGS.filter(([c]) => !c.startsWith("utag_")).map(([c]) => c)); setupChips(); setupRanges(); setupPlot(); setupTargetPlots();
  buildQueue();
  const last = LS("cur_" + S.annotator);
  const ok = last && S.byId.has(last);
  show(ok && S.queue.includes(last) ? last : S.queue[0] ?? (ok ? last : S.stars[0].source_id));   // an empty queue still shows a star
}
main().catch((e) => { document.body.prepend(el("pre", { style: "color:#b00;padding:10px" }, "failed to start: " + e)); console.error(e); });
