import { writeFile } from 'node:fs/promises';
import { createApp, openApi } from '../src/app';
import { loadConfig } from '../src/config';

const app = await createApp(loadConfig());
await writeFile(process.argv[2] ?? 'openapi.json', JSON.stringify(openApi(app), null, 2));
await app.close();
