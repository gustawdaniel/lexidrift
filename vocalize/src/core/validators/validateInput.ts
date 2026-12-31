import { languages } from "../lib/languages";

export function validateInput(lang: string, text: string): string | undefined {
    if (typeof lang !== 'string' || languages.find((l) => l === lang) === undefined) {
        return `Language not supported, get one of: ${
            languages.join(", ")
        }.`;
    }

    if (typeof text !== 'string' || !text.trim()) {
        return `Text is required.`;
    }

    if (text.length > 1000 || Buffer.byteLength(text, 'utf8') > 600) {
        return `Text too long, max 600 UTF-8 bytes.`;
    }
}
