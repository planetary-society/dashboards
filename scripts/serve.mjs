/**
 * Serve docs/ on this computer, to review a page before it is published.
 *
 *   npm run serve              http://localhost:8000/
 *   npm run serve -- 8080      another port
 *
 * Development only: GitHub Pages serves the site. It listens on this computer
 * alone, and tells the browser to keep nothing, so a reload shows every edit.
 */

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DOCS = resolve(dirname(fileURLToPath(import.meta.url)), '../docs');
const PORT = Number(process.argv[2] ?? 8000);

const TYPES = {
    '.css': 'text/css; charset=utf-8',
    '.csv': 'text/csv; charset=utf-8',
    '.geojson': 'application/geo+json; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.ico': 'image/x-icon',
    '.jpg': 'image/jpeg',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.txt': 'text/plain; charset=utf-8',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
    '.xml': 'application/xml; charset=utf-8'
};

const server = createServer(async (request, response) => {
    const send = (status, headers, body) => response.writeHead(status, { 'Cache-Control': 'no-store', ...headers }).end(body);
    try {
        const { pathname, search } = new URL(request.url, 'http://localhost');
        let file = normalize(join(DOCS, decodeURIComponent(pathname)));
        if (file !== DOCS && !file.startsWith(DOCS + sep)) return send(403, {}, 'Forbidden');

        if ((await stat(file)).isDirectory()) {
            // As GitHub Pages does, so a page's relative links resolve
            if (!pathname.endsWith('/')) return send(301, { Location: `${pathname}/${search}` });
            file = join(file, 'index.html');
        }
        const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream';
        return send(200, { 'Content-Type': type }, await readFile(file));
    } catch (error) {
        const missing = ['ENOENT', 'ENOTDIR'].includes(error.code);
        return send(missing ? 404 : 500, { 'Content-Type': 'text/plain' }, missing ? 'Not found' : String(error));
    }
});

server.on('error', error => {
    console.error(error.code === 'EADDRINUSE'
        ? `Port ${PORT} is in use. Try another: npm run serve -- ${PORT + 1}`
        : error);
    process.exitCode = 1;
});
server.listen(PORT, 'localhost', () => {
    console.log(`Serving docs/ at http://localhost:${PORT}/ (Ctrl+C to stop)`);
});
