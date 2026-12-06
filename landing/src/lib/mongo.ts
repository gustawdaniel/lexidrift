import { MongoClient } from "mongodb";
import type { Language } from "./types.ts";
import { config } from "./config.ts";

const uri = config.mongo.uri;
const dbName = config.mongo.dbName;
const collectionName = "words";
const client = new MongoClient(uri);

interface Word {
    word: string;
    count: number;
    rank: number;
    lang: Language;
}

const WORDS_LIMIT = 20000;

// jedno połączenie na cały build: Astro 7 generuje strony języków równolegle,
// a zamykanie klienta po każdym zapytaniu przerywało kursory innych języków ("cursor not found")
let connected: Promise<MongoClient> | null = null;

export async function getWords(filter: { lang: Language }): Promise<Word[]> {
    connected ??= client.connect();
    const database = (await connected).db(dbName);
    return database.collection(collectionName).find<Word>(filter, {projection: {_id: 0, word: 1, count: 1, rank: 1, lang: 1}}).sort({rank: 1}).limit(WORDS_LIMIT).toArray();
}
