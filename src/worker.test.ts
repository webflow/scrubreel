import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from './index';
import { ReelError } from './log';
import type { FromWorker, ToWorker } from './protocol';
import { fakeReel, FakeVideoDecoder, installFakeWebCodecs, type FakeReel } from './testing';

/**
 * The real session against the real `worker.ts`, in one process: a Worker double whose
 * `postMessage` delivers to the worker module's `self.onmessage`, and back. Nothing is
 * structured-cloned, which does not matter for what is checked here.
 */
class BridgeWorker {
	static all: BridgeWorker[] = [];
	onmessage: ((event: MessageEvent<FromWorker>) => void) | null = null;
	onerror: ((event: ErrorEvent) => void) | null = null;
	onmessageerror: (() => void) | null = null;
	terminated = false;
	#scope: {
		onmessage: ((event: { data: ToWorker }) => void) | null;
		postMessage: (message: FromWorker) => void;
	};
	#loaded: Promise<unknown>;

	constructor(public readonly url: string | URL) {
		BridgeWorker.all.push(this);
		this.#scope = {
			onmessage: null,
			postMessage: (message) => {
				queueMicrotask(() => {
					if (!this.terminated) this.onmessage?.({ data: message } as MessageEvent<FromWorker>);
				});
			}
		};
		g.self = this.#scope;
		vi.resetModules();
		this.#loaded = import('./worker');
	}

	postMessage(message: ToWorker): void {
		void this.#loaded.then(() =>
			queueMicrotask(() => {
				if (!this.terminated) this.#scope.onmessage?.({ data: message });
			})
		);
	}

	terminate(): void {
		this.terminated = true;
	}
}

const g = globalThis as Record<string, unknown>;
let restore: () => void;
let realWorker: unknown;
let realFetch: unknown;
let n = 0;
const nextUrl = () => `test://worker/${n++}.reel`;
const tick = (ms = 5) => new Promise((done) => setTimeout(done, ms));

/** One fake file, served with its body and a correct answer to the suffix Range. */
function serve(file: FakeReel): void {
	const size = file.bytes.byteLength;
	g.fetch = (async (_input: unknown, init?: RequestInit) => {
		const range = (init?.headers as Record<string, string> | undefined)?.Range;
		if (!range) {
			return new Response(new Uint8Array(file.bytes), {
				status: 200,
				headers: { 'content-length': String(size) }
			});
		}
		const take = Math.min(Number(range.replace('bytes=-', '')), size);
		return new Response(new Uint8Array(file.bytes.subarray(size - take)), {
			status: 206,
			headers: { 'content-range': `bytes ${size - take}-${size - 1}/${size}` }
		});
	}) as unknown as typeof fetch;
}

beforeEach(() => {
	restore = installFakeWebCodecs();
	realWorker = g.Worker;
	realFetch = g.fetch;
	g.Worker = BridgeWorker;
	BridgeWorker.all = [];
});

afterEach(() => {
	g.Worker = realWorker;
	g.fetch = realFetch;
	delete g.self;
	restore();
	vi.restoreAllMocks();
});

describe('the decode worker', () => {
	it("logs through the session: a custom logger hears a decoder error, and it stays off the worker's console", async () => {
		serve(fakeReel({ frameCount: 12, gop: 4 }));
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const heard: string[] = [];
		const session = createSession({
			persist: false,
			logger: {
				warn: (...said) => heard.push(`warn ${said.join(' ')}`),
				error: (...said) => heard.push(`error ${said.join(' ')}`)
			}
		});
		const url = nextUrl();
		const reel = session.open(url, { onFrame: () => {} });

		await reel.ready;
		expect(reel.mode).toBe('worker');

		FakeVideoDecoder.last.fail(new Error('hardware decoder fell over'));
		await tick();

		expect(heard).toEqual([`error W14 ${url} hardware decoder fell over`]);
		expect(consoleError).not.toHaveBeenCalled();
		session.dispose();
	});

	it('is silent under logger: null', async () => {
		serve(fakeReel({ frameCount: 12, gop: 4 }));
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const session = createSession({ persist: false, logger: null });
		const reel = session.open(nextUrl(), { onFrame: () => {} });

		await reel.ready;
		FakeVideoDecoder.last.fail(new Error('hardware decoder fell over'));
		await tick();

		expect(consoleError).not.toHaveBeenCalled();
		expect(consoleWarn).not.toHaveBeenCalled();
		session.dispose();
	});

	it('rejects ready with a ReelError that keeps its code and values across the worker', async () => {
		const file = fakeReel({ frameCount: 12, gop: 4 });
		serve(file);
		FakeVideoDecoder.supported = () => false;
		const session = createSession({ persist: false, logger: null });
		const reel = session.open(nextUrl(), { onFrame: () => {} });

		const error = await reel.ready.catch((e: unknown) => e);
		expect(reel.mode).toBe('worker');
		expect(error).toBeInstanceOf(ReelError);
		expect(error).toMatchObject({ code: 'E5', values: [file.header.codec] });
		session.dispose();
	});

	it("says why a reel downloads whole, through the session's logger", async () => {
		const file = fakeReel({ frameCount: 12, gop: 4 });
		// A host that ignores Range: the whole file with a 200, whatever was asked.
		g.fetch = (async () =>
			new Response(new Uint8Array(file.bytes), { status: 200 })) as unknown as typeof fetch;
		const heard: string[] = [];
		const session = createSession({
			persist: false,
			logger: { warn: (...said) => heard.push(said.join(' ')) }
		});
		const url = nextUrl();
		const reel = session.open(url, { onFrame: () => {} });

		await reel.ready;
		await tick();

		expect(heard).toEqual([`W3 ${url} R3 200`]);
		session.dispose();
	});
});
