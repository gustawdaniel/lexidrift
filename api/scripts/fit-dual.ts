import {MongoClient, ObjectId} from 'mongodb';
import {step, probability, productive, type Pair, type Matrix} from '../src/v2/dual';

async function main() {
    const client = new MongoClient(process.env.PROD_MONGO_URI!);
    try {
        const db = client.db('lexi_drift');
        if (!process.env.CALIBRATE_USER) throw new Error("CALIBRATE_USER");
        const userId = new ObjectId(process.env.CALIBRATE_USER);
        const rows = await db.collection('srs_reviews').find({userId,event:{$in:['answer',null]}} as object,
            {projection:{definitionId:1,mode:1,reviewedAt:1,correct:1,rating:1,committed:1,hintLevel:1,practice:1,retrievabilityBefore:1}})
            .sort({reviewedAt:1,_id:1}).toArray();
        const seen = new Map<string,number>();
        const events = rows.map(r => {
            const id = String(r.definitionId);
            const test = +r.reviewedAt - (seen.get(id) ?? Infinity) >= 21600000 && !r.practice &&
                typeof r.correct === 'boolean' && ['recognize','produce','chunk','cloze'].includes(r.mode) && r.retrievabilityBefore != null;
            seen.set(id,+r.reviewedAt);
            return {id,r,test};
        });
        const samples = events.filter(e=>e.test);
        const split = samples[Math.floor(samples.length*.8)].r.reviewedAt;
        function evaluate(matrix:Matrix) {
            const pairs = new Map<string,Pair>();
            const sums = [0,0,0], n = [0,0,0];
            for (const {id,r,test} of events) {
                const prev = pairs.get(id) ?? {};
                const active = productive(r.mode);
                if (test) {
                    const p = probability(active ? prev.active : prev.passive,r.reviewedAt) ?? .5;
                    const i = r.reviewedAt < split ? 0 : active ? 1 : 2;
                    sums[i] -= Math.log(Math.max(.0001,r.correct && !r.hintLevel ? p : 1-p));
                    n[i]++;
                }
                if (r.committed && r.rating) pairs.set(id,step(prev,r.mode,r.rating,r.reviewedAt,'use',matrix));
            }
            return {matrix,n,loss:sums.map((s,i)=>s/n[i])};
        }
        const full = {recognize:1,missRecognition:1,produce:1,missProduction:1};
        let best = evaluate(full);
        console.log('shared',best);
        console.log('independent', evaluate({recognize:0,missRecognition:0,produce:0,missProduction:0}));
        // Każdy kierunek wpływa wyłącznie na stan docelowy.
        for (const [success,fail] of [['recognize','missRecognition'],['produce','missProduction']]) {
            for (const a of [0,.25,.5,.75,1]) for (const b of [0,.25,.5,.75,1]) {
                const result = evaluate({...best.matrix,[success]:a,[fail]:b});
                if (result.loss[0]<best.loss[0]) best=result;
            }
        }
        console.log('dual',best);
    } finally {await client.close();}
}
main().catch(e=>{console.error(e.name,e.code);process.exitCode=1;});
