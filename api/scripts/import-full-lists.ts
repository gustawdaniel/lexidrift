// Pełne listy frekwencyjne (hermitdave/FrequencyWords 2018, CC BY-SA 4.0) do `frequency_lists` i prawdziwe rangi tam,
// gdzie dotąd była zastępcza (definicje, karty) albo żadna (słownictwo piosenek). Przed zmianą robi kopię do backup/.
// Użycie: npx tsx scripts/import-full-lists.ts [--dry]
import 'dotenv/config';
import {mkdirSync, writeFileSync} from 'node:fs';
import {MongoClient} from 'mongodb';
import {fullRanks, parseList, saveFullList, UNRANKED} from '../src/v2/fullList';

const BASE = 'https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018';
const dry = process.argv.includes('--dry');

(async () => {
    const c = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    try {
        const db = c.db('lexi_drift');
        for (const lang of ['en', 'de', 'es', 'ru', 'pl']) {
            const res = await fetch(`${BASE}/${lang}/${lang}_full.txt`);
            if (!res.ok) throw new Error(`${lang}: ${res.status}`);
            const rows = parseList(await res.text());
            if (dry) console.log(lang, rows.length);
            else console.log(lang, await saveFullList(db, lang, rows));
        }
        const backup: Record<string, unknown[]> = {};
        const changes: {col: string; filter: object; set: object; what: string}[] = [];
        for (const col of ['definitions', 'srs_cards']) {
            const docs = await db.collection(col).find({rank: UNRANKED}, {projection: {lang: 1, word: 1, rank: 1}}).toArray();
            backup[col] = docs;
            for (const d of docs) {
                const rank = (await fullRanks(db, d.lang, [d.word])).get(d.word);
                if (rank) changes.push({col, filter: {_id: d._id, rank: UNRANKED}, set: {rank}, what: `${d.lang}:${d.word} #${rank}`});
            }
        }
        const songs = await db.collection('songs').find({'vocab.rank': null}, {projection: {lang: 1, title: 1, vocab: 1}}).toArray();
        backup.songs = songs;
        for (const s of songs) {
            const ranks = await fullRanks(db, s.lang, s.vocab.filter((v: {rank: number | null}) => v.rank === null).map((v: {word: string}) => v.word));
            for (const [i, v] of s.vocab.entries()) {
                const rank = v.rank === null ? ranks.get(v.word) : undefined;
                if (rank) changes.push({col: 'songs', filter: {_id: s._id, [`vocab.${i}.word`]: v.word, [`vocab.${i}.rank`]: null}, set: {[`vocab.${i}.rank`]: rank}, what: `${s.lang}:${v.word} #${rank}`});
            }
        }
        for (const col of Object.keys(backup)) {
            const of = changes.filter((x) => x.col === col);
            console.log(col, of.length, of.slice(0, 15).map((x) => x.what).join(', '));
        }
        if (dry || !changes.length) return;
        const dir = new URL('../../backup/', `file://${__dirname}/`).pathname;
        mkdirSync(dir, {recursive: true});
        writeFileSync(`${dir}ranks-before-full-lists-${Date.now()}.json`, JSON.stringify(backup), {mode: 0o600});
        for (const x of changes) await db.collection(x.col).updateOne(x.filter, {$set: x.set});
    } finally {
        await c.close();
    }
})();
