import {it, expect} from 'vitest';
import {ObjectId} from 'mongodb';
import {makeIndex} from './dictionary';

it('finds unseen forms by rank, translation and synonym without crossing ambiguous senses', () => {
    const ir = {_id: new ObjectId(), lang: 'es', word: 'ir', rank: 5, translation: {pl: 'iść', de: 'gehen'}};
    const vaya = {...ir, _id: new ObjectId(), word: 'vaya', translation: {pl: 'iść, wow', de: 'gehen, wow'}};
    const index = makeIndex(['gehen', 'wow', 'gehenlassen'].map((word,i) => ({word, lang:'de', rank:i+1})).concat(
        [{word:'andar', lang:'es', rank:20}]), [ir,vaya], [{definitionId: ir._id, nativeLang: 'en', opposite: [],
        similar: [{word:'andar', meaning:'walk', difference:'on foot', example:'andar', translation:'walk'}]}]);
    expect(index.search('isc',['de'],0).matches.map(w => w.word)).toEqual(['gehen']);
    expect(index.search('iść',['es'],0).matches.map(w => w.word)).toEqual(['ir','andar','vaya']);
    expect(index.search('geh',['de'],0).matches.map(w => w.rank)).toEqual([1,3]);
});
