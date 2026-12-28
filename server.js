// NovaGram server — zero dependencies, Node 18+. Independent from Telegram: its own users, its own messages.
//   ADMIN_KEY=<long secret> node server.js
// Optional: PORT (default 3000), DATA_FILE (default ./data.json), CLIENT_FILE (default ./nova.html, served on "/")
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ADMIN_KEY = process.env.ADMIN_KEY || "";
if (ADMIN_KEY.length < 8) { console.error("Set ADMIN_KEY env var (8+ chars, ideally long & random)."); process.exit(1); }
const PORT = Number(process.env.PORT) || 3000;
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, "data.json");
const CLIENT_FILE = process.env.CLIENT_FILE || path.join(__dirname, "nova.html");

/* ---------- persistence (best effort; free hosts may wipe the disk on restart — numbers still stay valid, see below) ---------- */
// Optional free external storage (Upstash Redis REST): keeps everything alive across restarts of a free host.
const REST_URL = (process.env.UPSTASH_REDIS_REST_URL || "").replace(/\/+$/, "");
const REST_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || "";
const REST_KEY = "novagram_db";
let db = { users: {}, inbox: {}, revoked: [], labels: {}, custom: [], owner: "", claims: {}, market: [] };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DATA_FILE, "utf8"))); } catch (e) {}
async function loadRemote() {
  if (!REST_URL || !REST_TOKEN) return;
  try {
    const r = await fetch(REST_URL + "/get/" + REST_KEY, { headers: { Authorization: "Bearer " + REST_TOKEN } });
    const j = await r.json();
    if (j && j.result) db = Object.assign(db, JSON.parse(j.result));
    console.log("Loaded data from Upstash");
  } catch (e) { console.error("Upstash load failed:", e.message); }
}
let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    let json = JSON.stringify(db);
    try { fs.writeFileSync(DATA_FILE, json); } catch (e) {}
    if (REST_URL && REST_TOKEN) {
      try {
        if (json.length > 900000) { const lite = Object.assign({}, db, { inbox: {} }); json = JSON.stringify(lite); }
        await fetch(REST_URL + "/set/" + REST_KEY, { method: "POST", headers: { Authorization: "Bearer " + REST_TOKEN }, body: json });
      } catch (e) { console.error("Upstash save failed:", e.message); }
    }
  }, 600);
}

/* ---------- cloud copy of one user's app data (kept OUT of the main db so it can never break its size limit) ---------- */
const SYNC_MAX = 900000;
const syncFile = (n) => DATA_FILE + ".sync." + n + ".json";
async function syncGet(n) {
  try {
    if (REST_URL && REST_TOKEN) { const r = await fetch(REST_URL + "/get/novagram_sync_" + n, { headers: { Authorization: "Bearer " + REST_TOKEN } }); const j = await r.json(); return j && j.result ? JSON.parse(j.result) : null; }
    return JSON.parse(fs.readFileSync(syncFile(n), "utf8"));
  } catch (e) { return null; }
}
async function syncSet(n, obj) {
  const json = JSON.stringify(obj);
  if (REST_URL && REST_TOKEN) { const r = await fetch(REST_URL + "/set/novagram_sync_" + n, { method: "POST", headers: { Authorization: "Bearer " + REST_TOKEN }, body: json }); if (!r.ok) throw new Error("remote"); return; }
  fs.writeFileSync(syncFile(n), json);
}

/* ---------- numbers: stateless, so a wiped disk can never invalidate an issued number ---------- */
const hmac = (s) => crypto.createHmac("sha256", ADMIN_KEY).update(s).digest("hex");
function checkDigits(body) { return String(parseInt(hmac("num:" + body).slice(0, 10), 16) % 1000000).padStart(6, "0"); }
function makeNumber(rand6) { const body = "888" + rand6; return body + checkDigits(body); }   // 888 + 6 random + 6 check = 15 digits
// Custom numbers: added by hand on /admin (kept in data.json) or permanently via the CUSTOM_NUMBERS env var ("888,777123,...").
const envCustom = (process.env.CUSTOM_NUMBERS || "").split(/[\s,;]+/).map((x) => x.replace(/\D/g, "")).filter(Boolean);
const isCustom = (n) => envCustom.includes(n) || (db.custom || []).includes(n);
const LOCK_NUMBERS = process.env.LOCK_NUMBERS === "1";   // 1 = only custom numbers (CUSTOM_NUMBERS / added by hand) can log in, random issued ones are switched off
function isIssued(n) { return isCustom(n) || (!LOCK_NUMBERS && validNumber(n)); }
function validNumber(n) { return /^\d{15}$/.test(n) && checkDigits(n.slice(0, 9)) === n.slice(9); }   // any 15 digits: country code + random digits + 6 check digits
// Country codes the admin can pick (or "random country"): every continent, not only Europe.
const COUNTRIES = [["1","США / Канада"],["7","Россия / Казахстан"],["20","Египет"],["27","ЮАР"],["30","Греция"],["31","Нидерланды"],["33","Франция"],["34","Испания"],["36","Венгрия"],["39","Италия"],["40","Румыния"],["41","Швейцария"],["43","Австрия"],["44","Великобритания"],["45","Дания"],["46","Швеция"],["47","Норвегия"],["48","Польша"],["49","Германия"],["51","Перу"],["52","Мексика"],["53","Куба"],["54","Аргентина"],["55","Бразилия"],["56","Чили"],["57","Колумбия"],["58","Венесуэла"],["60","Малайзия"],["61","Австралия"],["62","Индонезия"],["63","Филиппины"],["64","Новая Зеландия"],["65","Сингапур"],["66","Таиланд"],["81","Япония"],["82","Южная Корея"],["84","Вьетнам"],["86","Китай"],["90","Турция"],["91","Индия"],["92","Пакистан"],["93","Афганистан"],["94","Шри-Ланка"],["98","Иран"],["212","Марокко"],["213","Алжир"],["216","Тунис"],["234","Нигерия"],["254","Кения"],["255","Танзания"],["351","Португалия"],["353","Ирландия"],["358","Финляндия"],["359","Болгария"],["370","Литва"],["371","Латвия"],["372","Эстония"],["373","Молдова"],["374","Армения"],["375","Беларусь"],["380","Украина"],["381","Сербия"],["385","Хорватия"],["420","Чехия"],["421","Словакия"],["880","Бангладеш"],["966","Саудовская Аравия"],["971","ОАЭ"],["972","Израиль"],["977","Непал"],["992","Таджикистан"],["993","Туркменистан"],["994","Азербайджан"],["995","Грузия"],["996","Киргизия"],["998","Узбекистан"]];
function numberWithCode(cc) { let r = ""; for (let i = 0; i < 9 - cc.length; i++) r += String(crypto.randomInt(0, 10)); const body = cc + r; return body + checkDigits(body); }
function randomNumber() { return makeNumber(String(crypto.randomInt(0, 1000000)).padStart(6, "0")); }
const ADMIN_NUMBER = makeNumber("000000");
// token = "<number>.<signature>": verifiable without the database, so sessions survive a server restart.
// Sessions: one per linked device. token = "<number>.<sessionId>.<signature>"; it only works while that session is still in db.devices[number],
// so removing a device in the settings (or the admin reset) logs it out for real. Old tokens "<number>.<signature>" count as session "legacy".
const sha = (x) => crypto.createHash("sha256").update(String(x)).digest("hex");
const MAX_DEVICES = 5;
const tokenFor = (n, sid) => sid ? n + "." + sid + "." + hmac("tok2:" + n + ":" + sid).slice(0, 32) : n + "." + hmac("tok:" + n).slice(0, 32);
function parseToken(tok) {
  if (typeof tok !== "string" || tok.length > 80) return null;
  const parts = tok.split("."); if (parts.length < 2 || parts.length > 3) return null;
  const n = parts[0]; if (!/^\d{1,15}$/.test(n)) return null;
  const sid = parts.length === 3 ? parts[1] : "legacy";
  if (!/^[a-z0-9]{1,16}$/.test(sid)) return null;
  const want = tokenFor(n, parts.length === 3 ? sid : "");
  const a = Buffer.from(want), b = Buffer.from(tok); if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return { n, sid };
}
const devicesOf = (n) => {
  db.devices = db.devices || {};
  if (!Array.isArray(db.devices[n])) {   // first look at an account from before multi-device: its single claimed device becomes session "legacy"
    db.devices[n] = [];
    if (db.claims && db.claims[n]) db.devices[n].push({ id: "legacy", h: sha(db.claims[n]), name: "Устройство", added: Date.now(), last: Date.now() });
  }
  return db.devices[n];
};
// One-time link codes: a signed-in device asks for one, the new device types it. 8 digits, 5 minutes, single use, 5 wrong tries kill it.
const linkCodes = new Map();   // number -> { h, exp, tries }
const tokenSid = (tok) => { const t = parseToken(tok); return t ? t.sid : null; };
function userByToken(tok) {
  const t = parseToken(tok); if (!t) return null;
  const n = t.n;
  if (db.revoked.includes(n) || !isIssued(n) || !devicesOf(n).some((d) => d.id === t.sid)) return null;
  if (!db.users[n]) db.users[n] = { id: n, name: "Пользователь", username: "", bio: "", created: Date.now() };
  return db.users[n];
}

/* ---------- helpers ---------- */
const clients = new Map(); // number -> Set(res)
const hits = new Map();
const banned = new Map(); const strikes = new Map();
function blocked(ip) { const t = banned.get(ip); if (!t) return false; if (Date.now() > t) { banned.delete(ip); return false; } return true; }
// strike(): after N bad actions inside 10 minutes the address is shut out for 15 minutes.
function strike(ip, max) { const now = Date.now(); const a = (strikes.get(ip) || []).filter((t) => now - t < 600000); a.push(now); strikes.set(ip, a); if (a.length >= (max || 5)) { banned.set(ip, now + 900000); strikes.delete(ip); } }
setInterval(() => { const now = Date.now(); for (const [k, v] of banned) if (now > v) banned.delete(k); for (const [k, v] of strikes) if (!v.some((t) => now - t < 600000)) strikes.delete(k); }, 60000).unref();
function limited(key, max, windowMs) {
  const now = Date.now(); const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now); hits.set(key, arr); return arr.length > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 60000)) hits.delete(k); }, 60000).unref();
// The owner (one number) is the "developer" account: username @nova is reserved for it, and only it can publish a badge / extra usernames.
const OWNER_ENV = String(process.env.OWNER_NUMBER || process.env.ADMIN_NUMBER_OWNER || "").replace(/\D/g, "");
// If OWNER_NUMBER is set in Render, ONLY that number is the owner: nothing (no key, no request) can hand ownership to anyone else.
const ownerNumber = () => (OWNER_ENV ? OWNER_ENV : (db.owner || ADMIN_NUMBER));
const RESERVED = ["nova", "novagram"];
const GZ = {};
const pubLite = (u) => ({ id: u.id, name: u.name, username: u.id === ownerNumber() ? "Nova" : (u.username || ""), bio: u.bio || "", badge: u.badge || null, extras: u.extras || [], card: u.card || null, marks: u.marks || null, worn: u.worn || null, rating: u.rating || 0, created: u.created || 0, avatarV: u.avatarV || 0, upd: u.upd || {} });
const pub = (u) => Object.assign(pubLite(u), { avatar: u.avatar || "", gifts: u.gifts || [], giftPins: u.giftPins || 0 });
const ownerPub = () => { const n = ownerNumber(); return db.users[n] ? pub(db.users[n]) : { id: n, name: "Nova", username: "Nova", bio: "", badge: null, extras: [], card: null, marks: null, created: 0, avatarV: 0, upd: {}, avatar: "" }; };
const str = (v, max) => String(v == null ? "" : v).slice(0, max);
function cleanBadge(b) {
  if (!b || typeof b !== "object" || !b.key) return null;
  return { key: str(b.key, 40), text: str(b.text, 200), color: str(b.color, 20), gradient: b.gradient ? str(b.gradient, 20) : null, highlightWord: b.highlightWord ? str(b.highlightWord, 40) : null, emoji: b.emoji ? str(b.emoji, 8) : null };
}
function cleanCard(c) {
  if (!c || typeof c !== "object") return null;
  const emojis = (Array.isArray(c.emojis) ? c.emojis : []).slice(0, 5).map((e) => String(e || "").replace(/[\w\s<>&"'`]/g, "").slice(0, 8)).filter(Boolean);
  return { design: c.design === "graphite" ? "graphite" : "blue", emojis, gram: Math.max(0, Math.min(1e12, Number(c.gram) || 0)) };
}
function cleanMarks(m) {
  if (!m || typeof m !== "object") return null;
  const ids = (a) => (Array.isArray(a) ? a : []).slice(0, 40).map((x) => str(x, 40)).filter(Boolean);
  const sides = (o) => { const r = {}; if (o && typeof o === "object") for (const k of Object.keys(o).slice(0, 60)) r[str(k, 40)] = o[k] === "left" ? "left" : "right"; return r; };
  return {
    verified: !!m.verified, verifiedDescription: str(m.verifiedDescription, 200), verifiedSide: m.verifiedSide === "left" ? "left" : "right",
    badgeIds: ids(m.badgeIds), badgeSides: sides(m.badgeSides),
    customBadgeIds: ids(m.customBadgeIds), customBadgeSides: sides(m.customBadgeSides),
    customBadges: (Array.isArray(m.customBadges) ? m.customBadges : []).slice(0, 20).map((c) => ({ id: str(c && c.id, 40), label: str(c && c.label, 60), emoji: str(c && c.emoji, 8), color: str(c && c.color, 20) })).filter((c) => c.id),
    frozen: ["temp", "full"].includes(m.frozen) ? m.frozen : "none",
    label: ["scam", "fake", "check"].includes(m.label) ? m.label : "",
  };
}
function cleanGift(raw) {
  let g; try { g = JSON.parse(raw); } catch (e) { return null; }
  if (!g || typeof g !== "object" || !g.id) return null;
  const n = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));
  return {
    id: str(g.id, 24), name: str(g.name, 40), icon: str(g.icon, 8), price: n(g.price, 0, 1e7), bg: str(g.bg, 60),
    num: n(g.num, 0, 1e9), uid: str(g.uid, 40), crafted: !!g.crafted, anonymous: !!g.anonymous,
    backdrop: g.backdrop ? { name: str(g.backdrop.name, 30), c1: str(g.backdrop.c1, 9), c2: str(g.backdrop.c2, 9) } : null,
    model: str(g.model, 20), pattern: g.pattern ? { name: str(g.pattern.name, 30), emoji: str(g.pattern.emoji, 8) } : null,
    modelPerm: n(g.modelPerm, 0, 100), backdropPerm: n(g.backdropPerm, 0, 3), patternPerm: n(g.patternPerm, 0, 3),
    acq: n(g.acq, 0, 4e12), variant: str(g.variant, 24).replace(/[^a-z0-9_]/g, ""), origin: str(g.origin, 12), comment: str(g.comment, 100), fromName: str(g.fromName, 40), date: str(g.date, 20),
  };
}
const NFT_VARIANTS = ["original", "gold", "silver", "bronze"];
const NFT_COLL_IDS = ["dog", "bowl", "horse", "lamp"];   // NFT collections with a shop Original and models (anims/<id>_<variant>)
const NFT_META = { dog: { name: "Resistance Dog", icon: "🐶" }, bowl: { name: "Creamy Bowl", icon: "🍨" }, horse: { name: "Hoarse Horse", icon: "🐴" }, lamp: { name: "Mirage Lamp", icon: "🪔" } };
const validNft = (g) => !!g && !!g.crafted && ((g.id === "trophy" && NFT_VARIANTS.includes(g.variant)) || (NFT_COLL_IDS.includes(g.id) && /^[a-z0-9_]{1,24}$/.test(g.variant)));
// Resistance Dog: limited collection, ONE shared counter for everybody (so the supply really runs out).
// Economy: defaults here, owner overrides live in db.econ (price / supply / upgrade cost per gift) - the ONLY source of prices for everybody.
const BASE_PRICES = { heart: 15, teddy: 15, box: 25, rose: 25, bouquet: 50, wine: 50, rocket: 50, angel: 50, dog: 4000, bowl: 300, horse: 500, lamp: 500 };
const BASE_SUPPLY = { dog: 1000, bowl: 1000, horse: 1000, lamp: 1000 };
const NFT_SHOP_IDS = NFT_COLL_IDS;   // NFT collections whose Original is sold in the shop (server-counted)          // everything else is unlimited by default
const BASE_UPGRADE = { trophy: 25, dog: 50, bowl: 500, horse: 100, lamp: 100 };
// Upgrade price that falls with time (Creamy Bowl): starts at BASE_UPGRADE, drops by `decay` stars every minute since the purchase, never below `min`. 400 / (72*60) = even fall in 72 hours.
const BASE_UPGRADE_MIN = { bowl: 100 };
const BASE_UPGRADE_DECAY = { bowl: 400 / (72 * 60) };
const BASE_CRAFT = { trophy: false, dog: true, bowl: true, horse: false, lamp: false };   // which NFT collections can be crafted
function econState() { db.econ = db.econ && typeof db.econ === "object" ? db.econ : {}; db.econ.gifts = db.econ.gifts || {}; db.econ.upgrade = db.econ.upgrade || {}; db.econ.sold = db.econ.sold || {}; db.econ.last = db.econ.last || {}; return db.econ; }
function dogState() { db.dog = db.dog && typeof db.dog === "object" ? db.dog : { sold: 0, last: null }; return db.dog; }
const priceOf = (id) => { const o = econState().gifts[id]; return o && Number.isFinite(o.price) ? o.price : BASE_PRICES[id]; };
const supplyOf = (id) => { const o = econState().gifts[id]; return o && Number.isFinite(o.supply) ? o.supply : (BASE_SUPPLY[id] || 0); };   // 0 = unlimited
const soldOf = (id) => id === "dog" ? dogState().sold : (econState().sold[id] || 0);
const lastOf = (id) => id === "dog" ? dogState().last : (econState().last[id] || null);
function bumpSold(id, price) { if (id === "dog") { const d = dogState(); d.sold += 1; d.last = { ts: Date.now(), price, cur: "stars" }; } else { const e = econState(); e.sold[id] = (e.sold[id] || 0) + 1; e.last[id] = { ts: Date.now(), price, cur: "stars" }; } }
const soldOut = (id) => { const sp = supplyOf(id); return sp > 0 && soldOf(id) >= sp; };
const upgradeOf = (id) => { const o = econState().upgrade[id]; return Number.isFinite(o) ? o : BASE_UPGRADE[id]; };
const upgradeMinOf = (id) => { const o = econState().upgradeMin && econState().upgradeMin[id]; const v = Number.isFinite(o) ? o : (BASE_UPGRADE_MIN[id] !== undefined ? BASE_UPGRADE_MIN[id] : upgradeOf(id)); return Math.min(v, upgradeOf(id)); };
const upgradeDecayOf = (id) => { const o = econState().upgradeDecay && econState().upgradeDecay[id]; return Number.isFinite(o) ? o : (BASE_UPGRADE_DECAY[id] || 0); };
const craftOf = (id) => { const o = econState().craft && econState().craft[id]; return typeof o === "boolean" ? o : !!BASE_CRAFT[id]; };
function econInfo() {
  const gifts = {};
  for (const id of Object.keys(BASE_PRICES)) { const sp = supplyOf(id), sold = soldOf(id); gifts[id] = { price: priceOf(id), supply: sp, sold, left: sp > 0 ? Math.max(0, sp - sold) : 0, last: lastOf(id) }; }
  const upgrade = {}, upgradeMin = {}, upgradeDecay = {}, craft = {};
  for (const id of Object.keys(BASE_UPGRADE)) { upgrade[id] = upgradeOf(id); upgradeMin[id] = upgradeMinOf(id); upgradeDecay[id] = upgradeDecayOf(id); craft[id] = craftOf(id); }
  return { gifts, upgrade, upgradeMin, upgradeDecay, craft };
}
function dogInfo() { const g = econInfo().gifts.dog; return { supply: g.supply, sold: g.sold, left: g.left, price: g.price, last: g.last }; }
// Public showcase kept on the server too (so a gift shows in the profile right away, even if the receiver is offline).
function showAdd(u, g) { if (!u || !g) return; u.gifts = Array.isArray(u.gifts) ? u.gifts : []; u.gifts.push(g); if (u.gifts.length > 60) u.gifts.shift(); }
function showDel(u, id, crafted, variant, num) {
  if (!u || !Array.isArray(u.gifts)) return;
  let i = u.gifts.findIndex((x) => x.id === id && !!x.crafted === !!crafted && (!variant || x.variant === variant) && (!num || x.num === num));
  if (i < 0) return; u.gifts.splice(i, 1); if ((u.giftPins || 0) > i) u.giftPins = Math.max(0, u.giftPins - 1);
}
function queueGrant(to, fromUser, payload) {   // delivered like an owner grant (persisted in the inbox until the client acknowledges it)
  const m = { id: Date.now().toString(36) + crypto.randomBytes(4).toString("hex"), from: pubLite(fromUser), to, type: "grant", content: JSON.stringify(payload), ts: Date.now() };
  (db.inbox[to] = db.inbox[to] || []).push(m);
  if (db.inbox[to].length > 500) db.inbox[to].shift();
  push(to, "message", m);
}
function cleanAvatar(v) { return typeof v === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/.test(v) && v.length <= 30000 ? v : null; }
function cleanExtras(a, max) {
  if (!Array.isArray(a)) return [];
  return a.slice(0, max || 3).map((x) => ({ name: String((x && x.name) || "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 32), createdAt: Number(x && x.createdAt) || Date.now(), value: Math.max(0, Number(x && x.value) || 0), granted: !!(x && x.granted) })).filter((x) => x.name);
}
// Regular users can't set a value or "granted" flag: values come only from the server (the owner sets them).
function userExtras(incoming, existing) {
  const old = Array.isArray(existing) ? existing : [];
  const keep = old.filter((x) => x.granted);
  const have = new Set(keep.map((x) => x.name.toLowerCase()));
  const own = cleanExtras(incoming, 50).filter((x) => { const k = x.name.toLowerCase(); if (have.has(k)) return false; have.add(k); return true; }).slice(0, 3);
  return keep.concat(own.map((x) => { const o = old.find((e) => e.name.toLowerCase() === x.name.toLowerCase()); return { name: x.name, createdAt: o ? o.createdAt : Date.now(), value: o ? o.value : 0, granted: false }; }));
}
function send(res, code, obj) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" });
  res.end(JSON.stringify(obj));
}
function body(req, max) {
  return new Promise((resolve) => {
    let data = ""; req.on("data", (c) => { data += c; if (data.length > (max || 120000)) { req.destroy(); resolve({}); } });
    req.on("end", () => { try { resolve(JSON.parse(data || "{}")); } catch (e) { resolve({}); } });
  });
}
function push(number, event, payload) {
  const set = clients.get(number); if (!set) return false;
  for (const res of set) res.write("event: " + event + "\ndata: " + JSON.stringify(payload) + "\n\n");
  return set.size > 0;
}
const cleanName = (s, max) => String(s || "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, max);
const cleanUsername = (s) => String(s || "").replace(/^@/, "").toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 32);
// A name is taken when it is somebody else's main @username OR one of their extra usernames - always compared in lower case.
const usernameTaken = (uname, selfId) => { uname = String(uname || "").toLowerCase(); return !!uname && ((RESERVED.includes(uname) && selfId !== ownerNumber()) || Object.values(db.users).some((u) => u.id !== selfId && (String(u.username || "").toLowerCase() === uname || (Array.isArray(u.extras) && u.extras.some((x) => String(x.name || "").toLowerCase() === uname))))); };
const isAdminKey = (k) => typeof k === "string" && k.length === ADMIN_KEY.length && crypto.timingSafeEqual(Buffer.from(k), Buffer.from(ADMIN_KEY));

const ADMIN_PAGE = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>NovaGram admin</title>
<style>body{font:16px system-ui;background:#0b1220;color:#e2e8f0;max-width:480px;margin:0 auto;padding:20px}input,button{font:inherit;padding:10px;border-radius:10px;border:1px solid #334155;background:#1e293b;color:#fff;width:100%;box-sizing:border-box;margin:4px 0}button{background:#2563eb;border:0}code{display:block;padding:8px;background:#111827;border-radius:8px;margin:4px 0;word-break:break-all}small{color:#94a3b8}</style>
<h2>NovaGram — выдача номеров</h2><input id=k type=password placeholder="ADMIN_KEY"><input id=l placeholder="Кому (метка, необязательно)"><select id=cs style="font:inherit;padding:10px;border-radius:10px;border:1px solid #334155;background:#1e293b;color:#fff;width:100%;box-sizing:border-box;margin:4px 0"></select><input id=cc placeholder="Или свой код страны, например 380 или 7 (важнее списка)" inputmode=numeric><input id=c type=number value=1 min=1 max=20>
<button onclick=issue()>Выдать номер(а)</button><button onclick=list() style="background:#334155">Список выданных</button>
<hr style="border-color:#334155;margin:18px 0"><input id=ow placeholder="Номер владельца (@Nova), например 888" inputmode=numeric><button onclick=owner() style="background:#0891b2">Назначить владельцем</button>
<hr style="border-color:#334155;margin:18px 0"><input id=cn placeholder="Свой номер от 1 цифры: 7, +1, 888, 888777" inputmode=numeric><button onclick=custom() style="background:#7c3aed">Добавить свой номер</button><div id=o></div><script>
const $=i=>document.getElementById(i);const fmt=n=>'+'+n.slice(0,3)+' '+n.slice(3);const CT=${JSON.stringify(COUNTRIES)};$('cs').innerHTML='<option value="">888 — служебный код (по умолчанию)</option><option value="random">🎲 Случайная страна (весь мир)</option>'+CT.map(c=>'<option value="'+c[0]+'">+'+c[0]+' — '+c[1]+'</option>').join('');
async function api(p,b){const r=await fetch(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.assign({key:$('k').value},b||{}))});return r.json()}
async function issue(){const sel=$('cs').value;const r=await api('/api/issue',{count:+$('c').value,label:$('l').value,cc:$('cc').value||(sel&&sel!=='random'?sel:''),random:sel==='random'&&!$('cc').value});$('o').innerHTML=r.error?'Ошибка: '+r.error:'<small>В приложении: код страны в первое поле, остальные цифры во второе</small>'+r.items.map(i=>'<code>+'+i.cc+' '+i.number.slice(i.cc.length)+(i.country?' · '+i.country:'')+'</code>').join('')}
async function list(){const r=await api('/api/list');if(r.error){$('o').textContent='Ошибка: '+r.error;return}$('o').innerHTML='<small>Админ-номер: '+fmt(r.adminNumber)+' · Владелец: '+r.owner+'</small>'+r.users.map(u=>'<code>'+fmt(u.id)+' — '+(u.name||'')+' @'+(u.username||'')+(u.revoked?' [отозван]':'')+' <a href=# onclick="rev(\\''+u.id+'\\',event)">'+(u.revoked?'вернуть':'отозвать')+'</a>'+(u.claimed?' · <a href=# onclick="unc(\\\''+u.id+'\\\',event)">сбросить привязку</a>':'')+'</code>').join('')}
async function custom(){const r=await api('/api/custom',{number:$('cn').value});$('o').innerHTML=r.error?'Ошибка: '+r.error:'<small>Добавлено. В приложении: первые 1–3 цифры в поле кода, остальное (если есть) во второе поле. Номер из одной цифры вводится только в поле кода.</small><code>+'+r.number+'</code>'}
async function owner(){const r=await api('/api/owner',{number:$('ow').value});$('o').innerHTML=r.error?'Ошибка: '+r.error:'<small>Владелец назначен: '+r.owner+'. Зайди этим номером заново.</small>'}
async function unc(n,e){e.preventDefault();await api('/api/unclaim',{number:n});list()}
async function rev(n,e){e.preventDefault();await api('/api/revoke',{number:n});list()}
</script>`;

/* ---------- routes ---------- */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  // Render's proxy APPENDS the real client address at the end of X-Forwarded-For; anything before it is client-supplied and can be faked, so only the last entry is trusted.
  const xff = String(req.headers["x-forwarded-for"] || "").split(",").map((x) => x.trim()).filter(Boolean);
  const ip = String(req.headers["cf-connecting-ip"] || (xff.length ? xff[xff.length - 1] : req.socket.remoteAddress || "?")).slice(0, 64);
  if (limited("all:" + ip, 3000, 60000)) { res.writeHead(429, { "Retry-After": "60" }); return res.end(); }
  if (req.method === "OPTIONS") return send(res, 204, {});
  try {
    if (req.method === "GET" && /^\/anims\/[a-z0-9_-]{1,40}\.(webp|json)$/.test(url.pathname)) {
      try {
        const nm = path.basename(url.pathname);
        let f, rawGz = false;
        const tryRead = (name) => { try { return fs.readFileSync(path.join(__dirname, "anims", name)); } catch (e1) { return fs.readFileSync(path.join(__dirname, name)); } };   // also works if the files were uploaded to the repo root
        try { f = tryRead(nm); } catch (e0) { if (!nm.endsWith(".json")) throw e0; f = tryRead(nm.replace(/\.json$/, ".tgs")); rawGz = true; }   // a .tgs (gzip'ed Lottie) is served as the same .json
        const isJson = nm.endsWith(".json");
        const hd = { "Content-Type": isJson ? "application/json; charset=utf-8" : "image/webp", "Cache-Control": "public, max-age=604800", "Access-Control-Allow-Origin": "*" };
        if (rawGz) { if (/\bgzip\b/.test(req.headers["accept-encoding"] || "")) { hd["Content-Encoding"] = "gzip"; hd["Vary"] = "Accept-Encoding"; } else f = require("zlib").gunzipSync(f); }
        else if (isJson && /\bgzip\b/.test(req.headers["accept-encoding"] || "")) { hd["Content-Encoding"] = "gzip"; hd["Vary"] = "Accept-Encoding"; f = (GZ[nm] = GZ[nm] || require("zlib").gzipSync(f)); }
        res.writeHead(200, hd);
        return res.end(f);
      } catch (e) { res.writeHead(404); return res.end(); }
    }
    if (url.pathname === "/api/health") return send(res, 200, { ok: true, app: "novagram" });
    if (url.pathname === "/admin") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); return res.end(ADMIN_PAGE); }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      try { const h = fs.readFileSync(CLIENT_FILE); res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer" }); return res.end(h); }
      catch (e) { res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("NovaGram server is running."); }
    }

    if (url.pathname === "/api/stream" && req.method === "GET") {
      const me = userByToken(url.searchParams.get("token"));
      if (!me) return send(res, 401, { error: "bad token" });
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "Access-Control-Allow-Origin": "*", "X-Accel-Buffering": "no" });
      res.write("retry: 3000\n\n");
      if (!clients.has(me.id)) clients.set(me.id, new Set());
      { const old = clients.get(me.id); while (old.size >= 8) { const f = old.values().next().value; old.delete(f); try { f.end(); } catch (e) {} } }
      res._sid = tokenSid(url.searchParams.get("token"));
      clients.get(me.id).add(res);
      res.write("event: hello\ndata: " + JSON.stringify({ me: pub(me), isOwner: me.id === ownerNumber() }) + "\n\n");
      for (const m of db.inbox[me.id] || []) res.write("event: message\ndata: " + JSON.stringify(m) + "\n\n");
      const ping = setInterval(() => res.write(": ping\n\n"), 20000);
      req.on("close", () => { clearInterval(ping); const s = clients.get(me.id); if (s) { s.delete(res); if (!s.size) clients.delete(me.id); } });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/find") {
      const me = userByToken(url.searchParams.get("token")); if (!me) return send(res, 401, { error: "bad token" });
      if (limited("find:" + me.id, 30, 60000)) return send(res, 429, { error: "too many requests" });
      const q = String(url.searchParams.get("q") || "").trim().replace(/^@/, "").toLowerCase();
      const digits = q.replace(/[\s+()-]/g, "");
      const u = Object.values(db.users).find((x) => (/^\d+$/.test(digits) && x.id === digits) || (q && (x.username === q || (x.id === ownerNumber() && q === "nova") || (Array.isArray(x.extras) && x.extras.some((e) => String(e.name).toLowerCase() === q)))));
      if (!u || db.revoked.includes(u.id)) return send(res, 404, { error: "not found" });
      return send(res, 200, { user: pub(u) });
    }

    if (req.method === "GET" && url.pathname === "/api/market") {
      const me = userByToken(url.searchParams.get("token")); if (!me) return send(res, 401, { error: "bad token" });
      if (limited("mkt:" + me.id, 40, 60000)) return send(res, 429, { error: "too many requests" });
      db.market = Array.isArray(db.market) ? db.market : [];
      return send(res, 200, { items: db.market.slice(-300).reverse().map((l) => ({ id: l.id, seller: l.seller, sellerName: l.sellerName, gift: l.gift, cur: l.cur, price: l.price, ts: l.ts, mine: l.seller === me.id })) });
    }

    if (req.method === "GET" && url.pathname === "/api/econ") {
      const me = userByToken(url.searchParams.get("token")); if (!me) return send(res, 401, { error: "bad token" });
      if (limited("econ:" + me.id, 120, 60000)) return send(res, 429, { error: "too many requests" });
      return send(res, 200, econInfo());
    }
    if (req.method === "GET" && url.pathname === "/api/username") {   // is this @name free for me? (main usernames AND extra usernames of everybody, case-insensitive)
      const me = userByToken(url.searchParams.get("token")); if (!me) return send(res, 401, { error: "bad token" });
      if (limited("uname:" + me.id, 60, 60000)) return send(res, 429, { error: "too many requests" });
      const name = cleanUsername(url.searchParams.get("name"));
      return send(res, 200, { name, free: !!name && !usernameTaken(name, me.id) });
    }

    if (req.method === "GET" && url.pathname === "/api/dog") {
      const me = userByToken(url.searchParams.get("token")); if (!me) return send(res, 401, { error: "bad token" });
      if (limited("dog:" + me.id, 60, 60000)) return send(res, 429, { error: "too many requests" });
      return send(res, 200, dogInfo());
    }

    if (req.method !== "POST") return send(res, 404, { error: "not found" });
    const b = await body(req, url.pathname === "/api/sync/push" ? 1500000 : 120000);

    if ((url.pathname === "/api/login" || url.pathname.startsWith("/api/issue") || url.pathname === "/api/revoke" || url.pathname === "/api/custom" || url.pathname === "/api/owner" || url.pathname === "/api/unclaim" || url.pathname === "/api/list") && blocked(ip)) return send(res, 429, { error: "Слишком много неудачных попыток, подожди 15 минут" });

    if (url.pathname === "/api/login") {
      if (limited("login:" + ip, 12, 60000)) return send(res, 429, { error: "Слишком много попыток, подожди минуту" });
      const n = String(b.number || "").replace(/\D/g, "");
      if (limited("loginglobal", 120, 60000)) return send(res, 429, { error: "Слишком много попыток, подожди минуту" });
      if (!isIssued(n)) { strike(ip, 5); return send(res, 403, { error: "Такой номер не выдавался. Номер выдаёт администратор." }); }
      if (db.revoked.includes(n)) return send(res, 403, { error: "Номер отключён администратором" });
      const dev = String(b.deviceId || "").slice(0, 64);
      if (dev.length < 8) return send(res, 400, { error: "Обнови страницу и попробуй ещё раз" });
      db.claims = db.claims || {};
      const devs = devicesOf(n), dh = sha(dev);
      let entry = devs.find((d) => d.h === dh);
      if (!entry) {
        if (devs.length) {   // an account that already has a device: a NEW device must prove it with a one-time code from an old one
          const code = String(b.linkCode || "").replace(/\D/g, "");
          if (!code) return send(res, 403, { needCode: true, error: "Это новое устройство. Открой NovaGram на старом устройстве: Настройки → Устройства → «Подключить устройство» — и введи код." });
          if (limited("linkfail:" + n, 10, 600000) || limited("linkip:" + ip, 20, 600000)) return send(res, 429, { error: "Слишком много попыток, подожди несколько минут" });
          const lc = linkCodes.get(n);
          const good = lc && Date.now() < lc.exp && lc.h.length === sha(code).length && crypto.timingSafeEqual(Buffer.from(lc.h), Buffer.from(sha(code)));
          if (!good) { if (lc && ++lc.tries >= 5) linkCodes.delete(n); strike(ip, 8); return send(res, 403, { needCode: true, error: "Неверный или просроченный код" }); }
          linkCodes.delete(n);   // single use
          if (devs.length >= MAX_DEVICES) return send(res, 403, { error: "Уже подключено " + MAX_DEVICES + " устройств. Отключи одно в настройках на другом устройстве." });
        }
        entry = { id: crypto.randomBytes(6).toString("hex"), h: dh, name: cleanName(b.deviceName, 40) || "Устройство", added: Date.now(), last: Date.now() };
        devs.push(entry);
      }
      entry.last = Date.now();
      if (!db.claims[n]) db.claims[n] = "multi";
      const old = db.users[n] || {};
      const u = Object.assign({}, old, { id: n, name: cleanName(b.name, 40) || old.name || "Пользователь", username: old.username || "", bio: old.bio || "", created: old.created || Date.now() });
      const wanted = cleanUsername(b.username);
      if (wanted && wanted !== u.username && !usernameTaken(wanted, n)) u.username = wanted;
      if (n === ownerNumber()) u.username = "nova";
      else if (RESERVED.includes(u.username)) u.username = "";
      db.users[n] = u; save();
      return send(res, 200, { token: tokenFor(n, entry.id), sid: entry.id, me: pub(u), owner: ownerPub(), isOwner: n === ownerNumber() });
    }

    if (url.pathname === "/api/issue" || url.pathname === "/api/list" || url.pathname === "/api/revoke" || url.pathname === "/api/custom" || url.pathname === "/api/owner" || url.pathname === "/api/unclaim") {
      if (limited("adm:" + ip, 20, 60000)) return send(res, 429, { error: "too many requests" });
      if (limited("admglobal", 60, 60000)) return send(res, 429, { error: "too many requests" });
      if (!isAdminKey(b.key)) { strike(ip, 4); return send(res, 403, { error: "Неверный ключ" }); }
      if (url.pathname === "/api/issue") {
        const count = Math.min(20, Math.max(1, Number(b.count) || 1)); const out = []; const items = [];
        const ccIn = String(b.cc || "").replace(/\D/g, "");
        if (ccIn && (ccIn.length > 3 || ccIn[0] === "0")) return send(res, 400, { error: "Код страны — от 1 до 3 цифр, без нуля в начале" });
        for (let i = 0; i < count; i++) {
          let cc = ccIn;
          if (!cc) { const pool = COUNTRIES.map((c) => c[0]); cc = b.random ? pool[crypto.randomInt(0, pool.length)] : "888"; }
          const n = cc === "888" && !b.random && !ccIn ? randomNumber() : numberWithCode(cc);
          out.push(n); const c = COUNTRIES.find((x) => x[0] === cc); items.push({ number: n, cc, country: c ? c[1] : "" });
          if (b.label) db.labels[n] = cleanName(b.label, 40);
        }
        save(); return send(res, 200, { numbers: out, items });
      }
      if (url.pathname === "/api/owner") {
        const n = String(b.number || "").replace(/\D/g, "");
        if (n.length < 1 || n.length > 15) return send(res, 400, { error: "Номер должен быть из 1–15 цифр" });
        if (OWNER_ENV) return send(res, 403, { error: "Владелец задан в Render (OWNER_NUMBER) и не меняется отсюда" });
        db.owner = n; if (!isIssued(n)) db.custom.push(n); save();
        return send(res, 200, { owner: n });
      }
      if (url.pathname === "/api/unclaim") {
        const n = String(b.number || "").replace(/\D/g, "");
        if (db.claims) delete db.claims[n]; if (db.devices) delete db.devices[n]; save();
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/api/custom") {
        const n = String(b.number || "").replace(/\D/g, "");
        if (n.length < 1 || n.length > 15) return send(res, 400, { error: "Номер должен быть из 1–15 цифр" });
        if (!db.custom.includes(n)) db.custom.push(n);
        db.revoked = db.revoked.filter((x) => x !== n);
        save(); return send(res, 200, { number: n, permanent: envCustom.includes(n) });
      }
      if (url.pathname === "/api/revoke") {
        const n = String(b.number || "").replace(/\D/g, "");
        db.revoked = db.revoked.includes(n) ? db.revoked.filter((x) => x !== n) : db.revoked.concat(n);
        const set = clients.get(n); if (set) for (const r of set) r.end(); save();
        return send(res, 200, { ok: true });
      }
      return send(res, 200, { adminNumber: ADMIN_NUMBER, owner: ownerNumber(), users: Object.values(db.users).map((u) => ({ id: u.id, name: u.name, username: u.username, revoked: db.revoked.includes(u.id), claimed: !!(db.claims && db.claims[u.id]) || devicesOf(u.id).length > 0 })) });
    }

    const me = userByToken(b.token);
    if (!me) return send(res, 401, { error: "bad token" });

    const isOwner = me.id === ownerNumber();
    const FAKE_MSG = "Упс! Вы не можете менять своё описание профиля, так как были помечены как FAKE.";

    // Daily stars: a new "day" starts every day at 12:00 Moscow time (UTC+3). The clock is the server's, so changing the phone's time does nothing.
    if (url.pathname === "/api/daily") {
      const DAILY = [50, 100, 125, 195, 225, 275, 350];
      const DAY = 86400000, now = Date.now();
      const dayIdx = Math.floor((now + 3 * 3600000 - 12 * 3600000) / DAY);   // changes at 12:00 MSK
      const nextAt = (dayIdx + 1) * DAY + 12 * 3600000 - 3 * 3600000;
      const d = me.daily = me.daily || { last: null, streak: 0 };
      let amount = 0, claimed = false;
      if (b.claim && d.last !== dayIdx) {
        d.streak = d.last === dayIdx - 1 ? (d.streak % 7) + 1 : 1;   // a missed day resets the chain to day 1
        d.last = dayIdx; amount = DAILY[d.streak - 1]; claimed = true; save();
      }
      const alreadyToday = d.last === dayIdx;
      const nextStreak = alreadyToday ? (d.streak % 7) + 1 : (d.last === dayIdx - 1 ? (d.streak % 7) + 1 : 1);
      return send(res, 200, { ok: true, claimed, amount, streak: d.streak || 0, claimedToday: alreadyToday, nextAmount: DAILY[nextStreak - 1], nextAt, now });
    }

    if (url.pathname === "/api/profile") {
      if (!OWNER_ENV && isAdminKey(b.ownerKey)) { db.owner = me.id; }   // the owner re-claims ownership with the server key (survives restarts)
      const nowOwner = me.id === ownerNumber();
      me.upd = me.upd || {};
      const newName = cleanName(b.name, 40) || me.name;
      if (newName !== me.name) { me.name = newName; if (me.synced) me.upd.name = Date.now(); }
      const isFake = !!(me.marks && me.marks.label === "fake");
      if (isFake && b.bioEdit) return send(res, 403, { error: FAKE_MSG, me: pub(me) });
      if (!isFake && b.bio !== undefined) me.bio = cleanName(b.bio, 140);
      const rejected = [];
      const wanted = nowOwner ? "nova" : cleanUsername(b.username);
      if (wanted !== me.username) {
        if (wanted && usernameTaken(wanted, me.id)) rejected.push(wanted);
        else { if (me.username && me.synced) me.upd.username = Date.now(); me.username = wanted; }
      }
      if (b.avatar !== undefined) {
        const av = b.avatar === "" ? "" : cleanAvatar(b.avatar);
        if (av !== null && av !== (me.avatar || "")) { me.avatar = av; me.avatarV = Date.now(); if (av) me.upd.avatar = me.avatarV; }
      }
      if (b.card !== undefined) me.card = cleanCard(b.card);
      if (b.worn !== undefined) { const wg = b.worn ? cleanGift(String(b.worn).slice(0, 4000)) : null; me.worn = wg && wg.crafted && wg.variant ? wg : null; }
      if (b.gifts !== undefined) {
        let gj = null; try { gj = typeof b.gifts === "string" ? JSON.parse(b.gifts) : b.gifts; } catch (e) {}
        const arr = gj && Array.isArray(gj.list) ? gj.list.slice(0, 60) : [];
        const out = [];
        for (const x of arr) { const g = cleanGift(JSON.stringify(x || {})); if (g && (validNft(g) || (g.id in BASE_PRICES && !NFT_SHOP_IDS.includes(g.id) && !g.crafted))) out.push(g); }
        me.gifts = out; me.giftPins = Math.max(0, Math.min(out.length, Math.floor(Number(gj && gj.pins) || 0)));
      }
      if (b.rating !== undefined) me.rating = Math.max(-1, Math.min(1000000000, Math.floor(Number(b.rating) || 0)));
      if (b.extras !== undefined) {
        const ex = nowOwner ? cleanExtras(b.extras, 100) : userExtras(b.extras, me.extras);
        const mine = String(me.username || "").toLowerCase();
        me.extras = ex.filter((x) => { const k = x.name.toLowerCase(); if (x.granted && !nowOwner) return true; if (k === mine || usernameTaken(k, me.id)) { if (!rejected.includes(k) && k !== mine) rejected.push(k); return false; } return true; });
      }
      if (nowOwner) { if (b.badge !== undefined) me.badge = cleanBadge(b.badge); if (b.marks !== undefined) me.marks = cleanMarks(b.marks); }
      me.synced = true;
      save(); return send(res, 200, { me: pub(me), isOwner: nowOwner, rejected });
    }

    if (url.pathname === "/api/grant") {
      if (!isOwner) return send(res, 403, { error: "Только владелец" });
      const t = String(b.target || "").replace(/\D/g, "");
      const target = db.users[t];
      if (!target) return send(res, 404, { error: "Пользователь не найден" });
      const kind = String(b.kind || "");
      const nm = (v) => String(v || "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 32);
      if (kind === "extra_add" || kind === "extra_set" || kind === "extra_del") {
        const name = nm(b.name);
        if (name.length < 3) return send(res, 400, { error: "Минимум 3 символа" });
        target.extras = Array.isArray(target.extras) ? target.extras : [];
        const i = target.extras.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
        const value = Math.max(0, Math.min(1e12, Number(b.value) || 0));
        if (kind === "extra_del") { if (i >= 0) target.extras.splice(i, 1); }
        else if (i >= 0) { target.extras[i].value = value; target.extras[i].granted = true; }
        else if (kind === "extra_add") { if (usernameTaken(name, t)) return send(res, 409, { error: "Этот юзернейм уже занят другим пользователем" }); if (target.extras.length >= 100) return send(res, 400, { error: "Слишком много" }); target.extras.push({ name, createdAt: Date.now(), value, granted: true }); }
        else return send(res, 404, { error: "Такого юзернейма у пользователя нет" });
        save(); push(t, "profile", { me: pub(target) });
        return send(res, 200, { ok: true, extras: target.extras });
      }
      let payload = null;
      if (kind === "stars" || kind === "gram") { const d = Math.round(Number(b.amount) || 0); if (!d || Math.abs(d) > 1e9) return send(res, 400, { error: "Неверная сумма" }); payload = { kind, amount: d }; }
      else if (kind === "gift") { const g = cleanGift(JSON.stringify(b.gift || {})); if (!g) return send(res, 400, { error: "Неверный подарок" }); payload = { kind, gift: g }; showAdd(target, g); }
      else if (kind === "gift_take") { payload = { kind, giftId: str(b.giftId, 24), nft: !!b.nft, variant: str(b.variant, 24) }; if (!payload.giftId) return send(res, 400, { error: "Неверный подарок" }); showDel(target, payload.giftId, payload.nft, payload.variant, 0); }
      else return send(res, 400, { error: "Неизвестное действие" });
      const m = { id: Date.now().toString(36) + crypto.randomBytes(4).toString("hex"), from: pubLite(me), to: t, type: "grant", content: JSON.stringify(payload), ts: Date.now() };
      (db.inbox[t] = db.inbox[t] || []).push(m);
      if (db.inbox[t].length > 500) db.inbox[t].shift();
      save();
      return send(res, 200, { ok: true, delivered: push(t, "message", m) });
    }

    if (url.pathname === "/api/users" || url.pathname === "/api/mark" || url.pathname === "/api/ban" || url.pathname === "/api/delete") {
      if (!isOwner) return send(res, 403, { error: "Только владелец" });
      if (url.pathname === "/api/users") {
        return send(res, 200, { users: Object.values(db.users).filter((u) => u.id !== me.id).slice(0, 300).map((u) => Object.assign(pub(u), { banned: db.revoked.includes(u.id) })) });
      }
      const t = String(b.target || "").replace(/\D/g, "");
      const target = db.users[t];
      if (!target) return send(res, 404, { error: "Пользователь не найден" });
      if (url.pathname === "/api/mark") {
        target.marks = cleanMarks(b.marks); save();
        push(t, "profile", { me: pub(target) });
        return send(res, 200, { ok: true });
      }
      if (url.pathname === "/api/delete") {
        if (t === me.id) return send(res, 400, { error: "Себя удалить нельзя" });
        const set0 = clients.get(t); if (set0) for (const r of set0) r.end();
        delete db.users[t]; delete db.inbox[t]; if (db.claims) delete db.claims[t]; if (db.devices) delete db.devices[t];
        if (!db.revoked.includes(t)) db.revoked.push(t);
        save(); return send(res, 200, { ok: true });
      }
      db.revoked = db.revoked.includes(t) ? db.revoked.filter((x) => x !== t) : db.revoked.concat(t);
      const set = clients.get(t); if (set) for (const r of set) r.end();
      save(); return send(res, 200, { ok: true, banned: db.revoked.includes(t) });
    }

    if (url.pathname === "/api/market/list" || url.pathname === "/api/market/cancel" || url.pathname === "/api/market/buy" || url.pathname === "/api/transfer") {
      if (limited("mkw:" + me.id, 20, 60000)) return send(res, 429, { error: "Слишком быстро" });
      db.market = Array.isArray(db.market) ? db.market : [];
      const cutAmt = (v) => Math.round(v * 100) / 100;
      if (url.pathname === "/api/transfer") {
        const to = String(b.to || "").replace(/\D/g, "");
        const target = db.users[to];
        if (!target || db.revoked.includes(to) || to === me.id) return send(res, 404, { error: "Пользователь не найден" });
        const g = cleanGift(typeof b.gift === "string" ? b.gift : JSON.stringify(b.gift || {}));
        if (!validNft(g)) return send(res, 400, { error: "Передать можно только NFT" });
        g.fromName = me.name; g.anonymous = false;
        showAdd(target, g); showDel(me, g.id, true, g.variant, g.num);
        queueGrant(to, me, { kind: "gift", gift: g, fromName: me.name, note: me.name + " передал(а) вам NFT «" + g.name + " #" + g.num + "»" });
        save(); return send(res, 200, { ok: true });
      }
      if (url.pathname === "/api/market/list") {
        const g = cleanGift(typeof b.gift === "string" ? b.gift : JSON.stringify(b.gift || {}));
        if (!validNft(g)) return send(res, 400, { error: "На маркет можно выставить только NFT" });
        const cur = b.cur === "gram" ? "gram" : "stars";
        let price = Number(b.price);
        if (!(price > 0) || price > 1e7) return send(res, 400, { error: "Неверная цена" });
        price = cur === "stars" ? Math.floor(price) : cutAmt(price);
        if (cur === "stars" && price < 200) return send(res, 400, { error: "Минимальная цена — 200 ⭐" });
        if (cur === "gram" && price < 7) return send(res, 400, { error: "Минимальная цена — 7 GRAM" });
        if (db.market.filter((l) => l.seller === me.id).length >= 30) return send(res, 400, { error: "Не больше 30 лотов" });
        if (db.market.some((l) => l.seller === me.id && l.gift.id === g.id && l.gift.variant === g.variant && l.gift.num === g.num && g.num)) return send(res, 400, { error: "Этот NFT уже на маркете" });
        g.fromName = ""; 
        const l = { id: Date.now().toString(36) + crypto.randomBytes(4).toString("hex"), seller: me.id, sellerName: me.name, gift: g, cur, price, ts: Date.now() };
        showDel(me, g.id, true, g.variant, g.num);
        db.market.push(l); save();
        return send(res, 200, { ok: true, id: l.id });
      }
      const i = db.market.findIndex((l) => l.id === String(b.id || ""));
      if (i < 0) return send(res, 404, { error: "Лот уже продан или снят" });
      const l = db.market[i];
      if (url.pathname === "/api/market/cancel") {
        if (l.seller !== me.id) return send(res, 403, { error: "Это не ваш лот" });
        db.market.splice(i, 1);
        showAdd(me, l.gift);
        queueGrant(me.id, me, { kind: "gift", gift: l.gift, fromName: "Маркет", note: "NFT «" + l.gift.name + " #" + l.gift.num + "» снят с продажи" });
        save(); return send(res, 200, { ok: true });
      }
      // buy: the lot is removed first (so nobody else can take it), then the NFT goes to the buyer and 95% of the price to the seller
      if (l.seller === me.id) return send(res, 400, { error: "Нельзя купить свой лот" });
      db.market.splice(i, 1);
      const seller = db.users[l.seller];
      showAdd(me, Object.assign({}, l.gift, { fromName: l.sellerName }));
      if (l.gift.id === "dog") dogState().last = { ts: Date.now(), price: l.price, cur: l.cur }; else if (NFT_COLL_IDS.includes(l.gift.id)) econState().last[l.gift.id] = { ts: Date.now(), price: l.price, cur: l.cur };
      const net = l.cur === "stars" ? Math.floor(l.price * 0.95) : cutAmt(l.price * 0.95);
      queueGrant(me.id, seller || me, { kind: "gift", gift: Object.assign({}, l.gift, { fromName: l.sellerName }), fromName: l.sellerName, note: "Вы купили NFT «" + l.gift.name + " #" + l.gift.num + "»" });
      if (seller) queueGrant(seller.id, me, { kind: l.cur, amount: net, label: "Продажа NFT на маркете", note: "Ваш NFT «" + l.gift.name + " #" + l.gift.num + "» купили: +" + net + (l.cur === "stars" ? " ⭐" : " GRAM") });
      save(); return send(res, 200, { ok: true, cur: l.cur, price: l.price });
    }

    if (url.pathname === "/api/send") {
      if (limited("send:" + me.id, 30, 10000)) return send(res, 429, { error: "Слишком быстро" });
      const to = String(b.to || "").replace(/\D/g, "");
      const target = db.users[to];
      if (!target || db.revoked.includes(to)) return send(res, 404, { error: "Пользователь не найден" });
      const type = b.type === "sticker" ? "sticker" : b.type === "gram" ? "gram" : b.type === "gift" ? "gift" : "text";
      let content = String(b.content || "").slice(0, 4000);
      if (type === "gram") {
        const amt = Math.round(Number(content) * 100) / 100;
        if (!(amt > 0) || amt > 1e6) return send(res, 400, { error: "Неверная сумма" });
        content = String(amt);
      }
      if (type === "gift") {
        let g = cleanGift(content);
        if (!g) return send(res, 400, { error: "Неверный подарок" });
        if (!isOwner) {   // regular users can only send the six ordinary gifts at their real prices - no forged NFTs
          if (!(g.id in BASE_PRICES) || NFT_SHOP_IDS.includes(g.id)) return send(res, 400, { error: "Этот подарок отправить нельзя" });
          if (soldOut(g.id)) return send(res, 409, { error: "Этот подарок распродан", ...econInfo().gifts[g.id] });
          g = Object.assign({}, g, { price: priceOf(g.id), crafted: false, variant: "", model: "", backdrop: null, pattern: null, num: 0, origin: "", modelPerm: 0, backdropPerm: 0, patternPerm: 0 });
        }
        if (!isOwner) bumpSold(g.id, g.price);
        content = JSON.stringify(g);
        showAdd(target, g);
      }
      if (!content.trim()) return send(res, 400, { error: "empty" });
      const m = { id: Date.now().toString(36) + crypto.randomBytes(4).toString("hex"), from: pubLite(me), to, type, content, ts: Date.now() };
      (db.inbox[to] = db.inbox[to] || []).push(m);
      if (db.inbox[to].length > 500) db.inbox[to].shift();
      save();
      const delivered = push(to, "message", m);
      return send(res, 200, { ok: true, id: m.id, delivered, ts: m.ts });
    }

    if (url.pathname === "/api/dog/buy") {   // buy one Resistance Dog (Original) for yourself or send it to somebody; the server hands out the number
      if (limited("dogbuy:" + me.id, 10, 60000)) return send(res, 429, { error: "Слишком быстро" });
      const gid = b.id && String(b.id) !== "dog" ? String(b.id) : "dog";   // Resistance Dog, or any ordinary gift that the owner gave a limited supply
      if (!(gid in BASE_PRICES)) return send(res, 400, { error: "Неизвестный подарок" });
      if (!NFT_SHOP_IDS.includes(gid) && supplyOf(gid) <= 0) return send(res, 400, { error: "У этого подарка нет тиража — отправь его обычным способом" });
      if (soldOut(gid)) return send(res, 409, { error: (gid === "dog" ? "Resistance Dog" : "Этот подарок") + " распродан", ...econInfo().gifts[gid] });
      const dogPrice = priceOf(gid);
      const to = String(b.to || "").replace(/\D/g, "");
      let target = null;
      if (to && to !== me.id) { target = db.users[to]; if (!target || db.revoked.includes(to)) return send(res, 404, { error: "Пользователь не найден" }); }
      bumpSold(gid, dogPrice);
      const anonymous = !!b.anonymous;
      const isDog = NFT_SHOP_IDS.includes(gid);   // "dog" / "bowl": NFT originals
      const g = cleanGift(JSON.stringify({ id: gid, name: NFT_META[gid] ? NFT_META[gid].name : String(b.name || gid), icon: NFT_META[gid] ? NFT_META[gid].icon : String(b.icon || "🎁"), price: dogPrice, bg: isDog ? "" : String(b.bg || ""), num: soldOf(gid), uid: Date.now() + "-" + crypto.randomBytes(3).toString("hex"), crafted: isDog, anonymous, acq: Date.now(), variant: isDog ? "original" : "",
        comment: String(b.comment || "").slice(0, 100), fromName: me.name, date: new Date().toLocaleDateString("ru-RU") }));
      let delivered = false, mid = null;
      if (target) {
        showAdd(target, g);
        const m = { id: Date.now().toString(36) + crypto.randomBytes(4).toString("hex"), from: pubLite(me), to, type: "gift", content: JSON.stringify(g), ts: Date.now() };
        (db.inbox[to] = db.inbox[to] || []).push(m);
        if (db.inbox[to].length > 500) db.inbox[to].shift();
        mid = m.id;
        save();
        delivered = push(to, "message", m);
      } else save();
      return send(res, 200, { ok: true, gift: g, id: mid, delivered, ...econInfo().gifts[gid], price: dogPrice });
    }

    if (url.pathname === "/api/link/create") {   // a signed-in device asks for a one-time code to link another device
      if (limited("linkmk:" + me.id, 5, 600000)) return send(res, 429, { error: "Слишком много кодов, подожди немного" });
      if (devicesOf(me.id).length >= MAX_DEVICES) return send(res, 400, { error: "Уже подключено " + MAX_DEVICES + " устройств — сначала отключи одно" });
      const code = String(crypto.randomInt(0, 100000000)).padStart(8, "0");
      linkCodes.set(me.id, { h: sha(code), exp: Date.now() + 300000, tries: 0 });
      return send(res, 200, { code, expiresIn: 300 });
    }
    if (url.pathname === "/api/devices") {
      const cur = tokenSid(b.token);
      return send(res, 200, { devices: devicesOf(me.id).map((d) => ({ id: d.id, name: d.name, added: d.added, last: d.last, current: d.id === cur })), max: MAX_DEVICES });
    }
    if (url.pathname === "/api/devices/revoke") {   // log a device out for real (its token stops working at once); id "others" = everything except this device
      const cur = tokenSid(b.token); const devs = devicesOf(me.id);
      const id = String(b.id || "");
      const keep = id === "others" ? devs.filter((d) => d.id === cur) : devs.filter((d) => d.id !== id);
      if (keep.length === devs.length) return send(res, 404, { error: "Такого устройства нет" });
      const gone = devs.filter((d) => !keep.includes(d));
      db.devices[me.id] = keep; save();
      const gs = new Set(gone.map((d) => d.id)); const cs = clients.get(me.id); if (cs) for (const r of [...cs]) if (gs.has(r._sid)) { cs.delete(r); try { r.end(); } catch (e) {} }
      return send(res, 200, { ok: true, devices: keep.map((d) => ({ id: d.id, name: d.name, added: d.added, last: d.last, current: d.id === cur })) });
    }

    if (url.pathname === "/api/sync/push") {   // upload this device's data (balance, gifts, chats...) as the account's cloud copy
      if (limited("syncpush:" + me.id, 10, 60000)) return send(res, 429, { error: "Слишком часто" });
      const data = typeof b.data === "string" ? b.data : "";
      if (!data || !/^(gz|raw):/.test(data.slice(0, 4))) return send(res, 400, { error: "Неверные данные" });
      if (data.length > SYNC_MAX) return send(res, 413, { error: "Слишком много данных (" + Math.round(data.length / 1024) + " КБ, максимум " + Math.round(SYNC_MAX / 1024) + " КБ)" });
      try { await syncSet(me.id, { ts: Date.now(), data }); } catch (e) { return send(res, 500, { error: "Не удалось сохранить" }); }
      return send(res, 200, { ok: true, ts: Date.now(), size: data.length });
    }
    if (url.pathname === "/api/sync/pull") {
      if (limited("syncpull:" + me.id, 10, 60000)) return send(res, 429, { error: "Слишком часто" });
      const o = await syncGet(me.id);
      if (!o || !o.data) return send(res, 404, { error: "Облачной копии ещё нет — сначала отправь её с устройства, где всё есть" });
      return send(res, 200, { ts: o.ts, data: o.data });
    }

    if (url.pathname === "/api/econ/set") {   // owner only: price / supply (0 = unlimited) / upgrade cost / reset counter
      if (!isOwner) return send(res, 403, { error: "Только владелец" });
      const e = econState(); const id = String(b.id || "");
      if (b.upgradeFor !== undefined) {
        const uid = String(b.upgradeFor); if (!(uid in BASE_UPGRADE)) return send(res, 400, { error: "Неизвестная коллекция" });
        e.upgradeMin = e.upgradeMin || {}; e.upgradeDecay = e.upgradeDecay || {};
        if (b.cost !== undefined) { const c = Math.round(Number(b.cost)); if (!(c >= 0 && c <= 1e7)) return send(res, 400, { error: "Неверная цена" }); e.upgrade[uid] = c; }
        if (b.min !== undefined) { const c = Math.round(Number(b.min)); if (!(c >= 0 && c <= 1e7)) return send(res, 400, { error: "Неверная минимальная цена" }); e.upgradeMin[uid] = c; }
        if (b.decay !== undefined) { const c = Number(b.decay); if (!(c >= 0 && c <= 1e6)) return send(res, 400, { error: "Неверное снижение в минуту" }); e.upgradeDecay[uid] = Math.round(c * 1e6) / 1e6; }
        save(); return send(res, 200, { ok: true, ...econInfo() });
      }
      if (b.craftFor !== undefined) {
        const uid = String(b.craftFor); if (!(uid in BASE_CRAFT)) return send(res, 400, { error: "Неизвестная коллекция" });
        e.craft = e.craft || {}; e.craft[uid] = !!b.on; save(); return send(res, 200, { ok: true, ...econInfo() });
      }
      if (!(id in BASE_PRICES)) return send(res, 400, { error: "Неизвестный подарок" });
      const o = e.gifts[id] = e.gifts[id] || {};
      if (b.price !== undefined) { const p = Math.round(Number(b.price)); if (!(p >= 1 && p <= 1e7)) return send(res, 400, { error: "Цена от 1 до 10 000 000" }); o.price = p; }
      if (b.supply !== undefined) { const sp = Math.round(Number(b.supply)); if (!(sp >= 0 && sp <= 1e7)) return send(res, 400, { error: "Тираж от 0 (без лимита) до 10 000 000" }); o.supply = sp; }
      if (b.resetSold) { if (id === "dog") { const d = dogState(); d.sold = 0; d.last = null; } else { e.sold[id] = 0; delete e.last[id]; } }
      save(); return send(res, 200, { ok: true, ...econInfo() });
    }

    if (url.pathname === "/api/support") {   // "Отправить сообщение администрации?" -> Да: lands in the owner's inbox as a normal chat message from this user
      if (limited("support:" + me.id, 5, 60000)) return send(res, 429, { error: "Слишком много обращений, подождите минуту" });
      const owner = ownerNumber();
      if (!owner || !db.users[owner]) return send(res, 404, { error: "Администрация недоступна" });
      if (owner === me.id) return send(res, 400, { error: "Вы и есть администрация" });
      const text = String(b.text || "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, 1500);
      if (!text) return send(res, 400, { error: "empty" });
      const m = { id: Date.now().toString(36) + crypto.randomBytes(4).toString("hex"), from: pubLite(me), to: owner, type: "text", content: "📩 Обращение в поддержку:\n" + text, ts: Date.now() };
      (db.inbox[owner] = db.inbox[owner] || []).push(m);
      if (db.inbox[owner].length > 500) db.inbox[owner].shift();
      save();
      push(owner, "message", m);
      return send(res, 200, { ok: true });
    }

    if (url.pathname === "/api/ack") {
      const ids = Array.isArray(b.ids) ? b.ids.slice(0, 500) : [];
      if (db.inbox[me.id]) { db.inbox[me.id] = db.inbox[me.id].filter((m) => !ids.includes(m.id)); save(); }
      return send(res, 200, { ok: true });
    }

    if (url.pathname === "/api/read") {   // "I opened the chat with <with>" -> they see double check marks
      const w = String(b.with || "").replace(/\D/g, "");
      if (db.users[w]) push(w, "read", { by: me.id });
      return send(res, 200, { ok: true });
    }

    send(res, 404, { error: "not found" });
  } catch (e) { try { send(res, 500, { error: "server error" }); } catch (_) {} }
});
server.headersTimeout = 15000; server.requestTimeout = 20000; server.keepAliveTimeout = 5000; server.maxHeadersCount = 60; server.maxConnections = 3000;
loadRemote().then(() => server.listen(PORT, () => {
  console.log("NovaGram server on :" + PORT);
  console.log("Admin login number: +888 " + ADMIN_NUMBER.slice(3) + "   (issue more at /admin)");
}));
