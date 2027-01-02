// Usuwa powtórzone tłumaczenia z definicji ("have, have" → "have"). Nowe wpisy czyszczą lexify i przegląd słownika.
// Użycie: PROD_MONGO_URI=… npx tsx scripts/dedupe-translations.ts          (na sucho: tylko lista)
//         PROD_MONGO_URI=… npx tsx scripts/dedupe-translations.ts --apply  (kopia do backup/, potem zapis)
import 'dotenv/config';
import {mkdirSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {BSON, MongoClient, type ObjectId} from 'mongodb';
import {uniqueSenses} from '../src/v2/compare';

interface Row {_id: ObjectId; word: string; lang: string; translation: Record<string, string>}

(async () => {
    const client = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    try {
        const definitions = client.db('lexi_drift').collection<Row>('definitions');
        const rows = await definitions.find({}, {projection: {word: 1, lang: 1, translation: 1}}).toArray();
        const changes = rows.flatMap((row) => {
            const fixed = Object.entries(row.translation ?? {}).filter(([, t]) => {
                const parts = typeof t === 'string' ? t.split(',').map((s) => s.trim()).filter(Boolean) : [];
                return new Set(parts).size < parts.length;
            }).map(([l, t]) => [l, uniqueSenses(t)] as const);
            return fixed.length ? [{row, fixed}] : [];
        });
        for (const {row, fixed} of changes) for (const [l, t] of fixed) console.log(`${row.lang} ${row.word} [${l}]: ${row.translation[l]} → ${t}`);
        console.log(`Hasła: ${changes.length}`);
        if (!process.argv.includes('--apply') || !changes.length) return;
        const dir = resolve(__dirname, '../../backup');
        mkdirSync(dir, {recursive: true});
        const file = resolve(dir, `dedupe-translations-${Date.now()}.json`);
        writeFileSync(file, BSON.EJSON.stringify(changes.map((c) => c.row), {relaxed: false}), {flag: 'wx'});
        console.log(`Kopia: ${file}`);
        let saved = 0;
        for (const {row, fixed} of changes) {
            // tylko gdy nikt w tym czasie nie zmienił wpisu
            const res = await definitions.updateOne({_id: row._id, translation: row.translation}, {$set: {translation: {...row.translation, ...Object.fromEntries(fixed)}}});
            saved += res.modifiedCount;
        }
        console.log(`Zapisane: ${saved} z ${changes.length}`);
    } finally {
        await client.close();
    }
})().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
