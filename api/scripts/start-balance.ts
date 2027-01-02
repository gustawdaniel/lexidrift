// Jednorazowo: pozycja startowa suwaka rozumienie–używanie per język, przy której pytania dzielą się tak jak przy dawnym stałym progu 80%.
// PROD_MONGO_URI=... tsx scripts/start-balance.ts [--apply]   (nie rusza suwaków, które ktoś już ustawił)
import {mkdirSync, writeFileSync} from 'node:fs';
import {MongoClient} from 'mongodb';
import {dualVersion as version, probability} from '../src/v2/dual';
import {type CardDoc, goalOf} from '../src/v2/srs';
import {asksUse} from '../src/v2/knowledge';
import {calibrationFor, gainFor, withMemory} from '../src/v2/targets';

async function main() {
    const client = new MongoClient(process.env.PROD_MONGO_URI!, {serverSelectionTimeoutMS: 10_000});
    try {
        const db = client.db('lexi_drift');
        const now = Date.now();
        const users = await db.collection('users').find({memoryModel: version}).toArray();
        const changes: {_id: unknown; before: unknown; balanceByLang: Record<string, number>}[] = [];
        for (const u of users) {
            const goal = (c: CardDoc) => goalOf(c.rank, u.activeGoalByLang?.[c.lang] ?? 2000);
            const all = await db.collection<CardDoc>('srs_cards').find({userId: u._id}).toArray();
            const cards = (await withMemory(db, u._id, all, goal)).filter((c) => c.dual && c.last_review && goal(c) === 'use');
            const {calibration} = await calibrationFor(db, u._id, u.memoryModel);
            const balanceByLang: Record<string, number> = {...u.balanceByLang};
            for (const lang of new Set(cards.map((c) => c.lang))) {
                if (u.balanceByLang?.[lang] !== undefined) continue;
                const own = cards.filter((c) => c.lang === lang);
                const at = (c: CardDoc) => new Date(Math.max(+c.due, now)); // pytanie pada w terminie
                const old = own.filter((c) => (probability(c.dual!.passive, at(c)) ?? 0) >= 0.8).length;
                let best = {off: Infinity, balance: 0.5};
                for (let b = 5; b <= 95; b++) {
                    const gain = gainFor({targets: {}, calibration, balance: {[lang]: b / 100}}, lang);
                    const off = Math.abs(own.filter((c) => asksUse(gain(c.dual!, at(c)))).length - old);
                    if (off < best.off || (off === best.off && Math.abs(b / 100 - 0.5) < Math.abs(best.balance - 0.5))) best = {off, balance: b / 100};
                }
                balanceByLang[lang] = best.balance;
                console.log(lang, `${own.length} words, asked for use ${old}, slider ${best.balance}, off by ${best.off}`);
            }
            changes.push({_id: u._id, before: u.balanceByLang ?? null, balanceByLang});
        }
        console.log(users.length, 'users');
        if (!process.argv.includes('--apply')) return;
        mkdirSync('../backup', {recursive: true});
        const file = `../backup/start-balance-${now}.json`;
        writeFileSync(file, JSON.stringify(changes), {mode: 0o600});
        console.log('backup', file);
        for (const c of changes) await db.collection('users').updateOne({_id: c._id as never}, {$set: {balanceByLang: c.balanceByLang}});
    } finally {
        await client.close();
    }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
