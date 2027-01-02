import {challenge, resource, scope} from './oauth';
// Serwer MCP (Model Context Protocol — Streamable HTTP, JSON-RPC 2.0) dla LexiDrift: POST /mcp
// Autoryzacja osobistym tokenem API (`Authorization: Bearer ld_...`, hashowanym SHA-256 w `api_tokens`)
// lub standardowym JWT użytkownika. Udostępnia narzędzia (tools) i prompty coachingowe (prompts)
// do podpięcia bezpośrednio pod Claude, ChatGPT, Cursor, Antigravity itd.
import {createHash, randomBytes} from 'node:crypto';
import type {FastifyReply, FastifyRequest} from 'fastify';
import {ObjectId, type Db} from 'mongodb';
import {coachingTools, lesson, submit} from './coaching';
import {feedbackTool, submitFeedback} from './feedback';
import {getDb} from '../db';
import {verifyToken} from '../fastify';
import type {QueueDoc, QueueLang} from './readest';
import {QUEUE_LANGS} from './readest';
import type {CardDoc} from './srs';
import type {SongDoc, UserSongDoc} from './songs';
import {buildLearningDiagnostic, renderTutorPrompt, type TutorFocus} from './tutor';
import {lexifyDefine} from './define';

export interface ApiTokenDoc {
    _id?: ObjectId;
    userId: ObjectId;
    name: string;
    prefix: string;       // np. "ld_a1b2c3d4" — do rozpoznania na liście bez trzymania sekretu
    tokenHash: string;    // SHA-256(rawToken)
    createdAt: Date;
    lastUsedAt?: Date | null;
}

let tokenIndexReady = false;

export async function ensureApiTokenIndexes(db: Db) {
    if (tokenIndexReady) return;
    const col = db.collection<ApiTokenDoc>('api_tokens');
    await col.createIndex({tokenHash: 1}, {unique: true});
    await col.createIndex({userId: 1, createdAt: -1});
    tokenIndexReady = true;
}

export function hashApiToken(raw: string): string {
    return createHash('sha256').update(raw).digest('hex');
}

export async function createApiToken(db: Db, userId: ObjectId, name: string): Promise<{token: string; doc: ApiTokenDoc}> {
    await ensureApiTokenIndexes(db);
    const raw = `ld_${randomBytes(24).toString('base64url')}`;
    const doc: ApiTokenDoc = {
        userId,
        name: name.trim().slice(0, 60) || 'MCP client',
        prefix: raw.slice(0, 11),
        tokenHash: hashApiToken(raw),
        createdAt: new Date(),
        lastUsedAt: null,
    };
    const res = await db.collection<ApiTokenDoc>('api_tokens').insertOne(doc);
    return {token: raw, doc: {...doc, _id: res.insertedId}};
}

interface Caller {uid: ObjectId; client: string}

// Rozwiązuje `Authorization: Bearer <ld_... | jwt>` na użytkownika i nazwę klienta (token osobisty albo OAuth)
async function authenticateMcp(db: Db, req: FastifyRequest): Promise<Caller | null> {
    const auth = req.headers.authorization;
    if (typeof auth !== 'string' || !auth.trim()) return null;
    const raw = auth.replace(/^Bearer\s+/i, '').trim();
    if (!raw) return null;

    if (raw.startsWith('ld_')) {
        await ensureApiTokenIndexes(db);
        const col = db.collection<ApiTokenDoc>('api_tokens');
        const hit = await col.findOne({
            tokenHash: hashApiToken(raw),
            $or: [{clientId: {$exists: false}}, {resource, scope, accessUntil: {$gt: new Date()}}],
        });
        if (!hit) return null;
        void col.updateOne({_id: hit._id}, {$set: {lastUsedAt: new Date()}}).catch(() => {});
        return {uid: hit.userId, client: hit.name};
    }

    try {
        const user = verifyToken(raw);
        return ObjectId.isValid(user.id) ? {uid: new ObjectId(user.id), client: 'app session'} : null;
    } catch {
        return null;
    }
}


const coaching = 'Use get_lesson_context and get_recent_mistakes before the lesson. Ask one short question at a time using familiar vocabulary. Explain corrections in the learner’s preferred language, including literal vs idiomatic meaning and modal particles. Accept valid alternatives. After an answer use submit_observations for demonstrated words only. Never infer failure from omission. When a card was ambiguous or LexiDrift rejected a valid answer, use submit_card_feedback with the reviewId from get_recent_mistakes.';
const MCP_TOOLS = [
    ...coachingTools,
    feedbackTool,
    {
        name: 'get_learning_summary',
        description: 'Get an overview of the user’s LexiDrift learning progress: languages, explainVia settings, card counts, mature/leeches, retention, accuracy, study minutes, and estimated vocabulary size.',
        inputSchema: {
            type: 'object',
            properties: {
                langs: {type: 'array', items: {type: 'string', enum: ['en', 'de', 'es', 'pl', 'ru']}, description: 'Optional list of languages to filter by. Omit for all learning languages.'},
                days: {type: 'integer', minimum: 1, maximum: 365, description: 'Lookback window in days (default 30).'},
            },
        },
    },
    {
        name: 'get_problem_words',
        description: 'Get the user’s hardest, most time-consuming words AND most frequent confusion pairs (expected word vs what the user actually typed). Ideal for diagnosing missing grammar rules or word confusions.',
        inputSchema: {
            type: 'object',
            properties: {
                langs: {type: 'array', items: {type: 'string', enum: ['en', 'de', 'es', 'pl', 'ru']}, description: 'Optional language filter.'},
                days: {type: 'integer', minimum: 1, maximum: 365, description: 'Lookback window in days (default 30).'},
                limit: {type: 'integer', minimum: 5, maximum: 40, description: 'Max problem words to return (default 18).'},
            },
        },
    },
    {
        name: 'get_recent_mistakes',
        description: 'Get recent wrong review answers with exact expected vs typed text, the prompt and translation shown, exercise mode (chunk, cloze, produce, recognize) and the reviewId needed by submit_card_feedback.',
        inputSchema: {
            type: 'object',
            properties: {
                langs: {type: 'array', items: {type: 'string', enum: ['en', 'de', 'es', 'pl', 'ru']}},
                limit: {type: 'integer', minimum: 1, maximum: 40, description: 'Max mistakes to return (default 20).'},
            },
        },
    },
    {
        name: 'get_tutor_prompt',
        description: 'Generate a complete, structured coaching brief & prompt ready to guide a personalized grammar or vocabulary tutoring session based on real LexiDrift mistakes.',
        inputSchema: {
            type: 'object',
            properties: {
                langs: {type: 'array', items: {type: 'string', enum: ['en', 'de', 'es', 'pl', 'ru']}},
                focus: {type: 'string', enum: ['grammar', 'vocab', 'full'], description: 'Session focus (default: grammar).'},
                promptLang: {type: 'string', enum: ['pl', 'en'], description: 'Language of the generated prompt (defaults to user native language).'},
                days: {type: 'integer', minimum: 1, maximum: 365},
            },
        },
    },
    {
        name: 'get_queue_and_songs',
        description: 'List pending words in the user’s reading/song learning queue and saved YouTube songs with coverage stats and sample unknown words.',
        inputSchema: {
            type: 'object',
            properties: {
                langs: {type: 'array', items: {type: 'string', enum: ['en', 'de', 'es', 'pl', 'ru']}},
            },
        },
    },
    {
        name: 'add_word_to_queue',
        description: 'Add a word to the user’s LexiDrift FSRS learning queue so it appears in their next study session.',
        inputSchema: {
            type: 'object',
            required: ['lang', 'word'],
            properties: {
                lang: {type: 'string', enum: ['en', 'de', 'es', 'pl', 'ru']},
                word: {type: 'string', minLength: 1, maxLength: 80, description: 'Dictionary form (lemma) of the word.'},
                contextSentence: {type: 'string', maxLength: 500, description: 'Optional example sentence from the coaching session.'},
            },
        },
    },
] as const;

const MCP_PROMPTS = [
    {
        name: 'lexidrift_tutor_session',
        description: 'Start a personalized grammar & vocabulary coaching session grounded in the user’s real LexiDrift mistakes and confusion pairs.',
        arguments: [
            {name: 'lang', description: 'Optional comma-separated language codes (e.g. "de" or "de,es"). Omit for all learning languages.', required: false},
            {name: 'focus', description: 'Focus: "grammar" (default), "vocab", or "full".', required: false},
        ],
    },
] as const;

async function callTool(db: Db, {uid, client}: Caller, name: string, args: Record<string, unknown>): Promise<{text: string; isError?: boolean}> {
    if (name === 'get_lesson_context') return {text:JSON.stringify(await lesson(db, uid, args))};
    if (name === 'submit_card_feedback') return {text:JSON.stringify(await submitFeedback(db, uid, client, args))};
    if (name === 'submit_observations') return {text:JSON.stringify(await submit(db, uid, args))};
    const langsArg = Array.isArray(args.langs) ? args.langs.map(String) : undefined;
    const days = typeof args.days === 'number' ? args.days : 30;
    const limit = typeof args.limit === 'number' ? args.limit : 18;

    if (name === 'get_learning_summary') {
        const d = await buildLearningDiagnostic(db, uid, {langs: langsArg, days, limit: 10});
        return {
            text: JSON.stringify({
                generatedAt: d.generatedAt,
                nativeLanguage: d.nativeLanguage,
                learningLanguages: d.learningLanguages,
                selectedLangs: d.selectedLangs,
                days: d.days,
                totals: d.totals,
                perLang: d.perLang,
            }, null, 2),
        };
    }

    if (name === 'get_problem_words') {
        const d = await buildLearningDiagnostic(db, uid, {langs: langsArg, days, limit});
        return {
            text: JSON.stringify({
                selectedLangs: d.selectedLangs,
                days: d.days,
                confusionPairs: d.confusionPairs,
                problemWords: d.problemWords,
            }, null, 2),
        };
    }

    if (name === 'get_recent_mistakes') {
        const d = await buildLearningDiagnostic(db, uid, {langs: langsArg, days: 60, limit});
        return {text: JSON.stringify({selectedLangs: d.selectedLangs, mistakes: d.recentMistakes.slice(0, Math.min(40, limit))}, null, 2)};
    }

    if (name === 'get_tutor_prompt') {
        const focus = (args.focus === 'vocab' || args.focus === 'full' ? args.focus : 'grammar') as TutorFocus;
        const promptLang = args.promptLang === 'pl' || args.promptLang === 'en' ? args.promptLang : undefined;
        const d = await buildLearningDiagnostic(db, uid, {langs: langsArg, days, limit: 20});
        return {text: renderTutorPrompt(d, {focus, promptLang})};
    }

    if (name === 'get_queue_and_songs') {
        const filterLangs = langsArg?.filter((l): l is QueueLang => QUEUE_LANGS.has(l as QueueLang));
        const qFilter: Record<string, unknown> = {userId: uid, status: 'pending'};
        if (filterLangs?.length) qFilter.lang = {$in: filterLangs};
        const queue = await db.collection<QueueDoc>('user_queue').find(qFilter).sort({addedAt: 1}).limit(50).toArray();

        const sFilter: Record<string, unknown> = {userId: uid};
        if (filterLangs?.length) sFilter.lang = {$in: filterLangs};
        const userSongs = await db.collection<UserSongDoc>('user_songs').find(sFilter).sort({addedAt: -1}).limit(15).toArray();
        const songDocs = new Map(
            (await db.collection<SongDoc>('songs').find({_id: {$in: userSongs.map((u) => u.songId)}}).toArray())
                .map((s) => [s._id!.toHexString(), s]),
        );

        return {
            text: JSON.stringify({
                pendingQueue: queue.map((q) => ({lang: q.lang, word: q.word, source: q.source, bookTitle: q.bookTitle ?? null, contextSentence: q.contextSentence ?? null})),
                songs: userSongs.flatMap((us) => {
                    const s = songDocs.get(us.songId.toHexString());
                    if (!s) return [];
                    const known = new Set((us.knownWords ?? []).map((w) => w.toLowerCase()));
                    const unknownSample = s.vocab.filter((v) => !known.has(v.word.toLowerCase())).slice(0, 15).map((v) => `${v.word} (${v.translation})`);
                    return [{lang: s.lang, artist: s.artist, title: s.title, totalVocab: s.vocab.length, sampleUnknown: unknownSample}];
                }),
            }, null, 2),
        };
    }

    if (name === 'add_word_to_queue') {
        const lang = String(args.lang ?? '').toLowerCase() as QueueLang;
        const rawWord = String(args.word ?? '').trim();
        const contextSentence = typeof args.contextSentence === 'string' ? args.contextSentence.trim().slice(0, 500) : undefined;
        if (!QUEUE_LANGS.has(lang) || !rawWord || rawWord.length > 80) {
            return {text: 'Invalid lang or word', isError: true};
        }
        const exact = await db.collection('words').findOne({lang, word: rawWord}, {projection: {_id: 0, word: 1}});
        const word = exact?.word ? String(exact.word) : (lang === 'en' && rawWord.toLowerCase() === 'i' ? 'I' : rawWord);
        const existingCard = await db.collection<CardDoc>('srs_cards').findOne({userId: uid, lang, word}, {projection: {_id: 1}});
        if (existingCard) {
            return {text: `"${word}" (${lang}) is already in the user's SRS cards.`};
        }
        const now = new Date();
        await db.collection<QueueDoc>('user_queue').updateOne(
            {userId: uid, lang, word},
            {
                $setOnInsert: {userId: uid, lang, word, source: 'manual', addedAt: now},
                $set: {status: 'pending', updatedAt: now, ...(contextSentence ? {contextSentence} : {})},
                $unset: {dismissedAt: ''},
            },
            {upsert: true},
        );
        void db.collection('definitions').findOne({lang, style: 'wordup', word}, {projection: {_id: 1}})
            .then((exists) => (exists ? null : lexifyDefine(word, lang)))
            .catch(() => {});
        return {text: `Added "${word}" (${lang}) to the user's LexiDrift learning queue.`};
    }

    return {text: `Unknown tool: ${name}`, isError: true};
}

interface JsonRpcReq {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown>;
}

async function handleRpc(db: Db, caller: Caller, rpc: JsonRpcReq): Promise<Record<string, unknown> | null> {
    const {uid} = caller;
    const id = rpc.id ?? null;
    const isNotification = rpc.id === undefined;
    const ok = (result: unknown) => (isNotification ? null : {jsonrpc: '2.0', id, result});
    const err = (code: number, message: string) => (isNotification ? null : {jsonrpc: '2.0', id, error: {code, message}});

    const method = rpc.method;
    const params = (rpc.params ?? {}) as Record<string, unknown>;

    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
        return null;
    }
    if (method === 'ping') {
        return ok({});
    }
    if (method === 'initialize') {
        const clientVer = typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
        return ok({
            protocolVersion: clientVer,
            capabilities: {tools: {listChanged: false}, prompts: {listChanged: false}},
            serverInfo: {name: 'lexidrift', version: '1.0.0'},
            instructions: coaching + ' LexiDrift personal language-learning MCP server. Use get_problem_words or get_tutor_prompt to inspect the user’s real mistakes and confusion pairs, then run focused interactive grammar/vocabulary coaching.',
        });
    }
    if (method === 'tools/list') {
        return ok({tools: MCP_TOOLS.map(tool => ({
            ...tool,
            annotations: {readOnlyHint: tool.name.startsWith('get_'), destructiveHint: false, openWorldHint: false},
            securitySchemes: [{type: 'oauth2', scopes: [scope]}],
        }))});
    }
    if (method === 'tools/call') {
        const toolName = String(params.name ?? '');
        const toolArgs = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
        try {
            const res = await callTool(db, caller, toolName, toolArgs);
            return ok({content: [{type: 'text', text: res.text}], ...(res.isError ? {isError: true} : {})});
        } catch (e) {
            return ok({content: [{type: 'text', text: `Error: ${(e as Error).message}`}], isError: true});
        }
    }
    if (method === 'prompts/list') {
        return ok({prompts: MCP_PROMPTS});
    }
    if (method === 'prompts/get') {
        const promptName = String(params.name ?? '');
        if (promptName !== 'lexidrift_tutor_session') return err(-32602, `Unknown prompt: ${promptName}`);
        const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
        const langStr = typeof args.lang === 'string' ? args.lang : '';
        const langs = langStr ? langStr.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
        const focus = (args.focus === 'vocab' || args.focus === 'full' ? args.focus : 'grammar') as TutorFocus;
        const diag = await buildLearningDiagnostic(db, uid, {langs, days: 30, limit: 20});
        const text = renderTutorPrompt(diag, {focus}) + '\n' + coaching;
        return ok({
            description: 'Personalized LexiDrift grammar & vocabulary coaching session',
            messages: [{role: 'user', content: {type: 'text', text}}],
        });
    }
    return err(-32601, `Method not found: ${method}`);
}

export async function mcpPostHandler(req: FastifyRequest, reply: FastifyReply) {
    const db = await getDb();
    const caller = await authenticateMcp(db, req);
    if (!caller) {
        return reply.header('WWW-Authenticate', challenge).code(401).send({
            jsonrpc: '2.0',
            id: null,
            error: {code: -32001, message: 'Unauthorized: provide Authorization: Bearer <ld_... token or JWT>'},
        });
    }

    const body = req.body;
    if (Array.isArray(body)) {
        if (body.length > 10) {
            return reply.code(400).send({jsonrpc: '2.0', id: null, error: {code: -32600, message: 'Batch limit exceeded (max 10 requests)'}});
        }
        const responses: unknown[] = [];
        for (const item of body) {
            const r = await handleRpc(db, caller, item as JsonRpcReq);
            if (r) responses.push(r);
        }
        if (!responses.length) return reply.code(202).send();
        return reply.code(200).header('Content-Type', 'application/json').send(responses);
    }
    if (!body || typeof body !== 'object') {
        return reply.code(400).send({jsonrpc: '2.0', id: null, error: {code: -32600, message: 'Invalid JSON-RPC request'}});
    }
    const res = await handleRpc(db, caller, body as JsonRpcReq);
    if (!res) return reply.code(202).send();
    return reply.code(200).header('Content-Type', 'application/json').send(res);
}

export async function mcpGetHandler(req: FastifyRequest, reply: FastifyReply) {
    if (!req.headers.authorization) return reply.header('WWW-Authenticate', challenge).code(401).send({error: 'Unauthorized'});
    return reply.header('WWW-Authenticate', challenge).code(405).header('Allow', 'POST, OPTIONS').send({error: 'Stateless Streamable HTTP MCP server: use POST /mcp'});
}
