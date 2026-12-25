// Scalanie duplikatów różniących się wielkością liter na liście frekwencyjnej (niemiecka lista z napisów liczy
// "Das" z początku zdania osobno od "das"). gpt-4o rozstrzyga, czy to jedno słowo, czy dwa (Essen/essen, Tote/tote).
// Dla "tego samego słowa": liczby wystąpień do formy kanonicznej, duplikat znika z listy, rangi języka przeliczone
// od nowa (words, definitions, srs_cards); karty użytkowników scalone (zostaje lepsza historia FSRS), odpowiedzi
// przepięte na kartę kanoniczną, definicja-duplikat usunięta. Kopia wszystkiego, co zmieniane, w backup/.
// Użycie: npx tsx scripts/merge-case-duplicates.ts <lang> <plan.json>           (na sucho: klasyfikacja → plan)
//         npx tsx scripts/merge-case-duplicates.ts <lang> <plan.json> --apply
import {randomUUID} from 'node:crypto';
import 'dotenv/config';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {MongoClient, type Document} from 'mongodb';

// pary, które są różnymi słowami niezależnie od opinii modelu
const KEEP_APART: Record<string, string[]> = {de: ['sie']};

interface Group {key: string; forms: {word: string; count: number; rank: number}[]}
interface Decision {key: string; same: boolean; canonical?: string; reason?: string}

async function classify(lang: string, groups: Group[]): Promise<Decision[]> {
    const list = groups.map((g) => `${g.key}: ${g.forms.map((f) => `${f.word} (${f.count})`).join(' | ')}`).join('\n');
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}`},
        body: JSON.stringify({
            model: 'gpt-4o', temperature: 0, response_format: {type: 'json_object'},
            messages: [{role: 'user', content: `A ${lang} word-frequency list from film subtitles is case-sensitive, so some words appear twice. For each group decide:
same = true if the forms are ONE word that only differs by capitalisation at sentence start or ALL CAPS (e.g. "das/Das", "sind/Sind", "Tokyo/TOKYO"); give "canonical" = the normal dictionary spelling (lowercase for non-nouns, capitalised for German nouns and names).
same = false if they are DIFFERENT words for a learner (German noun vs verb/adjective: "Essen/essen", "Tote/tote", "Null/null", "Rechts/rechts").
${list}
Return JSON {"decisions": [{"key": "<key>", "same": true|false, "canonical": "<form, only if same>", "reason": "<few words>"}]}`}],
        }),
    });
    if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`);
    return JSON.parse(((await res.json()) as {choices: {message: {content: string}}[]}).choices[0].message.content).decisions ?? [];
}

(async () => {
    const [lang, planFile, flag] = process.argv.slice(2);
    const c = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    const db = c.db('lexi_drift');
    const words = db.collection('words');

    if (flag !== '--apply') {
        const groups = (await words.aggregate([
            {$match: {lang}},
            {$group: {_id: {$toLower: '$word'}, n: {$sum: 1}, forms: {$push: {word: '$word', count: '$count', rank: '$rank'}}}},
            {$match: {n: {$gt: 1}}},
        ]).toArray()).map((g) => ({key: g._id as string, forms: g.forms})) as Group[];
        const decisions: Decision[] = [];
        for (let i = 0; i < groups.length; i += 80) {
            decisions.push(...await classify(lang, groups.slice(i, i + 80)));
            console.error(`${Math.min(i + 80, groups.length)}/${groups.length}`);
        }
        // model czasem pomija część grup w dużej porcji — dopytujemy o brakujące mniejszymi porcjami
        for (let round = 0; round < 3; round++) {
            const have = new Set(decisions.map((d) => d.key));
            const missing = groups.filter((g) => !have.has(g.key));
            if (!missing.length) break;
            for (let i = 0; i < missing.length; i += 25) decisions.push(...await classify(lang, missing.slice(i, i + 25)));
            console.error(`round ${round + 1}: asked again about ${missing.length}`);
        }
        const byKey = new Map(decisions.map((d) => [d.key, d]));
        const plan = groups.map((g) => {
            const d = byKey.get(g.key);
            const forced = KEEP_APART[lang]?.includes(g.key);
            const canonical = d?.same && !forced && g.forms.some((f) => f.word === d.canonical) ? d.canonical! : null;
            return {key: g.key, forms: g.forms, merge: Boolean(canonical), canonical, reason: forced ? 'kept apart by rule' : d?.reason ?? 'no decision'};
        });
        writeFileSync(planFile, JSON.stringify(plan, null, 1));
        console.error(`groups ${groups.length}, merge ${plan.filter((p) => p.merge).length}, keep apart ${plan.filter((p) => !p.merge).length}`);
        await c.close();
        return;
    }

    const plan = JSON.parse(readFileSync(planFile, 'utf8')) as {key: string; forms: {word: string; count: number}[]; merge: boolean; canonical: string}[];
    const backup: Record<string, Document[]> = {words: [], definitions: [], srs_cards: [], srs_reviews: [], word_notes: []};
    const defs = db.collection('definitions');
    const cards = db.collection('srs_cards');
    const reviews = db.collection('srs_reviews');
    const notes = db.collection('word_notes');
    let mergedCards = 0;
    for (const p of plan.filter((x) => x.merge)) {
        const others = p.forms.filter((f) => f.word !== p.canonical);
        // 1) lista frekwencyjna: suma wystąpień w formie kanonicznej
        const all = await words.find({lang, word: {$in: p.forms.map((f) => f.word)}}).toArray();
        backup.words.push(...all);
        const total = all.reduce((s, w) => s + (w.count ?? 0), 0);
        await words.updateOne({lang, word: p.canonical}, {$set: {count: total}});
        await words.deleteMany({lang, word: {$in: others.map((o) => o.word)}});

        // 2) definicje i karty: duplikat → kanoniczna
        let canonDef = await defs.findOne({lang, word: p.canonical, style: 'wordup'});
        for (const o of others) {
            const oDef = await defs.findOne({lang, word: o.word, style: 'wordup'});
            if (!oDef) continue;
            backup.definitions.push(oDef);
            if (!canonDef) {
                // jest tylko definicja duplikatu — przemianowujemy ją na formę kanoniczną
                await defs.updateOne({_id: oDef._id}, {$set: {word: p.canonical}});
                await cards.updateMany({definitionId: {$in: [oDef._id, String(oDef._id)]}}, {$set: {word: p.canonical}});
                await reviews.updateMany({definitionId: oDef._id}, {$set: {word: p.canonical}});
                canonDef = {...oDef, word: p.canonical};
                continue;
            }
            // uwaga: srs_cards.definitionId to string, srs_reviews.definitionId to ObjectId
            for (const oCard of await cards.find({definitionId: {$in: [oDef._id, String(oDef._id)]}}).toArray()) {
                const cCard = await cards.findOne({userId: oCard.userId, definitionId: {$in: [canonDef._id, String(canonDef._id)]}});
                backup.srs_cards.push(oCard);
                backup.srs_reviews.push(...await reviews.find({userId: oCard.userId, definitionId: oDef._id}).toArray());
                if (!cCard) {
                    await cards.updateOne({_id: oCard._id}, {$set: {definitionId: String(canonDef._id), word: p.canonical}});
                } else {
                    backup.srs_cards.push(cCard);
                    // zostaje stan FSRS karty z wyższą stabilnością; liczniki sumujemy, najwcześniejsze utworzenie
                    const better = (oCard.stability ?? 0) > (cCard.stability ?? 0) ? oCard : cCard;
                    const {_id: _a, definitionId: _b, word: _c, userId: _d, ...state} = better;
                    await cards.updateOne({_id: cCard._id}, {$set: {
                        ...state, reps: (cCard.reps ?? 0) + (oCard.reps ?? 0), lapses: (cCard.lapses ?? 0) + (oCard.lapses ?? 0),
                        createdAt: [cCard.createdAt, oCard.createdAt].filter(Boolean).sort((a, b) => +a - +b)[0] ?? cCard.createdAt,
                    }});
                    await cards.deleteOne({_id: oCard._id});
                }
                await reviews.updateMany({userId: oCard.userId, definitionId: oDef._id}, {$set: {definitionId: canonDef._id, word: p.canonical}});
                mergedCards++;
            }
            // notatki użytkowników przechodzą na formę kanoniczną; dwie notatki łączymy, żadna nie ginie
            for (const note of await notes.find({definitionId: oDef._id}).toArray()) {
                const kept = await notes.findOne({userId: note.userId, definitionId: canonDef._id});
                backup.word_notes.push(note, ...(kept ? [kept] : []));
                if (kept) {
                    await notes.updateOne({_id: kept._id}, {$set: {text: `${kept.text}\n${note.text}`, rev: randomUUID(), updatedAt: new Date()}});
                    await notes.deleteOne({_id: note._id});
                } else await notes.updateOne({_id: note._id}, {$set: {definitionId: canonDef._id}});
            }
            await defs.deleteOne({_id: oDef._id});
            await db.collection('ai_exercises').deleteMany({definitionId: oDef._id});
        }
    }

    // 3) rangi od nowa wg liczby wystąpień; definicje i karty dostają nowe rangi
    const ordered = await words.find({lang}, {projection: {_id: 1, word: 1}}).sort({count: -1, rank: 1}).toArray();
    const rankOf = new Map<string, number>();
    const ops = ordered.map((w, i) => {
        rankOf.set(w.word, i + 1);
        return {updateOne: {filter: {_id: w._id}, update: {$set: {rank: i + 1}}}};
    });
    for (let i = 0; i < ops.length; i += 1000) await words.bulkWrite(ops.slice(i, i + 1000));
    for (const d of await defs.find({lang}, {projection: {word: 1, rank: 1}}).toArray()) {
        const r = rankOf.get(d.word);
        if (r && r !== d.rank) await defs.updateOne({_id: d._id}, {$set: {rank: r}});
    }
    for (const card of await cards.find({lang}, {projection: {word: 1, rank: 1}}).toArray()) {
        const r = rankOf.get(card.word);
        if (r && r !== card.rank) await cards.updateOne({_id: card._id}, {$set: {rank: r}});
    }

    mkdirSync('../backup', {recursive: true});
    const file = `../backup/case-merge-${lang}-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`;
    if (!existsSync(file)) writeFileSync(file, JSON.stringify(backup));
    console.error(`merged ${plan.filter((x) => x.merge).length} word groups, ${mergedCards} user cards; ranks recomputed for ${ordered.length} ${lang} words; backup ${file}`);
    await c.close();
})();
