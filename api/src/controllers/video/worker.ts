import {timingSafeEqual} from 'node:crypto';
import {FastifyReply, FastifyRequest, RouteGenericInterface} from 'fastify';
import {ObjectId} from 'mongodb';
import {config} from '../../config';
import {getDb} from '../../db';
import {S3Adapter} from '../../helpers/storage/s3';

// Trasy dla usługi `video` (Rust): pobranie zlecenia do wyrenderowania i upload gotowego MP4.
// Autoryzacja kluczem VIDEO_GENERATOR_API_KEY. Zlecenia tworzyła dawna aplikacja Vue — dziś kolejka jest pusta.

interface Segment {
    audioUrl: string;
    imageUrl: string;
    text: string;
}

interface VideoDoc {
    segments: Segment[];
    segmentsSha1: string;
    url: string;
    status: 'pending' | 'processing' | 'done';
    updatedAt?: Date;
}

const videos = async () => (await getDb()).collection<VideoDoc>('generated_videos');
const authorized = (req: FastifyRequest<{Headers: {authorization?: string}}>) => {
    const secret = config.VIDEO_GENERATOR_API_KEY;
    const raw = req.headers.authorization;
    if (!secret || typeof raw !== 'string') return false;
    const token = raw.startsWith('Bearer ') ? raw.slice(7).trim() : raw.trim();
    const a = Buffer.from(token);
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
};

// long-polling: zlecenie albo 404 po VIDEO_CONVERTER_LONG_POOLING_SEC (klient pyta od nowa)
export async function videoToGenerate(req: FastifyRequest<{Headers: {authorization?: string}}>, reply: FastifyReply) {
    if (!authorized(req)) return reply.unauthorized();
    const col = await videos();
    const deadline = Date.now() + config.VIDEO_CONVERTER_LONG_POOLING_SEC * 1000;
    while (Date.now() < deadline) {
        const video = await col.findOneAndUpdate(
            {status: {$in: ['pending', 'processing']}},
            {$set: {status: 'processing', updatedAt: new Date()}},
            {sort: {_id: -1}, returnDocument: 'after'},
        );
        if (video) return reply.send({id: video._id.toHexString(), segments: video.segments});
        await new Promise((r) => setTimeout(r, Math.max(0, Math.min(5000, deadline - Date.now()))));
    }
    return reply.code(404).send();
}

interface UploadRoute extends RouteGenericInterface {
    Params: {id: string};
    Headers: {authorization?: string};
    Body: Uint8Array;
}

export async function videoUpload(req: FastifyRequest<UploadRoute>, reply: FastifyReply) {
    if (!authorized(req)) return reply.unauthorized();
    if (!ObjectId.isValid(req.params.id)) return reply.badRequest('Invalid id');
    const col = await videos();
    const video = await col.findOne({_id: new ObjectId(req.params.id)});
    if (!video) return reply.notFound();

    const key = `video/${video.segmentsSha1}.mp4`;
    const s3 = new S3Adapter();
    await s3.set(key, req.body);
    const url = (await s3.get(key))?.location;
    if (!url) return reply.internalServerError();

    await col.updateOne({_id: video._id}, {$set: {url, status: 'done', updatedAt: new Date()}});
    return {id: req.params.id, url, status: 'done'};
}
