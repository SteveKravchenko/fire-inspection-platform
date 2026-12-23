import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

/** Serves the browser build of the technician app. Every address without a file is a screen of the app. */
const root = join(import.meta.dirname, '../apps/mobile/dist-web');
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
};
const port = Number(process.env.PORT ?? 8181);
createServer((req, res) => {
  let file = join(root, normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname)));
  if (!file.startsWith(root) || !statSync(file, { throwIfNoEntry: false })?.isFile()) file = join(root, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`Technician app: http://localhost:${port}`));
