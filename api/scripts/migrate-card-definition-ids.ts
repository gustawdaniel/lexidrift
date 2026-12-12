// srs_cards.definitionId: string → ObjectId (ten sam typ co definitions._id i srs_reviews.definitionId).
// Konflikt (w oknie deployu powstała już karta z ObjectId): zostaje karta z wyższą stabilnością, druga znika.
// Kopia zmienianych kart w backup/. Użycie: npx tsx scripts/migrate-card-definition-ids.ts
import 'dotenv/config';
import {mkdirSync, writeFileSync} from 'node:fs';
import {MongoClient, ObjectId} from 'mongodb';
(async () => {
    const c = await MongoClient.connect(process.env.PROD_MONGO_URI!);
    const cards = c.db('lexi_drift').collection('srs_cards');
    const legacy = await cards.find({definitionId: {$type: 'string'}}).toArray();
    mkdirSync('../backup', {recursive: true});
    writeFileSync(`../backup/cards-before-oid-migration-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`, JSON.stringify(legacy));
    let migrated = 0, conflicts = 0;
    for (const card of legacy) {
        const oid = new ObjectId(card.definitionId as string);
        const twin = await cards.findOne({userId: card.userId, definitionId: oid});
        if (twin) {
            conflicts++;
            if ((card.stability ?? 0) > (twin.stability ?? 0)) {
                await cards.deleteOne({_id: twin._id});
                await cards.updateOne({_id: card._id}, {$set: {definitionId: oid}});
            } else await cards.deleteOne({_id: card._id});
            continue;
        }
        await cards.updateOne({_id: card._id}, {$set: {definitionId: oid}});
        migrated++;
    }
    const left = await cards.countDocuments({definitionId: {$type: 'string'}});
    console.log(`migrated ${migrated}, conflicts ${conflicts}, string ids left ${left}`);
    await c.close();
})();
