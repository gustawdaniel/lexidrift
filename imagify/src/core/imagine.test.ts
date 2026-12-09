import {beforeAll, describe, expect, it, vi} from 'vitest';
import type {LoggerAdapter} from '../ports/logger.port';
import type {StorageAdapter} from '../ports/storage.port';
import {Key} from './helpers/storage/key';

let imaginePicture: typeof import('./imagine').imaginePicture;

beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = 'test-secret';
    ({imaginePicture} = await import('./imagine'));
});

function mockLogger(): LoggerAdapter {
    return {
        logAction: vi.fn(),
        logCacheHit: vi.fn(),
        logError: vi.fn(),
        logProblem: vi.fn(),
    };
}

describe('imaginePicture', () => {
    it('serves legacy FLUX.2-dev cached images from S3 without calling the generator', async () => {
        const prompt = 'A wooden bridge in rain';
        const legacyKey = Key.compose('black-forest-labs/FLUX.2-dev', `${prompt}realistic style`);
        const storage: StorageAdapter = {
            get: vi.fn(async (key: string) => (key === legacyKey ? {location: 'https://cdn.example/old.jpg'} : undefined)),
            set: vi.fn(),
        };
        const generate = vi.fn();

        const res = await imaginePicture(prompt, 'realistic', {storage, logger: mockLogger(), generate});
        expect(res).toEqual({success: true, image: 'https://cdn.example/old.jpg'});
        expect(generate).not.toHaveBeenCalled();
        expect(storage.set).not.toHaveBeenCalled();
    });

    it('falls back to secondary model when primary model fails (e.g. 403 or retired)', async () => {
        const storage: StorageAdapter = {
            get: vi.fn(async () => undefined),
            set: vi.fn(async (key: string) => ({location: `https://cdn.example/${key}`})),
        };
        const generate = vi.fn(async (_prompt: string, model: string) => {
            if (model === 'RunDiffusion/Juggernaut-pro-flux') throw new Error('403 blocked');
            return Buffer.from('fake-jpg').toString('base64');
        });

        const res = await imaginePicture('A red apple', 'realistic', {storage, logger: mockLogger(), generate});
        expect(res.success).toBe(true);
        expect(generate).toHaveBeenCalledTimes(2);
        expect(generate.mock.calls[0][1]).toBe('RunDiffusion/Juggernaut-pro-flux');
        expect(generate.mock.calls[1][1]).toBe('Qwen/Qwen-Image');
        expect(storage.set).toHaveBeenCalledWith(expect.stringContaining('Qwen/Qwen-Image/'), expect.any(Buffer));
    });

    it('returns an informative error when all candidate models fail', async () => {
        const storage: StorageAdapter = {get: vi.fn(async () => undefined), set: vi.fn()};
        const generate = vi.fn(async () => {
            throw new Error('503 unavailable');
        });

        const res = await imaginePicture('A red apple', 'realistic', {storage, logger: mockLogger(), generate});
        expect(res.success).toBe(false);
        if (!res.success) expect(res.error).toContain('503 unavailable');
    });
});
