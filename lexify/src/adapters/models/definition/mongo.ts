import {DefinitionAdapter, DefinitionRecord, DefinitionSelector} from "../../../ports/definition.port";
import {getDb} from "../../db/mongo";

export async function initDefinitionMongoStorage(): Promise<DefinitionAdapter> {
    const db = await getDb();
    const collection = db.collection<DefinitionRecord>("definitions");

    return {
        save: async (request: DefinitionRecord): Promise<void> => {
            await collection.insertOne(request);
        },
        find: async (request: DefinitionSelector): Promise<DefinitionRecord | null> => {
            return await collection.findOne({word: String(request.word), lang: String(request.lang)});
        },
        addTranslation: async (selector: DefinitionSelector, translation: DefinitionRecord): Promise<void> => {
            const safeSelector = {word: String(selector.word), lang: String(selector.lang)};
            const safeLang = String(translation.lang).replace(/[^a-z]/gi, '');
            const safeWord = String(translation.word).trim().slice(0, 80);
            if (!safeLang || !safeWord) return;
            const existingRecords = await collection.find(safeSelector).toArray();
            if (existingRecords.length === 0) {
                return;
            }

            for (const existingRecord of existingRecords) {
                const existingTranslations = (existingRecord.translation?.[safeLang] || '').split(/[,\/]/).filter(Boolean);

                if (!existingTranslations.includes(safeWord)) {
                    const updatedTranslation = [...existingTranslations, safeWord].join('/');
                    await collection.updateOne(
                        { _id: existingRecord._id },
                        { $set: { ['translation.' + safeLang]: updatedTranslation } }
                    );
                }
            }
        }
    };
}

//