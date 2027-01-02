import {registerOAuth} from './v2/oauth';
import {FastifyInstance, FastifyPluginOptions} from 'fastify';

import {version} from './controllers/app/version';
import {googleVerify} from './controllers/auth/googleVerify';
import {videoToGenerate, videoUpload} from './controllers/video/worker';
import {registerV2} from './v2/routes';
import {mcpGetHandler, mcpPostHandler} from './v2/mcp';

// bez adnotacji RouteShorthandOptions: od Fastify 5.12 wymusza domyślne generyki i psuje typy handlerów
const PUBLIC = {config: {isProtected: false}};

// API v1 dawnej aplikacji Vue zostało usunięte 2026-12-06 (jest w historii gita).
// Zostały: logowanie, trasy usługi `video`, MCP (/mcp) i całe /v2 (app.lexidrift.com).
export function router(server: FastifyInstance, _options: FastifyPluginOptions, next: () => void) {
    server.get('/', PUBLIC, version);
    server.post('/google-verify', PUBLIC, googleVerify);

    // usługa video (klucz VIDEO_GENERATOR_API_KEY, nie JWT)
    server.get('/video/to-generate', PUBLIC, videoToGenerate);
    server.put('/video/upload/:id', {...PUBLIC, bodyLimit: 100 * 1048576}, videoUpload);

    // serwer MCP (Streamable HTTP JSON-RPC 2.0, własna autoryzacja Bearer ld_... lub JWT)
    server.post('/mcp', PUBLIC, mcpPostHandler);
    server.get('/mcp', PUBLIC, mcpGetHandler);

    registerOAuth(server);
    registerV2(server);
    next();
}
