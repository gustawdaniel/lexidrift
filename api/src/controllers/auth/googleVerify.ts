import {FastifyReply, FastifyRequest, RouteGenericInterface} from 'fastify';
import {OAuth2Client} from 'google-auth-library';
import {getDb} from '../../db';
import {tokenizeUser} from '../../helpers/tokenize';
import {config} from '../../config';

export interface GoogleVerifyRouteGeneric extends RouteGenericInterface {
    Body: {credential: string};
}

interface UserDoc {
    email: string;
    fullName: string;
    avatar: string;
    roles: string[];
    language: string;
    defaultLanguageToLearn: string;
    createdAt: Date;
    updatedAt: Date;
}

const client = new OAuth2Client({clientId: config.GOOGLE_CLIENT_ID, clientSecret: config.GOOGLE_CLIENT_SECRET});

// Logowanie przez Google Sign-In: weryfikacja tokenu Google → użytkownik w `users` (tworzony przy pierwszym logowaniu) → nasz JWT.
// Nie logujemy tokenu ani payloadu (zawierają e-mail).
export const googleVerify = async (req: FastifyRequest<GoogleVerifyRouteGeneric>, reply: FastifyReply) => {
    const credential = req.body?.credential;
    if (typeof credential !== 'string' || !credential) return reply.badRequest('Missing credential');

    const ticket = await client.verifyIdToken({idToken: credential, audience: config.GOOGLE_CLIENT_ID}).catch(() => null);
    const payload = ticket?.getPayload();
    if (!payload?.email || payload.email_verified !== true) return reply.unauthorized('Invalid or unverified Google credential');

    const users = (await getDb()).collection<UserDoc>('users');
    const now = new Date();
    // te same domyślne wartości, które ustawiała wcześniej Prisma
    const user = await users.findOneAndUpdate(
        {email: payload.email},
        {
            $set: {avatar: payload.picture ?? '', updatedAt: now},
            $setOnInsert: {email: payload.email, fullName: payload.name ?? '', roles: [], language: 'en', defaultLanguageToLearn: 'es', createdAt: now},
        },
        {upsert: true, returnDocument: 'after'},
    );
    if (!user) return reply.internalServerError();

    const id = user._id.toHexString();
    return reply.send({
        user: {
            id, email: user.email, avatar: user.avatar, fullName: user.fullName, roles: user.roles,
            language: user.language, defaultLanguageToLearn: user.defaultLanguageToLearn, createdAt: user.createdAt,
        },
        token: tokenizeUser({id, email: user.email, roles: user.roles ?? []}),
    });
};
