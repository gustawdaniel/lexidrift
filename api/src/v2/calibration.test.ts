import {expect, it} from 'vitest';
import {calibrate, diagnostics} from './calibration';
import {verifiedTopic} from './writing';

const row = (day:number) => ({
    lang:'de',definitionId:'a',mode:'chunk',correct:true,reviewedAt:new Date(day*86400000),
    rating:3,committed:true,forecast:{model:'dual-v1',active:.6,passive:.9},timeTakenMs:1500,
});

it('uses the saved prediction for the tested skill, excluding tutoring, retries and practice', () => {
    const sample = [row(0), row(1), row(1.01), {...row(2),practice:true}, {...row(3),clientEventId:'mcp:test'},
        {...row(4),mode:'recognize',hintLevel:1}, {...row(5),committed:false}];
    expect(diagnostics(sample)).toEqual([
        {lang:'de',skill:'active',n:1,expected:.6,actual:1,ms:1500},
        {lang:'de',skill:'passive',n:1,expected:.9,actual:0,ms:1500},
    ]);
});

it('does not fit on later outcomes or invent results for missing skills', async () => {
    expect(await calibrate([row(0)])).toBeNull();
    const rows = Array.from({length:11},(_,i)=>row(i));
    const a = await calibrate(rows);
    const b = await calibrate([...rows.slice(0,-1),{...row(10),correct:false,rating:1}]);
    expect(a?.current.n).toEqual([8,2,0]);
    expect(a?.candidate.passive).toBeNull();
    expect(b?.candidate).toMatchObject({matrix:a?.candidate.matrix,scale:a?.candidate.scale,train:a?.candidate.train});
    expect(a?.candidate.active).not.toBe(b?.candidate.active);
});

it('rejects a topic when the private example needs unfamiliar words or misses the target', () => {
    const check = (example:string) => verifiedTopic({topic:'Describe your home.',example},['mi','casa','es','bonita'],['casa']);
    expect(check('Mi casa es bonita.')).toBeTruthy();
    expect(check('Mi casa es grande.')).toBeNull();
    expect(check('Es bonita.')).toBeNull();
});
