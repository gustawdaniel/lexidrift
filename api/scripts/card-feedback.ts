// Decyzje o uwagach tutora z MCP (submit_card_feedback). Zatwierdzenie zmienia ocenę, kartę i wspólne zdanie, więc najpierw robi kopię.
// Użycie: PROD_MONGO_URI=… npx tsx scripts/card-feedback.ts [list | approve <id> | reject <id>]
import 'dotenv/config';
import {mkdirSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {BSON, MongoClient, ObjectId} from 'mongodb';
import {approveFeedback, feedbackSnapshot, rejectFeedback} from '../src/v2/feedback';

(async () => {
    const [command = 'list', id] = process.argv.slice(2);
    if (!['list', 'approve', 'reject'].includes(command) || (command !== 'list' && !/^[a-f0-9]{24}$/.test(id ?? ''))) {
        throw new Error('Użycie: card-feedback.ts [list | approve <id> | reject <id>]');
    }
    const client = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    try {
        const db = client.db('lexi_drift');
        if (command === 'list') {
            const open = await db.collection('exercise_reports').find({by: 'tutor', status: 'open'}, {projection: {userId: 0, comment: 0}}).sort({createdAt: 1}).toArray();
            for (const r of open) console.log(`\n${r._id} ${r.lang} ${r.word} [${r.mode}]\n${JSON.stringify({shown: r.shown, feedback: r.feedback}, null, 2)}`);
            console.log(`\nOtwarte: ${open.length}`);
        } else if (command === 'reject') {
            await rejectFeedback(db, new ObjectId(id));
            console.log('Odrzucone');
        } else {
            const dir = resolve(__dirname, '../../backup');
            mkdirSync(dir, {recursive: true});
            const file = resolve(dir, `card-feedback-${id}-${Date.now()}.json`);
            writeFileSync(file, BSON.EJSON.stringify(await feedbackSnapshot(db, new ObjectId(id)), {relaxed: false}), {flag: 'wx'});
            console.log(`Kopia: ${file}`);
            const result = await approveFeedback(db, new ObjectId(id));
            console.log(JSON.stringify(result, null, 2));
            if (result.card === 'diverged') console.log('Ocena unieważniona, ale historia nie odtwarza obecnej karty: termin zostaje bez zmian.');
        }
    } finally {
        await client.close();
    }
})().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
