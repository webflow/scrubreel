/// <reference lib="webworker" />

import { ReelDecoder } from './decoder';
import type { ReelLogger } from './log';
import type { FromWorker, ToWorker } from './protocol';
import { rangeFrom, SourceCache, type ReelBody, type ReelTail } from './source';

const scope = self as unknown as DedicatedWorkerGlobalScope;

function post(message: FromWorker, transfer?: Transferable[]): void {
	scope.postMessage(message, transfer ?? []);
}

const text = (one: unknown) => (one instanceof Error ? one.message : String(one));
const logger: ReelLogger = {
	warn: (code, ...values) => post({ t: 'log', level: 'warn', code, values: values.map(text) }),
	error: (code, ...values) => post({ t: 'log', level: 'error', code, values: values.map(text) })
};
let cache = new SourceCache({ logger });
const instances = new Map<number, ReelDecoder>();
let hold = false;
const prefetches = new Map<number, AbortController>();

interface Pump {
	push: (chunk: Uint8Array) => void;
	closeBody: () => void;
	failBody: (error: Error) => void;
	resolveMeta: (meta: { status: number; contentLength: number | null }) => void;
	resolveTail: (tail: ReelTail) => void;
}

const pumps = new Map<string, Pump>();

function chunkQueue(): {
	iterable: AsyncIterable<Uint8Array>;
	push: (c: Uint8Array) => void;
	close: () => void;
	fail: (e: Error) => void;
} {
	const chunks: Uint8Array[] = [];
	let closed = false;
	let error: Error | null = null;
	let wake: (() => void) | null = null;
	const notify = () => {
		wake?.();
		wake = null;
	};
	return {
		push: (c) => {
			chunks.push(c);
			notify();
		},
		close: () => {
			closed = true;
			notify();
		},
		fail: (e) => {
			error = e;
			notify();
		},
		iterable: {
			async *[Symbol.asyncIterator]() {
				for (;;) {
					if (chunks.length) {
						yield chunks.shift()!;
						continue;
					}
					if (error) throw error;
					if (closed) return;
					await new Promise<void>((resolve) => {
						wake = resolve;
					});
				}
			}
		}
	};
}

function announceCached(url: string): void {
	cache
		.get(url)
		?.complete.then(() => post({ t: 'cached', url }))
		.catch(() => {});
}

function create(msg: Extract<ToWorker, { t: 'create' }>): void {
	const af = new ReelDecoder(
		msg.url,
		{
			process: (frame, index) => {
				post({ t: 'frame', id: msg.id, index, frame, stats: af.diagnostics.stats }, [frame]);
			},
			onProgress: msg.wantProgress
				? (loaded, total) => post({ t: 'progress', id: msg.id, loaded, total })
				: undefined,
			hardwareAcceleration: msg.hardwareAcceleration,
			backwardSeek: msg.backwardSeek
		},
		{ cache, logger, hold: () => hold }
	);
	instances.set(msg.id, af);
	af.on('state', (state, error) => {
		if (state === 'failed') post({ t: 'state', id: msg.id, state, message: error?.message });
	});
	af.ready.then(
		() => {
			post({ t: 'ready', id: msg.id, header: af.header! });
			announceCached(msg.url);
		},
		(error) => {
			post({ t: 'ready-error', id: msg.id, message: describe(error) });
			instances.delete(msg.id);
		}
	);
}

function openPump(url: string): void {
	const body = chunkQueue();
	let resolveMeta!: (meta: { status: number; contentLength: number | null }) => void;
	const meta = new Promise<{ status: number; contentLength: number | null }>((resolve) => {
		resolveMeta = resolve;
	});
	let resolveTail!: (tail: ReelTail) => void;
	const tail = new Promise<ReelTail>((resolve) => {
		resolveTail = resolve;
	});

	pumps.set(url, {
		push: body.push,
		closeBody: body.close,
		failBody: body.fail,
		resolveMeta,
		resolveTail
	});

	const bodyInput: Promise<ReelBody> = meta.then((m) => ({
		status: m.status,
		contentLength: m.contentLength,
		chunks: body.iterable
	}));
	cache.openWith(url, undefined, bodyInput, tail, (start) => rangeFrom(url, start, cache.fetch));
	announceCached(url);
}

function prefetch(msg: Extract<ToWorker, { t: 'prefetch' }>): void {
	const controller = new AbortController();
	prefetches.set(msg.req, controller);
	cache
		.open(msg.url, {
			onProgress: msg.wantProgress
				? (loaded, total) => post({ t: 'progress', req: msg.req, loaded, total })
				: undefined,
			signal: controller.signal,
			priority: msg.priority
		})
		.complete.then(
			() => {
				post({ t: 'prefetch-done', req: msg.req });
				post({ t: 'cached', url: msg.url });
			},
			(error) => post({ t: 'prefetch-error', req: msg.req, message: describe(error) })
		)
		.finally(() => prefetches.delete(msg.req));
}

function describe(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

scope.onmessage = (event: MessageEvent<ToWorker>) => {
	const msg = event.data;
	switch (msg.t) {
		case 'init':
			cache = new SourceCache({
				fetchInit: msg.fetchInit,
				tailBytes: msg.tailBytes,
				keepTails: msg.keepTails,
				logger
			});
			break;
		case 'hold':
			hold = msg.on;
			break;
		case 'create':
			create(msg);
			break;
		case 'set-frame':
			instances.get(msg.id)?.setFrame(msg.index);
			break;
		case 'set-backward':
			instances.get(msg.id)?.setBackwardSeek(msg.mode);
			break;
		case 'invalidate':
			instances.get(msg.id)?.invalidate();
			break;
		case 'dispose':
			instances.get(msg.id)?.dispose({ evictCache: msg.evictCache });
			instances.delete(msg.id);
			break;
		case 'prefetch':
			prefetch(msg);
			break;
		case 'abort-prefetch':
			prefetches.get(msg.req)?.abort();
			break;
		case 'evict':
			cache.evict(msg.url);
			break;
		case 'mount':
			cache.mount(msg.url, new Uint8Array(msg.buffer));
			announceCached(msg.url);
			break;
		case 'read': {
			const source = cache.get(msg.url);
			if (!source || !source.completed) {
				post({ t: 'bytes', req: msg.req, url: msg.url, buffer: null });
				break;
			}
			source.header.then(
				({ buffer }) => {
					const copy = buffer.slice(0);
					post({ t: 'bytes', req: msg.req, url: msg.url, buffer: copy }, [copy]);
				},
				() => post({ t: 'bytes', req: msg.req, url: msg.url, buffer: null })
			);
			break;
		}
		case 'diag': {
			const instance = instances.get(msg.id);
			if (instance) post({ t: 'diag', id: msg.id, diagnostics: instance.diagnostics });
			break;
		}
		case 'pump-open':
			openPump(msg.url);
			break;
		case 'pump-body-meta':
			pumps.get(msg.url)?.resolveMeta({ status: msg.status, contentLength: msg.contentLength });
			break;
		case 'pump-chunk':
			pumps.get(msg.url)?.push(new Uint8Array(msg.buffer, msg.offset, msg.length));
			break;
		case 'pump-body-done':
			pumps.get(msg.url)?.closeBody();
			pumps.delete(msg.url);
			break;
		case 'pump-body-error':
			pumps.get(msg.url)?.failBody(new Error(msg.message));
			pumps.delete(msg.url);
			break;
		case 'pump-tail':
			pumps
				.get(msg.url)
				?.resolveTail(
					msg.buffer
						? { status: msg.status, total: msg.total, bytes: new Uint8Array(msg.buffer) }
						: { status: msg.status, total: null, bytes: null }
				);
			break;
	}
};

post({ t: 'hello', webcodecs: typeof VideoDecoder !== 'undefined' });
