import fastify, {
    FastifyInstance, FastifyPluginOptions,
    FastifyReply,
    FastifyRequest, RouteShorthandOptions,
} from 'fastify';
import {config} from "./config";
import {reportFastifyErrors} from "./sentry";
import cors from '@fastify/cors';
import fastifySensible from '@fastify/sensible';
import {FastifyRouteConfig} from "fastify/types/route";
import jwt from 'jsonwebtoken';
import {router} from "./router";

interface TokenPayload {
    sub: string,
    email: string,
    iss: string,
    role: string[],
    exp: number
    iat: number,
}

interface UserProjection {
    id: string
}

declare module 'fastify' {
    interface FastifyRequest {
        user: UserProjection | null;
    }
}

export function verifyToken(token: string):  UserProjection {
    const payload = jwt.verify(token, config.JWT_SECRET, {algorithms: ['HS256'], issuer: 'api.lexidrift.com'}) as TokenPayload;

    return {
        id: payload.sub,
    }
}

function isProtected(config: FastifyRouteConfig): boolean {
    return (
        Boolean('isProtected' in config && config.isProtected)
    );
}

function getErrorMessage(error: unknown): string {
    if(error instanceof Error) {
        return error.message;
    }
    return 'Unknown error';
}


export function getFastifyInstance(): FastifyInstance {
    // Logi JSON (Pino) na produkcji i w dev — Vector na serwerze zbiera stdout Dockera i pcha do VictoriaLogs.
    // Redagujemy nagłówki autoryzacji i ciasteczka, żeby JWT nigdy nie trafił do logów.
    const app = fastify({
        logger: config.NODE_ENV === 'test' || config.NODE_ENV === 'e2e'
            ? false
            : {
                level: process.env.LOG_LEVEL ?? 'info',
                redact: ['req.headers.authorization', 'req.headers.cookie'],
            },
        trustProxy: true,
        bodyLimit: 2 * 1048576,
    });

    reportFastifyErrors(app);
    // @fastify/cors ≥10 domyślnie dopuszcza tylko GET, HEAD, POST — PUT/PATCH/DELETE muszą być podane jawnie
    app.register(cors, {methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']});
    app.register(fastifySensible);

    app.addContentTypeParser(
        ['video/mp4'],
        { parseAs: 'buffer' },
        (req, body, done) => {
            done(null, body)
        },
    )

    app.addHook(
        'onRequest',
        async (
            request: FastifyRequest<{ Headers: { authorization?: string } }>,
            reply: FastifyReply,
        ) => {
            // If the route is not private we ignore this hook
            if (isProtected(request.routeOptions.config)) {
                const authHeader = request.headers.authorization;
                if (typeof authHeader !== 'string') {
                    reply.unauthorized('No Authorization header');
                    return;
                }
                const token: string = String(authHeader)
                    .replace(/^Bearer\s+/, '')
                    .trim();
                if (!token) {
                    reply.unauthorized('Token is empty');
                    return;
                }

                try {
                    request.user = verifyToken(token);
                } catch (error) {
                    return reply.unauthorized(getErrorMessage(error));
                }
            }
        },
    );

    app.register(router);

    return app;
}