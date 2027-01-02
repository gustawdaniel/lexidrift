import { expect, it } from 'vitest';
import { daily, dayText } from './day';
import { fakeLog } from './fixture';
import { type Answer, dayKey } from './log';

const now = new Date(2027, 0, 3, 10).getTime();
const date = dayKey(now);
function fixture(rows: Partial<Answer>[]) {
	const log = fakeLog(6, now, ['es']);
	log.answers = rows.map((r,i) => ({
		...log.answers[0], wi: 0, word: 'su', t: now+i, S: 3, Sa: 1, D: 4, Da: 6,
		stateBefore: 2, ok: false, err: 'form', committed: true, ...r
	}));
	return log;
}

it('counts attempts but compares each word only once, excluding new and practice-only cards', () => {
	const log = fixture([
		{}, { S:1, Sa:2, D:6, Da:5, ok:true }, {committed:false, Sa:9},
		{wi:1, word:'sus', S:2, Sa:6, D:3, Da:2},
		{wi:2, word:'mi', committed:false}, {wi:3, word:'tu', S:null, D:null, stateBefore:0},
		{wi:4, word:'te', Sa:3, Da:4}, {wi:5, lang:'de'}
	]);
	const r = daily(log,date,['es']);
	expect([r.count,r.updates,r.words.length,r.newWords,r.practice]).toEqual([7,5,5,1,1]);
	expect(r.words[0]).toMatchObject({ds:-1,dd:1,attempts:3});
	expect(r.stability.map(b=>b.count)).toEqual([1,1,1]);
	expect(r.difficulty.map(b=>b.median)).toEqual([-1,0,1]);
	expect(r.average).toBeNull();
	expect(dayText(r)).toContain('es su · Review · S 3 → 2 (-1) · D 4 → 5 (+1)');
});

it('gives each earlier local study day equal weight, excludes future answers and infers only matching D', () => {
	const log = fixture([
		{t:new Date(2027,0,1).getTime(),ok:true},
		{t:now-86400000},{t:now-86400000+1},
		{Da:null},{wi:1,Da:null},{t:now+86400000,S:1,D:7},{t:now+86400001,wi:1,S:8,D:9}
	]);
	const r = daily(log,date,['es']);
	expect(r.average).toBe(.5);
	expect(r.breakdown.find(b=>b.label==='Form')?.avg).toBe(.5);
	expect(r.words[0]).toMatchObject({dd:3,inferred:true});
	expect(r.words[1].dd).toBeNull();
	expect(r.count).toBe(2);
	log.truncated = true;
	expect(daily(log,date,['es']).prior).toBe(1);
});

it('separates skill transfer from the scheduling card and never invents old measurements', () => {
	const log = fixture([{skillChanges:{active:[1,3,7,5],passive:[5,5,3,3]}},{wi:1}]);
	expect(daily(log,date,['es'],'active').words.map(w=>w.ds)).toEqual([2,null]);
	expect(daily(log,date,['es'],'passive').words.map(w=>w.dd)).toEqual([0,null]);
	expect(daily(log,date,['de']).count).toBe(0);
});
