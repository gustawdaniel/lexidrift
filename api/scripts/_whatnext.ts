// Co algorytm wybrałby teraz dla użytkownika (bez zapisu niczego) — na prawdziwych danych z bazy.
import 'dotenv/config';
process.env.MONGO_URI = process.env.PROD_MONGO_URI;
import {MongoClient} from 'mongodb';
import {chooseWords, posterior, PROBE, summarize} from '../src/v2/vocab';
(async () => {
    const {vocabEvidence, learnCostFor, wordList} = await import('../src/v2/routes');
    const c = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    const db = c.db('lexi_drift');
    const uid = (await db.collection('srs_cards').findOne({}))!.userId;
    for (const lang of ['en', 'ru', 'de', 'es']) {
        const list = await wordList(db, lang);
        const started = new Set((await db.collection('srs_cards').find({userId: uid, lang}).toArray()).map((x) => x.word));
        const ev = await vocabEvidence(db, uid, lang);
        const post = posterior(ev);
        const cost = await learnCostFor(db, uid, lang);
        const rankOf = new Map(list.map((w) => [w.word, w.rank]));
        const probes = ev.filter((e) => e.kind === 'probe');
        const picks = chooseWords(post, list.filter((w) => !started.has(w.word)).map((w) => w.rank), 10, {
            learnCost: cost, observed: new Map(probes.filter((e) => !e.ok).map((e) => [e.rank, PROBE.b])), noProbe: new Set(probes.map((e) => rankOf.get(e.word) ?? e.rank)),
        });
        const wordAt = new Map(list.map((w) => [w.rank, w.word]));
        const s = summarize(post, [100, 1000]);
        console.log(`${lang}: evidence ${ev.length} (ok ${ev.filter((e) => e.ok).length}) · learnCost ${cost.toFixed(1)} · θ median ${Math.round(s.theta.median)} · P(know #100) ${s.curve[0].mean.toFixed(2)}`);
        console.log('   next:', picks.map((p) => `${p.probe ? '?' : ''}${wordAt.get(p.rank)}#${p.rank}(p=${p.pKnow.toFixed(2)})`).join('  '));
    }
    await c.close();
    process.exit(0);
})();
