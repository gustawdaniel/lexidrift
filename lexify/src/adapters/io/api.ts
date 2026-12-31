import {reportFastifyErrors} from "../../sentry";
import {
    AnswerCorrectness,
    AnswerCorrectnessResponse,
    CheckAnswerCorrectnessSelector,
    CheckCorrectnessSelector,
    CorrectnessResponse,
    DefinitionResponse,
    DefinitionSelector,
    InputAdapter
} from '../../ports/io.port';
import {lexify} from '../../core/lexify';
import {FastifyRequest, FastifyReply} from 'fastify';
import {DefinitionAdapter} from "../../ports/definition.port";
import {LLMAdapter} from "../../ports/llm.port";
import {LoggerAdapter} from "../../ports/logger.port";
import {WordAdapter} from "../../ports/word.port";
import {checkCorrectness} from "../../core/checkCorrectness";
import {checkAnswerCorrectness} from "../../core/checkAnswerCorrectness";
import cors from '@fastify/cors'
import Fastify from 'fastify'
import {authenticate, installGuard, limitsFromEnv} from './guard';

const VALID_LANGS = new Set(['en', 'de', 'es', 'pl', 'ru']);
const VALID_STYLES = new Set(['wordup']);
const cleanWord = (v: unknown): string | null =>
    typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= 80 ? v.trim() : null;
const cleanLang = (v: unknown): string | null =>
    typeof v === 'string' && VALID_LANGS.has(v) ? v : null;
const cleanStyle = (v: unknown): string | null =>
    typeof v === 'string' && VALID_STYLES.has(v) ? v : null;

function getMessage(error: any): string {
    if (error instanceof Error) {
        return error.message;
    }
    return String(error) ?? 'Unknown error';
}

export class ApiAdapter implements InputAdapter {
    private readonly definitionStorage: DefinitionAdapter;
    private readonly wordStorage: WordAdapter;
    private readonly llmClient: LLMAdapter;
    private readonly logger: LoggerAdapter;

    constructor(options: {
        definitionStorage: DefinitionAdapter,
        wordStorage: WordAdapter,
        llmClient: LLMAdapter, logger: LoggerAdapter
    }) {
        this.definitionStorage = options.definitionStorage;
        this.wordStorage = options.wordStorage;
        this.llmClient = options.llmClient;
        this.logger = options.logger;
    }

    async defineWord(request: DefinitionSelector): Promise<DefinitionResponse> {
        const startTime = Date.now();

        try {
            const definition = await lexify(request.word, request.lang, request.style, {
                wordStorage: this.wordStorage,
                definitionStorage: this.definitionStorage,
                llmClient: this.llmClient,
                logger: this.logger,
            });
            return {success: true, definition};
        } catch (error) {
            const message = getMessage(error);
            this.logger.logError(request.word, {message, status: 400}, request.word, Date.now() - startTime);
            return {success: false, error: message};
        }
    }

    async checkWordCorrectness(request: CheckCorrectnessSelector): Promise<CorrectnessResponse> {
        try {
            const correct = await checkCorrectness(request.word, request.lang, {
                wordStorage: this.wordStorage,
                llmClient: this.llmClient,
                logger: this.logger,
            });

            return {success: true, correctness: correct};
        } catch (error) {
            return {success: false, error: getMessage(error)};
        }
    }

    async checkIfMyAnswerWasCorrect(request: CheckAnswerCorrectnessSelector): Promise<AnswerCorrectnessResponse> {
        try {
            const correct: AnswerCorrectness = await checkAnswerCorrectness(request, {
                definitionStorage: this.definitionStorage,
                llmClient: this.llmClient,
                logger: this.logger,
            });

            console.log('api.correct', correct);

            return {success: true, correctness: correct};
        } catch (error) {
            console.log('api.correct.error', error);

            return {success: false, error: getMessage(error)};
        }
    }

    async startServer(port: number) {
        // trustProxy: za Caddy prawdziwe IP klienta jest w X-Forwarded-For
        const fastify = Fastify({logger: true, trustProxy: true});
        reportFastifyErrors(fastify);
        await fastify.register(cors, {});

        // Każde wywołanie może kosztować zapytanie do gpt-4o: tylko zalogowani (JWT z api.lexidrift.com)
        // albo serwer z tokenem usługowym; limity per użytkownik i per IP.
        installGuard(fastify, ['/define', '/check', '/check-if-my-answer-was-correct'], {
            jwtSecret: process.env.JWT_SECRET ?? '',
            serviceToken: process.env.SERVICE_TOKEN || undefined,
            issuer: 'api.lexidrift.com',
            perUser: limitsFromEnv('LEXIFY_LIMIT_USER', [{max: 20, windowMs: 60_000}, {max: 300, windowMs: 86_400_000}]),
            perIp: limitsFromEnv('LEXIFY_LIMIT_IP', [{max: 40, windowMs: 60_000}, {max: 600, windowMs: 86_400_000}]),
        });

        // Define the /define route with types
        fastify.post('/define', async (req: FastifyRequest<{ Body: DefinitionSelector }>, reply: FastifyReply) => {
            const b = (req.body ?? {}) as Record<string, unknown>;
            const word = cleanWord(b.word);
            const lang = cleanLang(b.lang);
            const style = cleanStyle(b.style ?? 'wordup');
            if (!word || !lang || !style) {
                return reply.status(400).send({success: false, error: 'Invalid word, lang or style'});
            }
            const response = await this.defineWord({word, lang, style});
            reply.status(response.success ? 200 : 400).send(response);
        });

        fastify.post('/check', async (req: FastifyRequest<{ Body: CheckCorrectnessSelector }>, reply: FastifyReply) => {
            const b = (req.body ?? {}) as Record<string, unknown>;
            const word = cleanWord(b.word);
            const lang = cleanLang(b.lang);
            if (!word || !lang) {
                return reply.status(400).send({success: false, error: 'Invalid word or lang'});
            }
            const response = await this.checkWordCorrectness({word, lang});
            reply.status(response.success ? 200 : 400).send(response);
        });

        fastify.post('/check-if-my-answer-was-correct', async (req: FastifyRequest<{ Body: CheckAnswerCorrectnessSelector }>, reply: FastifyReply) => {
            // Mutuje wspólną kolekcję definitions — wyłącznie dla wywołań serwer→serwer z X-Service-Token
            const principal = authenticate(req.headers, {
                jwtSecret: process.env.JWT_SECRET ?? '',
                serviceToken: process.env.SERVICE_TOKEN || undefined,
                issuer: 'api.lexidrift.com',
            }, Math.floor(Date.now() / 1000));
            if (principal?.kind !== 'service') {
                return reply.status(403).send({success: false, error: 'Forbidden: service token required'});
            }
            const b = (req.body ?? {}) as Record<string, unknown>;
            const question = cleanWord(b.question);
            const questionLang = cleanLang(b.questionLang);
            const answer = cleanWord(b.answer);
            const answerLang = cleanLang(b.answerLang);
            if (!question || !questionLang || !answer || !answerLang) {
                return reply.status(400).send({success: false, error: 'Invalid question/answer payload'});
            }
            const response = await this.checkIfMyAnswerWasCorrect({question, questionLang, answer, answerLang});
            reply.status(response.success ? 200 : 400).send(response);
        });

        fastify.get('/', async (_req: FastifyRequest, reply: FastifyReply) => {
            reply.status(200).send('Lexify API 0.0.3');
        });

        // Start the Fastify server
        fastify.listen({host: '0.0.0.0', port}, (err: Error| null, address: string) => {
            if (err) {
                fastify.log.error(err);
                process.exit(1);
            }
            fastify.log.info(`API server running at ${address}`);
        });
    }
}

export async function startApiServer(options: {
    wordStorage: WordAdapter,
    definitionStorage: DefinitionAdapter,
    llmClient: LLMAdapter,
    logger: LoggerAdapter
}) {
    const adapter = new ApiAdapter(options);
    adapter.startServer(3000);
}