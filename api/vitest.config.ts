import {defineConfig} from 'vitest/config';
import webpush from 'web-push';

// Zmienne dla config.ts (parsowane przy imporcie). MONGO_URI nadpisuje test/setup.ts (MongoDB w pamięci).
process.env.MONGO_URI = 'mongodb://127.0.0.1:1/lexidrift_test';
process.env.JWT_SECRET = 'test';
process.env.GOOGLE_CLIENT_ID = 'test';
process.env.GOOGLE_CLIENT_SECRET = 'test';
process.env.S3_DIR = 'test';
process.env.S3_BUCKET_NAME = 'test';
process.env.S3_SECRET_ACCESS_KEY = 'test';
process.env.S3_ACCESS_KEY_ID = 'test';
process.env.VIDEO_GENERATOR_API_KEY = 'video-test-key';
process.env.VIDEO_CONVERTER_LONG_POOLING_SEC = '1';
process.env.SERVICE_TOKEN = 'service-test-token';
// żadnych prawdziwych wywołań AI ani lexify w testach
process.env.OPENAI_API_KEY = '';
process.env.LEXIFY_URL = 'http://127.0.0.1:9';
process.env.SENTRY_DSN = '';
// świeże klucze VAPID na każde uruchomienie (bez kluczy w repo); samo wysyłanie jest mockowane w testach
const vapid = webpush.generateVAPIDKeys();
process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
process.env.VAPID_PRIVATE_KEY = vapid.privateKey;

export default defineConfig({
    test: {
        globalSetup: 'test/setup.ts',
        fileParallelism: false,
        testTimeout: 20_000,
        hookTimeout: 120_000,
    },
});
