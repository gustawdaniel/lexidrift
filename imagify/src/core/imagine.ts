import {StorageAdapter} from "../ports/storage.port";
import {ImageResponse} from "../ports/io.port";
import Together from "together-ai";
import {config} from "./config";
import {Key} from "./helpers/storage/key";
import {LoggerAdapter} from "../ports/logger.port";

// Stare modele czytane z cache S3, żeby wcześniej wygenerowane obrazki nie generowały się ponownie.
const LEGACY_MODELS = [
    "black-forest-labs/FLUX.2-dev",
    "black-forest-labs/FLUX.1-schnell",
] as const;

export type ImageGenerator = (prompt: string, model: string) => Promise<string | undefined>;

function getErrorMessage(e: unknown): string {
    if (e instanceof Error) {
        return e.message;
    } else if (typeof e === "string") {
        return e;
    } else {
        return "Unknown error";
    }
}

async function generateWithTogether(prompt: string, model: string): Promise<string | undefined> {
    const client = new Together({apiKey: config.together.apiKey});
    // together-ai 1.x: images.generate; przy response_format 'base64' dane mają b64_json
    const response = await client.images.generate({
        prompt,
        model,
        width: 1024,
        height: 768,
        response_format: 'base64' as const,
    });
    return response.data[0]?.b64_json;
}

export async function imaginePicture(unStyledPrompt: string, style: string, options: {
    storage: StorageAdapter
    logger: LoggerAdapter
    generate?: ImageGenerator
}): Promise<ImageResponse> {
    const startTime = Date.now();
    const prompt = `${unStyledPrompt}${style ? `${style} style` : ""}`;
    const primaryModel = config.together.model;
    const fallbackModel = config.together.fallbackModel;

    // Kolejność szukania w cache S3: bieżący model → fallback → starsze wycofane modele
    const cacheModels = [...new Set([primaryModel, fallbackModel, ...LEGACY_MODELS].filter(Boolean))];
    for (const cacheModel of cacheModels) {
        const cacheKey = Key.compose(cacheModel, prompt);
        const exists = await options.storage.get(cacheKey);
        if (exists) {
            options.logger.logCacheHit('imagify.s3', 'imagify.s3', cacheKey, Date.now() - startTime);
            return {success: true, image: exists.location};
        }
    }

    const generate = options.generate ?? generateWithTogether;
    const candidateModels = [...new Set([primaryModel, fallbackModel].filter(Boolean))];

    let base64String: string | undefined;
    let usedModel = primaryModel;
    let lastError = "No base64 image returned";

    for (const model of candidateModels) {
        try {
            const b64 = await generate(prompt, model);
            if (b64) {
                base64String = b64;
                usedModel = model;
                break;
            }
            lastError = `${model}: No base64 image returned`;
        } catch (e: unknown) {
            lastError = `${model}: ${getErrorMessage(e)}`;
        }
    }

    if (!base64String) {
        return {success: false, error: lastError};
    }

    const key = Key.compose(usedModel, prompt);
    const buffer = Buffer.from(base64String, 'base64');
    const savedImage = await options.storage.set(key, buffer);

    options.logger.logAction(key, 'imagify', 'dev', Date.now() - startTime);

    return {
        success: true,
        image: savedImage.location,
    };
}
