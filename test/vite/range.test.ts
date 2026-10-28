import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { parseRangeHeader, rangeMiddleware } from '../../src/vite';

const SIZE = 100_000;
let root: string;
let server: Server;
let base: string;
const bytes = new Uint8Array(SIZE).map((_, i) => i % 251);

beforeAll(async () => {
	root = mkdtempSync(join(tmpdir(), 'scrubreel-range-'));
	const dir = join(root, 'public', 'reels');
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'demo.reel'), bytes);
	writeFileSync(join(dir, 'other.txt'), 'nope');
	const middleware = rangeMiddleware({
		root,
		dirs: ['public'],
		prefix: '/reels/',
		extensions: ['.reel'],
		throttleKbps: 0,
		throttleFile: null
	});
	server = createServer((req, res) =>
		middleware(req, res, () => {
			res.statusCode = 404;
			res.end('fallthrough');
		})
	);
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
	await new Promise<void>((resolve) => server.close(() => resolve()));
	rmSync(root, { recursive: true, force: true });
});

describe('parseRangeHeader', () => {
	it('reads suffix, open-ended and bounded forms', () => {
		expect(parseRangeHeader('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
		expect(parseRangeHeader('bytes=-500', 100)).toEqual({ start: 0, end: 99 });
		expect(parseRangeHeader('bytes=40-', 100)).toEqual({ start: 40, end: 99 });
		expect(parseRangeHeader('bytes=40-49', 100)).toEqual({ start: 40, end: 49 });
		expect(parseRangeHeader('bytes=40-4000', 100)).toEqual({ start: 40, end: 99 });
	});

	it('rejects the unsatisfiable and ignores the malformed', () => {
		expect(parseRangeHeader('bytes=100-', 100)).toBe('unsatisfiable');
		expect(parseRangeHeader('bytes=60-40', 100)).toBe('unsatisfiable');
		expect(parseRangeHeader('bytes=-', 100)).toBeNull();
		expect(parseRangeHeader(undefined, 100)).toBeNull();
		expect(parseRangeHeader('items=1-2', 100)).toBeNull();
	});
});

describe('rangeMiddleware', () => {
	it('answers a suffix range with the END of the file', async () => {
		const res = await fetch(`${base}/reels/demo.reel?v=abc`, { headers: { Range: 'bytes=-16' } });
		expect(res.status).toBe(206);
		expect(res.headers.get('content-range')).toBe(`bytes ${SIZE - 16}-${SIZE - 1}/${SIZE}`);
		expect(res.headers.get('accept-ranges')).toBe('bytes');
		expect(res.headers.get('content-type')).toBe('application/octet-stream');
		const body = new Uint8Array(await res.arrayBuffer());
		expect(body).toEqual(bytes.subarray(SIZE - 16));
	});

	it('answers bounded and open-ended ranges', async () => {
		const bounded = await fetch(`${base}/reels/demo.reel`, { headers: { Range: 'bytes=10-19' } });
		expect(bounded.status).toBe(206);
		expect(bounded.headers.get('content-length')).toBe('10');
		expect(new Uint8Array(await bounded.arrayBuffer())).toEqual(bytes.subarray(10, 20));

		const open = await fetch(`${base}/reels/demo.reel`, { headers: { Range: 'bytes=99990-' } });
		expect(open.status).toBe(206);
		expect(new Uint8Array(await open.arrayBuffer())).toEqual(bytes.subarray(99990));
	});

	it('serves the whole file without a Range, and 416 for an impossible one', async () => {
		const whole = await fetch(`${base}/reels/demo.reel`);
		expect(whole.status).toBe(200);
		expect(whole.headers.get('content-length')).toBe(String(SIZE));
		expect((await whole.arrayBuffer()).byteLength).toBe(SIZE);

		const bad = await fetch(`${base}/reels/demo.reel`, { headers: { Range: `bytes=${SIZE}-` } });
		expect(bad.status).toBe(416);
		expect(bad.headers.get('content-range')).toBe(`bytes */${SIZE}`);
	});

	it('leaves other paths and extensions to the next handler', async () => {
		expect((await fetch(`${base}/reels/other.txt`)).status).toBe(404);
		expect((await fetch(`${base}/elsewhere/demo.reel`)).status).toBe(404);
		expect((await fetch(`${base}/reels/missing.reel`)).status).toBe(404);
	});
});
