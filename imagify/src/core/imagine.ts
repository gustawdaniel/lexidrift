import {StorageAdapter} from "../ports/storage.port";
import {ImageResponse} from "../ports/io.port";
import Together from "together-ai";
import {config} from "./config";
import {Key} from "./helpers/storage/key";
import {LoggerAdapter} from "../ports/logger.port";

const LEGACY_MODEL = "black-forest-labs/FLUX.1-schnell";

function getErrorMessage(e: unknown): string {
    if (e instanceof Error) {
        return e.message;
    } else if (typeof e === "string") {
        return e;
    } else {
        return "Unknown error";
    }
}

export async function imaginePicture(unStyledPrompt: string, style: string, options: {
    storage: StorageAdapter
    logger: LoggerAdapter
}): Promise<ImageResponse> {
    const startTime = Date.now();
    const prompt = `${unStyledPrompt}${style ? `${style} style` : ""}`;
    const model = config.together.model;

    // Najpierw obecny model, potem obrazki wygenerowane wcześniej starym modelem.
    for (const cacheModel of [model, LEGACY_MODEL]) {
        const cacheKey = Key.compose(cacheModel, prompt);
        const exists = await options.storage.get(cacheKey);
        if (exists) {
            options.logger.logCacheHit('imagify.s3', 'imagify.s3', cacheKey, Date.now() - startTime);
            return {success: true, image: exists.location};
        }
    }

    const key = Key.compose(model, prompt);

    const client = new Together({apiKey: config.together.apiKey});

    let base64String: string | undefined;
    try {
        // together-ai 1.x: images.generate; przy response_format 'base64' dane mają b64_json
        const response = await client.images.generate({
            prompt,
            model,
            width: 1024,
            height: 768,
            response_format: 'base64' as const,
        });
        base64String = response.data[0]?.b64_json;
    } catch (e: unknown) {
        return {success: false, error: getErrorMessage(e)}
    }

    if (!base64String) {
        return {success: false, error: "No base64 image returned"};
    }
    const buffer = Buffer.from(base64String, 'base64');  // Decode Base64 to Buffer


    // const url = response.data[0].url;
    // if (!url) {
    //     return {success: false, error: "No image URL returned"};
    // }

    const savedImage = await options.storage.set(key, buffer);

    options.logger.logAction(key, 'imagify', 'dev', Date.now() - startTime);

    return {
        success: true,
        image: savedImage.location,
    }
}