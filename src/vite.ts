import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { HtmlTagDescriptor, Plugin } from 'vite';
import type { HandoffStartOptions } from './handoff-options';

export interface RangePluginOptions {
	/** Only requests under this URL prefix are answered. Default '/'. */
	prefix?: string;
	/** Extensions to handle. Default ['.reel']. */
	extensions?: string[];
	/**
	 * Directories to look in under `vite dev`, absolute or relative to the project root. The full
	 * URL path, `prefix` and any Vite `base` included, is resolved under each, so under a `base`
	 * other than '/' the default finds nothing. Default: the config's `publicDir`.
	 */
	dirs?: string[];
	/** Directories under `vite preview`. Default: `build.outDir`, then `dirs`. */
	previewDirs?: string[];
	/**
	 * Pace the bytes, in KB/s, rounded up to a multiple of 320: nothing paces slower than 320.
	 * 0 = full speed.
	 */
	throttleKbps?: number;
	/**
	 * A file in the project root holding a KB/s figure. It is read per request, so it can be
	 * changed on a running server. Default '.scrubreel-throttle'.
	 */
	throttleFile?: string;
	/** A query parameter carrying a KB/s figure per request (`?throttle=300`). Default: none. */
	throttleParam?: string;
	/**
	 * A request header carrying a KB/s figure. Unlike `throttleParam` it leaves the URL, which is
	 * the cache key, unchanged. Send it through the session's `fetchInit.headers`. Default: none.
	 */
	throttleHeader?: string;
}

/** `RangePluginOptions` resolved. `dirs` and `throttleFile` are relative to `root`. */
export interface RangeMiddlewareOptions {
	root: string;
	dirs: string[];
	prefix: string;
	extensions: string[];
	throttleKbps: number;
	throttleFile: string | null;
	throttleParam?: string | null;
	throttleHeader?: string | null;
}

export type ParsedRange = { start: number; end: number } | 'unsatisfiable' | null;

/**
 * Resolve a Range header against a file size: the inclusive span, `'unsatisfiable'`, or null when
 * the header is absent or malformed.
 */
export function parseRangeHeader(header: string | undefined, size: number): ParsedRange {
	const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
	if (!match || (match[1] === '' && match[2] === '')) return null;
	let start: number;
	let end = size - 1;
	if (match[1] === '') {
		start = Math.max(0, size - Number(match[2]));
	} else {
		start = Number(match[1]);
		if (match[2] !== '') end = Math.min(Number(match[2]), size - 1);
	}
	if (start >= size || start > end) return 'unsatisfiable';
	return { start, end };
}

/**
 * The middleware behind `scrubreelRangePlugin`, for any Connect-style Node server. It answers a
 * GET for a matching file with 200, 206 or 416, and calls `next` for everything else.
 */
export function rangeMiddleware(options: RangeMiddlewareOptions) {
	const { root, dirs, prefix, extensions, throttleFile } = options;
	const throttle = (query: string, headers: IncomingHttpHeaders): number => {
		if (options.throttleHeader) {
			const raw = headers[options.throttleHeader.toLowerCase()];
			const fromHeader = Number(Array.isArray(raw) ? raw[0] : raw);
			if (Number.isFinite(fromHeader) && fromHeader > 0) return fromHeader;
		}
		if (options.throttleParam) {
			const fromQuery = Number(new URLSearchParams(query).get(options.throttleParam));
			if (Number.isFinite(fromQuery) && fromQuery > 0) return fromQuery;
		}
		if (throttleFile) {
			try {
				const flag = join(root, throttleFile);
				if (existsSync(flag)) return Number(readFileSync(flag, 'utf8').trim()) || 0;
			} catch {
				/* unreadable flag = no throttle */
			}
		}
		return Number(process.env.SCRUBREEL_THROTTLE_KBPS) || options.throttleKbps || 0;
	};

	return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
		const [rawPath, query = ''] = (req.url ?? '').split('?');
		const url = decodeURIComponent(rawPath);
		if (
			req.method !== 'GET' ||
			!url.startsWith(prefix) ||
			!extensions.some((ext) => url.endsWith(ext)) ||
			url.includes('..')
		) {
			return next();
		}
		const file = dirs
			.map((d) => join(isAbsolute(d) ? d : resolve(root, d), url))
			.find((candidate) => existsSync(candidate));
		if (!file) return next();
		const size = statSync(file).size;

		const range = parseRangeHeader(req.headers.range, size);
		if (range === 'unsatisfiable') {
			res.statusCode = 416;
			res.setHeader('Content-Range', `bytes */${size}`);
			return res.end();
		}
		const start = range ? range.start : 0;
		const end = range ? range.end : size - 1;
		if (range) {
			res.statusCode = 206;
			res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
		} else {
			res.statusCode = 200;
		}
		res.setHeader('Accept-Ranges', 'bytes');
		res.setHeader('Content-Length', end - start + 1);
		res.setHeader('Content-Type', 'application/octet-stream');
		res.setHeader('Cache-Control', 'no-cache');

		const stream = createReadStream(file, { start, end, highWaterMark: 16 * 1024 });
		const kbps = throttle(query, req.headers);
		if (!kbps) {
			stream.pipe(res);
			return;
		}
		const perTick = Math.max(1024, (kbps * 1024) / 20);
		let allowance = perTick;
		let waitingTimer = false;
		let waitingDrain = false;
		const maybeResume = () => {
			if (!waitingTimer && !waitingDrain) stream.resume();
		};
		stream.on('data', (chunk: string | Buffer) => {
			allowance -= chunk.length;
			if (!res.write(chunk)) waitingDrain = true;
			if (allowance <= 0) {
				waitingTimer = true;
				setTimeout(() => {
					allowance = perTick;
					waitingTimer = false;
					maybeResume();
				}, 50);
			}
			if (waitingTimer || waitingDrain) stream.pause();
		});
		res.on('drain', () => {
			waitingDrain = false;
			maybeResume();
		});
		stream.on('end', () => res.end());
		stream.on('error', () => res.destroy());
		req.on('close', () => stream.destroy());
	};
}

/**
 * Serve `.reel` files with correct Range semantics under `vite dev` and `vite preview`. Vite's
 * static middleware answers a suffix range (`bytes=-N`) with the start of the file, so without this
 * plugin a reel loads whole instead of progressively. A host that serves real 206s needs nothing
 * from it. See docs/hosting.md.
 *
 * The bytes can be paced, to watch a reel load progressively. The KB/s figure is the first one set
 * among `throttleHeader`, `throttleParam`, `throttleFile`, the `SCRUBREEL_THROTTLE_KBPS`
 * environment variable and `throttleKbps`.
 */
export function scrubreelRangePlugin(options: RangePluginOptions = {}): Plugin {
	const prefix = options.prefix ?? '/';
	const extensions = options.extensions ?? ['.reel'];
	const throttleKbps = options.throttleKbps ?? 0;
	const throttleFile = options.throttleFile ?? '.scrubreel-throttle';
	return {
		name: 'scrubreel-range',
		apply: 'serve',
		configureServer(server) {
			const dirs = options.dirs ?? [server.config.publicDir || 'public'];
			server.middlewares.use(
				rangeMiddleware({
					root: server.config.root,
					dirs,
					prefix,
					extensions,
					throttleKbps,
					throttleFile,
					throttleParam: options.throttleParam ?? null,
					throttleHeader: options.throttleHeader ?? null
				})
			);
		},
		configurePreviewServer(server) {
			const dirs = options.previewDirs ?? [
				server.config.build.outDir,
				...(options.dirs ?? [server.config.publicDir || 'public'])
			];
			server.middlewares.use(
				rangeMiddleware({
					root: server.config.root,
					dirs,
					prefix,
					extensions,
					throttleKbps,
					throttleFile,
					throttleParam: options.throttleParam ?? null,
					throttleHeader: options.throttleHeader ?? null
				})
			);
		}
	};
}

export interface HandoffPluginOptions extends HandoffStartOptions {
	/** The inline script's source. Default: the package's own `dist/handoff.js`. */
	source?: string;
	/** Which HTML entries get the handoff (by file path). Default: all. */
	include?: (filename: string) => boolean;
}

/** The source of the inlineable handoff script, `dist/handoff.js`. Throws when it is not found. */
export function handoffSource(): string {
	for (const candidate of [
		new URL('./handoff.js', import.meta.url),
		new URL('../dist/handoff.js', import.meta.url)
	]) {
		try {
			return readFileSync(candidate, 'utf8');
		} catch {
			/* try the next */
		}
	}
	throw new Error('@webflow/scrubreel/vite: dist/handoff.js not found; build the package first');
}

/**
 * Inline the parse-time handoff in every HTML entry, calling it with `options`: the picked reel's
 * download starts at HTML-parse time and the session adopts it by URL. It goes right after the
 * page's viewport `<meta>`, since the pick reads the viewport's width and a phone sets that from
 * the tag, or first in the `<head>` when there is none. See docs/handoff.md.
 */
export function scrubreelHandoffPlugin(options: HandoffPluginOptions): Plugin {
	const { source, include, ...start } = options;
	return {
		name: 'scrubreel-handoff',
		transformIndexHtml(html, ctx) {
			if (include && !include(ctx.filename)) return [];
			const children = `${source ?? handoffSource()}\nscrubreelHandoff.start(${JSON.stringify(start)});`;
			const viewport = /<meta\b[^>]*\bname\s*=\s*["']?viewport\b[^>]*>/i.exec(html);
			if (viewport) {
				const at = viewport.index + viewport[0].length;
				return `${html.slice(0, at)}\n<script>${children}</script>${html.slice(at)}`;
			}
			const tag: HtmlTagDescriptor = { tag: 'script', injectTo: 'head-prepend', children };
			return [tag];
		}
	};
}
