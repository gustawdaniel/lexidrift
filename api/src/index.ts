import './sentry';
import {startBenchmarks} from './v2/calibration';
import {getFastifyInstance} from './fastify';
import {getDb} from './db';
import {startReminderLoop} from './v2/reminders';
import {startReadestLoop} from './v2/readest';
import {startListenLoop} from './v2/listen';
import {startEpisodeLoop} from './v2/episodes';
import {startAuditLoop} from './v2/audit';
import {knownWord} from './v2/routes';
import {lexifyDefine} from './v2/define';
import { config } from './config';

const app = getFastifyInstance();

app.listen(
    { port: config.PORT, host: '0.0.0.0' },
    (err: Error | null, host: string) => {
        if (err) {
            throw err;
        }
        console.info(`server listening on ${host}`);
        startReminderLoop(getDb);
        startBenchmarks(getDb);
        startReadestLoop(getDb, lexifyDefine);
        startListenLoop(getDb);
        startEpisodeLoop(getDb);
        startAuditLoop(getDb, knownWord);
    },
);