// Odbudowa bazy lexi_drift po utracie klastra cluster0.3p7sz (2026-12-05).
// Źródła: data/words/*.txt (listy frekwencyjne) + zrzut cache LLM z Turso (backup/turso-lexidrift-*.json).
// Użycie: MONGO_URI=... node data/restore-from-turso.mjs <turso.json> [--write]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MongoClient } from "mongodb";

const here = path.dirname(fileURLToPath(import.meta.url));
const [tursoFile, flag] = process.argv.slice(2);
const WRITE = flag === "--write";
const LANGS = { english: "en", german: "de", spanish: "es", polish: "pl", russian: "ru" };

// 1. words
const words = new Map(); // key lang:word -> doc
for (const lang of Object.values(LANGS)) {
  const lines = fs.readFileSync(path.join(here, "words", `${lang}.txt`), "utf8").split("\n");
  let rank = 0;
  for (const line of lines) {
    const [word, count] = line.trim().split(/\s+/);
    if (!word || !count || isNaN(Number(count))) continue;
    const key = `${lang}:${word}`;
    if (words.has(key)) continue;
    words.set(key, { word, count: Number(count), lang, rank: ++rank });
  }
}

// 2. Turso cache -> correctness + definitions
const rows = JSON.parse(fs.readFileSync(tursoFile, "utf8")).llm_requests
  .sort((a, b) => a.requestTime - b.requestTime);
const stats = { check: 0, checkMissingWord: 0, def: 0, defBad: 0, defMissingWord: 0, other: 0 };
const definitions = new Map();

for (const r of rows) {
  const input = r.input.replace(/\s+/g, " ");
  let m = input.match(/^Is word "(.*)" correct word in (\w+) language\?/);
  if (m) {
    const lang = LANGS[m[2]]; const w = words.get(`${lang}:${m[1]}`);
    if (!w) { stats.checkMissingWord++; continue; }
    w.correctness = /^\s*yes/i.test(r.output); stats.check++; continue;
  }
  m = input.match(/^using (\w+) style define (\w+) word "(.*?)",/);
  if (m) {
    const [, style, langName, word] = m; const lang = LANGS[langName];
    if (style === "undefined") { stats.defBad++; continue; }
    let json;
    try {
      const cleaned = r.output.replace(/^[\s\S]*?```(?:json)?/, "").replace(/```[\s\S]*$/, "").trim() || r.output;
      json = JSON.parse(cleaned.startsWith("{") ? cleaned : r.output);
    } catch { stats.defBad++; continue; }
    const ok = json && json.translation && json.definition && Array.isArray(json.examples);
    if (!ok) { stats.defBad++; continue; }
    const w = words.get(`${lang}:${word}`);
    if (!w) { stats.defMissingWord++; continue; }
    definitions.set(`${lang}:${style}:${word}`, {
      word, lang, style, rank: w.rank,
      translation: json.translation, definition: json.definition,
      examples: json.examples.map(e => ({ part_of_speech: e.part_of_speech ?? "", en: e.en ?? "", de: e.de ?? "", es: e.es ?? "", pl: e.pl ?? "", ru: e.ru ?? "", image_prompt: e.image_prompt ?? "" })),
    });
    stats.def++; continue;
  }
  stats.other++;
}

const byLang = {};
for (const d of definitions.values()) byLang[d.lang] = (byLang[d.lang] || 0) + 1;
console.log({ words: words.size, definitions: definitions.size, byLang, stats });

if (!WRITE) { console.log("dry run — dodaj --write"); process.exit(0); }

const client = new MongoClient(process.env.MONGO_URI);
await client.connect();
const db = client.db("lexi_drift");
const existing = await db.listCollections().toArray();
if (existing.some(c => ["words", "definitions"].includes(c.name))) {
  console.error("lexi_drift już ma words/definitions — przerywam, żeby niczego nie nadpisać");
  process.exit(1);
}
await db.collection("words").createIndex({ word: 1, lang: 1 }, { unique: true });
await db.collection("words").createIndex({ lang: 1, rank: 1 });
const W = [...words.values()];
for (let i = 0; i < W.length; i += 10000) await db.collection("words").insertMany(W.slice(i, i + 10000), { ordered: false });
await db.collection("definitions").createIndex({ word: 1, lang: 1, style: 1 }, { unique: true });
await db.collection("definitions").createIndex({ lang: 1, rank: 1 });
await db.collection("definitions").insertMany([...definitions.values()]);
const now = Date.now();
await db.collection("migrations_collection").insertMany([
  { file: "/app/migrations/1733813180243_Words.ts", className: "Words_1733813180243", timestamp: now, note: "restored 2026-12-05" },
  { file: "/app/migrations/1740773239378_AddRank.ts", className: "AddRank_1740773239378", timestamp: now, note: "restored 2026-12-05" },
  { file: "/app/migrations/1741191755224_KnowledgeSFRS.ts", className: "Migration1741191755224", timestamp: now, note: "restored 2026-12-05" },
]);
for (const c of ["words", "definitions"]) console.log(c, await db.collection(c).countDocuments());
await client.close();
