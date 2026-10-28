// The site in production: serves the build in dist/. `npm start` builds and runs it.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { gzipSync } from 'node:zlib';

const root = join(import.meta.dirname, 'dist');
const port = Number(process.env.PORT) || 5450;

const types = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json',
	'.svg': 'image/svg+xml',
	'.jpg': 'image/jpeg',
	'.png': 'image/png',
	'.webp': 'image/webp',
	'.woff2': 'font/woff2'
};

// Images and fonts are compressed already; everything else is worth gzipping.
const compressed = (type) => /^(image|font)\//.test(type) && type !== 'image/svg+xml';

createServer(async (req, res) => {
	const { pathname } = new URL(req.url, 'http://localhost');
	const path = normalize(decodeURIComponent(pathname));
	const file = join(root, path.endsWith('/') ? `${path}index.html` : path);

	let body;

	try {
		body = await readFile(file);
	} catch {
		res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
		return;
	}

	const type = types[extname(file)] ?? 'application/octet-stream';
	const headers = {
		'Content-Type': type,
		'Cache-Control': type.startsWith('text/html') ? 'no-cache' : 'public, max-age=3600'
	};

	if (!compressed(type) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
		body = gzipSync(body);
		headers['Content-Encoding'] = 'gzip';
		headers.Vary = 'Accept-Encoding';
	}

	headers['Content-Length'] = body.length;
	res.writeHead(200, headers).end(body);
}).listen(port, () => console.log(`http://localhost:${port}/`));
