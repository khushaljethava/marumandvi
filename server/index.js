import { mkdirSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { openDb } from './db.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dbFile = process.env.DB_FILE || path.join(root, 'data', 'game.db');
mkdirSync(path.dirname(dbFile), { recursive: true });

const db = openDb(dbFile);
const port = Number(process.env.PORT) || 3000;
const server = http.createServer(createApp({ db, root }));
server.listen(port, () => console.log(`People of Mandvi → http://localhost:${port}  (db: ${path.relative(root, dbFile)})`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => { db.close(); process.exit(0); }));
