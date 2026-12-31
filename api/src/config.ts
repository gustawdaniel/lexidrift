import { z } from 'zod';

export const serverVariables = z.object({
    MONGO_URI: z.string(),
    JWT_SECRET: z.string(),
    GOOGLE_CLIENT_ID: z.string(),
    GOOGLE_CLIENT_SECRET: z.string(),

    VIDEO_GENERATOR_API_KEY: z.string(),
    VIDEO_CONVERTER_LONG_POOLING_SEC: z.coerce.number().default(25),

    NODE_ENV: z
        .enum(['development', 'production', 'test', 'e2e'])
        .default('development'),

    PORT: z.coerce.number().int().default(4747),

    S3_ACCESS_KEY_ID: z.string(),
    S3_SECRET_ACCESS_KEY: z.string(),
    S3_REGION: z.string().default('fra1'),
    S3_ENDPOINT_URL: z.string().default('fra1.digitaloceanspaces.com'),
    S3_BUCKET_NAME: z.string(),
    S3_DIR: z.string(),

    // v2 (app.lexidrift.com): ćwiczenia i ocena odpowiedzi przez AI
    OPENAI_API_KEY: z.string().default(''),
    AI_MODEL: z.string().default('gpt-4o-mini'),
    // mocniejszy model do kontroli gramatyki ćwiczeń i oceny odpowiedzi w lukach (mini myli np. der/den)
    CHECK_MODEL: z.string().default('gpt-4o'),
    TRANSCRIBE_MODEL: z.string().default('gpt-4o-mini-transcribe'),
    // odcinki do słuchania: opowieść, tłumaczenia i pytania (gpt-4o pisał za krótko i mylił znaczenia, np. Droge → droga)
    STORY_MODEL: z.string().default('gpt-5.4'),
    TTS_MODEL: z.string().default('gpt-4o-mini-tts'),
    LEXIFY_URL: z.string().default('https://lexify.lexidrift.com'),
    VOCALIZE_URL: z.string().default('https://vocalize.lexidrift.com'),
    // token usługowy dla wywołań API → lexify/vocalize (ten sam SERVICE_TOKEN w ich .env)
    SERVICE_TOKEN: z.string().default(''),
    // Web Push (wieczorne przypomnienie); bez kluczy przypomnienia są wyłączone
    VAPID_PUBLIC_KEY: z.string().default(''),
    VAPID_PRIVATE_KEY: z.string().default(''),
    VAPID_SUBJECT: z.string().default('https://lexidrift.com'),
    // Integracja z self-hosted Readest (https://readest.lexidrift.com); puste = wyłączone
    READEST_URL: z.string().default(''),
    READEST_SERVICE_ROLE_KEY: z.string().default(''),
});

export const config = serverVariables.parse(process.env);
