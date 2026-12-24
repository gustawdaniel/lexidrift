
describe('case duplicates', () => {
    // Jedna niemiecka lista dla wszystkich testów (wordList trzyma ją 10 minut w pamięci).
    // "Es" opisane jako rzeczownik to typowy błąd gpt-4o — i tak jest tym samym słowem co "es".
    const DE = [
        {word: 'es', rank: 1, pos: ['personal pronoun']},
        {word: 'Es', rank: 2, pos: ['noun']},
        {word: 'sie', rank: 3, pos: ['pronoun']},
        {word: 'Sie', rank: 4, pos: ['pronoun']},
        {word: 'essen', rank: 5, pos: ['verb']},
        {word: 'Essen', rank: 6, pos: ['noun']},
        {word: 'und', rank: 7, pos: ['conjunction']},
    ];
    // polska lista: inne języki bez zmian (oba "tak" z listy, jak dotąd)
    const PL = [{word: 'tak', rank: 1, pos: ['particle']}, {word: 'Tak', rank: 2, pos: ['particle']}, {word: 'dom', rank: 3, pos: ['noun']}];

    let de: Map<string, ObjectId>;
    let pl: Map<string, ObjectId>;
    const seed = async (lang: string, words: typeof DE) => {
        await db.collection('words').insertMany(words.map((w) => ({word: w.word, lang, rank: w.rank})));
        const ids = new Map<string, ObjectId>();
        for (const w of words) {
            const {insertedId} = await db.collection('definitions').insertOne({
                word: w.word, lang, style: 'wordup', rank: w.rank, translation: {en: `${w.word} (en)`}, definition: {en: `meaning of ${w.word}`},
                examples: w.pos.map((part_of_speech) => ({part_of_speech, image_prompt: '', [lang]: `${w.word} hier.`, en: `${w.word} here.`})),
            });
            ids.set(w.word, insertedId);
        }
        return ids;
    };
    beforeEach(async () => {
        de = await seed('de', DE);
        pl = await seed('pl', PL);
    });

    const learner = (lang: string) => seedUser(db, {defaultLanguageToLearn: lang, learningLanguages: [lang], newPerDay: 20});
    const card = (userId: ObjectId, lang: string, ids: Map<string, ObjectId>, word: string, extra: Record<string, unknown> = {}) => ({
        userId, definitionId: ids.get(word)!, lang, word, rank: (lang === 'de' ? DE : PL).find((w) => w.word === word)!.rank,
        state: 2, stability: 3, difficulty: 5, scheduled_days: 3, learning_steps: 0, reps: 2, lapses: 0,
        last_review: new Date(Date.now() - 86_400_000), due: new Date(Date.now() + 30 * 86_400_000), createdAt: new Date(Date.now() - 86_400_000), updatedAt: new Date(),
        ...extra,
    });
    const queue = (userId: ObjectId, lang: string, ...words: string[]) => db.collection('user_queue').insertMany(words.map((word, i) => ({
        userId, lang, word, source: 'manual', status: 'pending', addedAt: new Date(Date.now() - 60_000 + i),
    })));
    const session = async (auth: object, query = '') => {
        const res = await (await testApp()).inject({method: 'GET', url: `/v2/session?limit=20${query}`, headers: auth as Record<string, string>});
        expect(res.statusCode).toBe(200);
        return res.json().items.filter((i: {kind: string}) => i.kind === 'new').map((i: {definition: {word: string}}) => i.definition.word).sort() as string[];
    };
    const sorted = (...words: string[]) => [...words].sort();

    it('both spellings new in one session: only the more frequent one, sie/Sie and essen/Essen both', async () => {
        const {auth} = await learner('de');
        expect(await session(auth)).toEqual(sorted('es', 'sie', 'Sie', 'essen', 'Essen', 'und'));
    });

    it('es already a card: no Es', async () => {
        const {id, auth} = await learner('de');
        await db.collection('srs_cards').insertOne(card(id, 'de', de, 'es'));
        expect(await session(auth)).toEqual(sorted('sie', 'Sie', 'essen', 'Essen', 'und'));
    });

    it('es only in the queue on the device (exclude): no Es; excluded ids of other languages do not count', async () => {
        const {auth} = await learner('de');
        expect(await session(auth, `&exclude=${de.get('es')}`)).toEqual(sorted('sie', 'Sie', 'essen', 'Essen', 'und'));
        // polskie "tak" w kolejce nie blokuje niczego po niemiecku
        const {insertedId} = await db.collection('definitions').insertOne({word: 'Es', lang: 'pl', style: 'wordup', rank: 9, translation: {}, definition: {}, examples: [{part_of_speech: 'pronoun'}]});
        expect(await session(auth, `&exclude=${insertedId}`)).toEqual(sorted('es', 'sie', 'Sie', 'essen', 'Essen', 'und'));
    });

    it('from user_queue: Es is not served after es, Sie after sie and Essen after essen are', async () => {
        const {id, auth} = await learner('de');
        await db.collection('srs_cards').insertMany([card(id, 'de', de, 'es'), card(id, 'de', de, 'sie'), card(id, 'de', de, 'essen')]);
        await queue(id, 'de', 'Es', 'Sie', 'Essen');
        expect(await session(auth)).toEqual(sorted('Sie', 'Essen', 'und'));
    });

    it('a queued Es comes first and the model does not add es; queued essen does not block Essen', async () => {
        const {id, auth} = await learner('de');
        await queue(id, 'de', 'Es', 'essen');
        expect(await session(auth)).toEqual(sorted('Es', 'sie', 'Sie', 'essen', 'Essen', 'und'));
    });

    it('another language is unaffected', async () => {
        const fresh = await learner('pl');
        expect(await session(fresh.auth)).toEqual(sorted('tak', 'Tak', 'dom'));
        // jak dotąd: z kolejki nie wchodzi słowo, które małymi literami już jest kartą
        await resetDb();
        pl = await seed('pl', PL);
        const {id, auth} = await learner('pl');
        await db.collection('srs_cards').insertOne(card(id, 'pl', pl, 'dom'));
        await queue(id, 'pl', 'Dom');
        expect(await session(auth)).toEqual(sorted('tak', 'Tak'));
    });

    describe('merge-case-duplicate-cards script', () => {
        const review = (userId: ObjectId, ids: Map<string, ObjectId>, word: string, lang = 'de', extra: Record<string, unknown> = {}) => ({
            userId, definitionId: ids.get(word)!, lang, word, mode: 'recognize', event: 'answer', correct: true, hintLevel: 0, reviewedAt: new Date(), ...extra,
        });
        // uczeń z Es (lepsza karta) i es, plus pary, które mają zostać, plus inny uczeń i inny język
        const scenario = async () => {
            const a = new ObjectId(), b = new ObjectId();
            await db.collection('srs_cards').insertMany([
                card(a, 'de', de, 'Es', {stability: 20, reps: 6}),
                card(a, 'de', de, 'es', {state: 1, stability: 1, reps: 1}),
                card(a, 'de', de, 'sie'), card(a, 'de', de, 'Sie'),
                card(a, 'de', de, 'essen'), card(a, 'de', de, 'Essen'),
                card(b, 'de', de, 'sie'), card(b, 'de', de, 'und'),
                card(a, 'pl', pl, 'tak'), card(a, 'pl', pl, 'Tak'),
            ]);
            await db.collection('srs_reviews').insertMany([
                review(a, de, 'es'), review(a, de, 'es', 'de', {mergedFrom: {definitionId: de.get('ES') ?? new ObjectId(), word: 'ES'}}),
                review(a, de, 'Es'), review(a, de, 'sie'), review(a, pl, 'tak', 'pl'), review(b, de, 'sie'),
            ]);
            return {a, b};
        };
        const snapshot = async () => Promise.all(['srs_cards', 'srs_reviews', 'srs_cards_archive', 'definitions', 'words', 'user_queue', 'ai_exercises']
            .map((c) => db.collection(c).find().sort({_id: 1}).toArray()));
        // przerwanie: wskazana operacja na wskazanej kolekcji rzuca wyjątek
        const interrupted = (collection: string, method: string): Db => new Proxy(db, {
            get: (target, prop) => prop !== 'collection' ? Reflect.get(target, prop) : (name: string) => {
                const coll = target.collection(name);
                return name !== collection ? coll : new Proxy(coll, {
                    get: (c, p) => p === method ? () => Promise.reject(new Error('interrupted')) : Reflect.get(c, p).bind?.(c) ?? Reflect.get(c, p),
                });
            },
        });
        const expectMerged = async (a: ObjectId) => {
            const de_ = await db.collection('srs_cards').find({userId: a, lang: 'de'}).toArray();
            expect(de_.map((c) => c.word).sort()).toEqual(sorted('Es', 'sie', 'Sie', 'essen', 'Essen'));
            // lepsza karta bez zmian, mimo że to forma wielką literą
            expect(de_.find((c) => c.word === 'Es')).toMatchObject({definitionId: de.get('Es'), stability: 20, reps: 6});
            const moved = await db.collection('srs_reviews').find({userId: a, definitionId: de.get('Es')}).toArray();
            expect(moved).toHaveLength(3);
            expect(moved.filter((r) => r.mergedFrom).map((r) => r.mergedFrom.word).sort()).toEqual(['ES', 'es']);
            expect(moved.every((r) => r.word === 'Es')).toBe(true);
            expect(await db.collection('srs_reviews').countDocuments({definitionId: de.get('es')})).toBe(0);
            const archived = await db.collection('srs_cards_archive').find().toArray();
            expect(archived).toHaveLength(1);
            expect(archived[0]).toMatchObject({word: 'es', userId: a, definitionId: de.get('es'), stability: 1, mergedIntoDefinitionId: de.get('Es')});
            expect(archived[0].mergedInto).toEqual(de_.find((c) => c.word === 'Es')!._id);
            expect(archived[0].archivedAt).toBeInstanceOf(Date);
        };

        it('dry run lists the merges and writes nothing', async () => {
            const {a} = await scenario();
            const before = await snapshot();
            const backup = vi.fn();
            const summary = await mergeCaseDuplicateCards(db, {apply: false, backup});
            expect(summary.merges).toEqual([expect.objectContaining({userId: String(a), keep: 'Es', merge: 'es'})]);
            expect(backup).not.toHaveBeenCalled();
            expect(await snapshot()).toEqual(before);
        });

        it('--apply keeps the better card, moves reviews, archives the original; a second run changes nothing', async () => {
            const {a, b} = await scenario();
            const otherBefore = await db.collection('srs_cards').find({$or: [{userId: b}, {lang: 'pl'}]}).sort({_id: 1}).toArray();
            const defsBefore = await db.collection('definitions').find().sort({_id: 1}).toArray();
            const backup = vi.fn();
            const summary = await mergeCaseDuplicateCards(db, {apply: true, backup});
            expect(summary).toMatchObject({archived: 1, movedReviews: 2, deleted: 1});
            expect(backup).toHaveBeenCalledTimes(1);
            const saved = backup.mock.calls[0][0];
            expect(saved.cards.map((c: {word: string}) => c.word).sort()).toEqual(['Es', 'es']);
            expect(saved.reviews).toHaveLength(2);
            await expectMerged(a);
            expect(await db.collection('srs_cards').find({$or: [{userId: b}, {lang: 'pl'}]}).sort({_id: 1}).toArray()).toEqual(otherBefore);
            expect(await db.collection('definitions').find().sort({_id: 1}).toArray()).toEqual(defsBefore);

            const after = await snapshot();
            const again = await mergeCaseDuplicateCards(db, {apply: true, backup});
            expect(again.merges).toEqual([]);
            expect(backup).toHaveBeenCalledTimes(1);
            expect(await snapshot()).toEqual(after);
        });

        it.each([
            ['after the backup, before archiving', 'srs_cards_archive', 'replaceOne'],
            ['after archiving, before moving reviews', 'srs_reviews', 'updateMany'],
            ['after moving reviews, before deleting the card', 'srs_cards', 'deleteOne'],
        ])('an interruption %s loses nothing and a rerun finishes the job', async (_when, collection, method) => {
            const {a} = await scenario();
            await expect(mergeCaseDuplicateCards(interrupted(collection, method), {apply: true, backup: () => {}})).rejects.toThrow('interrupted');
            expect(await db.collection('srs_cards').countDocuments({userId: a, word: 'es'})).toBe(1); // karta znika dopiero na końcu
            await mergeCaseDuplicateCards(db, {apply: true, backup: () => {}});
            await expectMerged(a);
        });
    });
});
