import {MongoMemoryServer} from 'mongodb-memory-server';

// Prawdziwy mongod w pamięci (binarka pobierana przy pierwszym uruchomieniu do cache).
let server: MongoMemoryServer;

export async function setup() {
    server = await MongoMemoryServer.create();
    process.env.MONGO_URI = `${server.getUri().replace(/\/$/, '')}/lexidrift_test`;
}

export async function teardown() {
    await server?.stop();
}
