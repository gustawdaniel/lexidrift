import {MongoClient, Db} from 'mongodb';
import {config} from './config';

let client: MongoClient;
let db: Db;

function getDbName(): string {
    const url = new URL(config.MONGO_URI);
    return url.pathname.replace(/^\//, '');
}

export async function getDb(): Promise<Db> {
    if (db) return db;
    if (!client) {
        client = new MongoClient(config.MONGO_URI);
        await client.connect();
        console.log('✅ Connected to MongoDB');
    }
    db = client.db(getDbName());
    return db;
}

export async function closeDb(): Promise<void> {
    if (client) {
        await client.close();
        console.log('✅ MongoDB connection closed');
    }
}
