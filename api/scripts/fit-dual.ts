import {MongoClient, ObjectId} from 'mongodb';
import {benchmark} from '../src/v2/calibration';

async function main() {
    if (!process.env.CALIBRATE_USER) throw new Error('CALIBRATE_USER');
    const client = new MongoClient(process.env.PROD_MONGO_URI!);
    try {
        const report = await benchmark(client.db('lexi_drift'),new ObjectId(process.env.CALIBRATE_USER));
        console.log(JSON.stringify(report,null,2));
    } finally {await client.close();}
}
main().catch(e=>{console.error(e.name,e.code);process.exitCode=1;});
