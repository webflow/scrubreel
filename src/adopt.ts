import { discardHandoff, validateHandoff, type ReelHandoff } from './handoff';
import { parseContentRange } from './http';
import { fail, log, toWire, type ReelLogger } from './log';
import type { ToWorker } from './protocol';
import type { MainThread } from './session';
import type { SourceCache } from './source';

type Post = (msg: ToWorker, transfer?: Transferable[]) => void;

export interface AdoptContext {
	logger: ReelLogger | null;
	tailBytes: number;
	isCached(url: string): boolean;
	worker(): Promise<Post | null>;
	mainCache(): Promise<{ main: MainThread; cache: SourceCache } | null>;
}

export async function adopt(
	raw: unknown,
	expectedUrl: string,
	parked: boolean,
	ctx: AdoptContext
): Promise<boolean> {
	if (parked && ctx.isCached(expectedUrl)) {
		discardHandoff(raw);
		return false;
	}
	const handoff = validateHandoff(raw);
	if (!handoff) return false;
	if (handoff.url !== expectedUrl) {
		discardHandoff(handoff);
		log(ctx.logger, 'info', 'I1', handoff.url, expectedUrl);
		return false;
	}
	const post = await ctx.worker();
	if (post) {
		pump(post, handoff, ctx.tailBytes);
	} else {
		const local = await ctx.mainCache();
		if (!local) {
			discardHandoff(handoff);
			return false;
		}
		const { main, cache } = local;
		const fetchFn = cache.fetch;
		cache.openWith(
			handoff.url,
			undefined,
			handoff.body.then(main.responseBody),
			handoff.tail.then((response) => main.responseTail(response, ctx.tailBytes)),
			(start) => main.rangeFrom(handoff.url, start, fetchFn)
		);
	}
	log(ctx.logger, 'info', 'I2', handoff.url);
	return true;
}

function pump(post: Post, handoff: ReelHandoff, tailBytes: number): void {
	const url = handoff.url;
	post({ t: 'pump-open', url });

	handoff.tail
		.then(async (response) => {
			const contentRange = response.headers.get('content-range');
			const range = parseContentRange(contentRange);
			const total = range?.total ?? null;
			const start = total !== null ? Math.max(0, total - tailBytes) : -1;
			if (response.status !== 206 || !range || total === null || range.start !== start) {
				void response.body?.cancel().catch(() => {});
				const misparsed = response.status === 206 && total !== null;
				post({
					t: 'pump-tail',
					url,
					status: response.status,
					total: misparsed ? total : null,
					buffer: null,
					why: misparsed ? `R9 ${tailBytes} ${contentRange}` : undefined
				});
				return;
			}
			const bytes = await response.arrayBuffer();
			post({ t: 'pump-tail', url, status: response.status, total: range.total, buffer: bytes }, [
				bytes
			]);
		})
		.catch(() => post({ t: 'pump-tail', url, status: 0, total: null, buffer: null }));

	handoff.body
		.then(async (response) => {
			if (response.bodyUsed || (response.body && response.body.locked)) {
				throw fail('E32');
			}
			const lengthHeader = response.headers.get('content-length');
			const contentRange = parseContentRange(response.headers.get('content-range'));
			post({
				t: 'pump-body-meta',
				url,
				status: response.status,
				contentLength: lengthHeader ? Number(lengthHeader) || null : null,
				total: response.status === 206 && contentRange?.start === 0 ? contentRange.total : null
			});
			if (!response.body) {
				const buffer = await response.arrayBuffer();
				post({ t: 'pump-chunk', url, buffer, offset: 0, length: buffer.byteLength }, [buffer]);
				post({ t: 'pump-body-done', url });
				return;
			}
			const reader = response.body.getReader();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				post(
					{
						t: 'pump-chunk',
						url,
						buffer: value.buffer as ArrayBuffer,
						offset: value.byteOffset,
						length: value.byteLength
					},
					[value.buffer as ArrayBuffer]
				);
			}
			post({ t: 'pump-body-done', url });
		})
		.catch((error) => post({ t: 'pump-body-error', url, ...toWire(error) }));
}
