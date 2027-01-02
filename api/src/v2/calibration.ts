import type {Db, ObjectId} from 'mongodb';
import {default_w, fsrs, generatorParameters, type Grade} from 'ts-fsrs';
import {dualVersion, fitted, probability, productive, step, type Matrix, type Pair} from './dual';
import {scheduler} from './srs';

export type Trial = {
    definitionId: ObjectId | string; lang: string; mode: string; reviewedAt: Date; correct: boolean | null;
    hintLevel?: number | null; committed?: boolean; rating?: number | null; practice?: boolean;
    forecast?: {model:string; passive:number|null; active:number|null};
    timeTakenMs?: number; clientEventId?: string;
};

// Ta sama przerwa co w pierwszym benchmarku. Dogrywka przerywa przerwę, ale nie jest egzaminem.
export function trials(rows: Trial[]) {
    const seen = new Map<string,number>();
    return rows.map(r => {
        const id = String(r.definitionId);
        const test = +r.reviewedAt - (seen.get(id) ?? Infinity) >= 21600000 && r.committed && !r.practice &&
            !r.clientEventId?.startsWith('mcp:') && typeof r.correct === 'boolean' &&
            ['recognize','produce','chunk','cloze'].includes(r.mode);
        seen.set(id,+r.reviewedAt);
        return {r,id,test,skill:productive(r.mode) ? 'active' as const : 'passive' as const, success:r.correct && !r.hintLevel};
    });
}

export function diagnostics(rows: Trial[]) {
    const groups = new Map<string,{lang:string;skill:string;n:number;expected:number;actual:number;ms:number}>();
    for (const {r,skill,test,success} of trials(rows)) {
        const p = r.forecast?.[skill];
        if (!test || r.forecast?.model !== dualVersion || p == null) continue;
        const key = r.lang + skill;
        const g = groups.get(key) ?? {lang:r.lang,skill,n:0,expected:0,actual:0,ms:0};
        g.n++;
        g.expected += p;
        g.actual += Number(success);
        g.ms += r.timeTakenMs ?? 0;
        groups.set(key,g);
    }
    return [...groups.values()];
}

export const shared: Matrix = {recognize:1,missRecognition:1,produce:1,missProduction:1};
const independent: Matrix = {recognize:0,missRecognition:0,produce:0,missProduction:0};

export async function calibrate(rows:Trial[]) {
    const events = trials(rows);
    const tests = events.filter(e=>e.test);
    const split = tests[Math.floor(tests.length * .8)]?.r.reviewedAt;
    if (!split || split <= tests[0].r.reviewedAt) return null;
    async function score(matrix:Matrix, scale=1, trainOnly=false) {
        const model = scale === 1 ? scheduler : fsrs(generatorParameters({
            enable_short_term:false, enable_fuzz:false,
            w:default_w.map((v,i)=>i<4 ? v*scale : v),
        }));
        const pairs = new Map<string, Pair>();
        const loss = [0,0,0], n = [0,0,0];
        let count = 0;
        for (const {id,r,test,skill,success} of events) {
            if (trainOnly && r.reviewedAt >= split) break;
            if (++count % 256 === 0) await new Promise<void>(resolve => setImmediate(resolve));
            const prev = pairs.get(id) ?? {};
            if (test) {
                const p = probability(prev[skill], r.reviewedAt) ?? .5;
                const i = r.reviewedAt < split ? 0 : skill === 'active' ? 1 : 2;
                loss[i] -= Math.log(Math.max(.0001, success ? p : 1-p));
                n[i]++;
            }
            if (r.committed && r.rating) pairs.set(id,step(prev,r.mode,r.rating as Grade,r.reviewedAt,'use',matrix,model));
        }
        return {matrix,scale,n,train:loss[0]/n[0],active:n[1]?loss[1]/n[1]:null,passive:n[2]?loss[2]/n[2]:null};
    }
    // Każdy kierunek wpływa tylko na stan docelowy. Optymalizacja widzi wyłącznie część treningową.
    const current = await score(fitted);
    let best = await score(fitted,1,true);
    for (const [success,fail] of [['recognize','missRecognition'],['produce','missProduction']]) {
        for (const a of [0,.25,.5,.75,1]) for (const b of [0,.25,.5,.75,1]) {
            const result = await score({...best.matrix,[success]:a,[fail]:b},1,true);
            if (result.train < best.train) best = result;
        }
    }
    // Wspólna skala czterech stabilności początkowych FSRS zachowuje kolejność ocen.
    for (const scale of [.25,.5,.75,1.25,1.5,2]) {
        const result = await score(best.matrix,scale,true);
        if (result.train < best.train) best = result;
    }
    return {split, current, shared:await score(shared), independent:await score(independent),
        candidate:await score(best.matrix,best.scale)};
}

export async function benchmark(db:Db,userId:ObjectId) {
    const rows = await db.collection<Trial>('srs_reviews').find({userId,event:{$in:['answer',null]}} as object,
        {projection:{definitionId:1,lang:1,mode:1,reviewedAt:1,correct:1,rating:1,committed:1,hintLevel:1,practice:1,clientEventId:1}})
        .sort({reviewedAt:1,_id:1}).toArray();
    return calibrate(rows);
}

// Wyniki porównawcze nie modyfikują kart ani parametrów produkcyjnych.
export async function refreshBenchmarks(db:Db) {
    const reports = db.collection('srs_benchmarks');
    for await (const {_id} of db.collection('users').find({memoryModel:dualVersion},{projection:{_id:1}})) {
        const latest = await db.collection('srs_reviews').findOne({userId:_id, committed:true},{sort:{_id:-1},projection:{_id:1}});
        if (!latest || await reports.findOne({_id,version:dualVersion,latest:latest._id})) continue;
        const report = await benchmark(db,_id);
        if (report) await reports.updateOne({_id},{$set:{report,version:dualVersion,latest:latest._id,updatedAt:new Date()}},{upsert:true});
    }
}

export function startBenchmarks(getDb:()=>Promise<Db>) {
    async function run() {
        try { await refreshBenchmarks(await getDb()); }
        catch (e) { console.error('SRS benchmark failed', (e as Error).name); }
        finally { setTimeout(run,86400000).unref(); }
    }
    void run();
}
