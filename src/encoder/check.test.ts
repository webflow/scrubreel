import { describe, expect, it } from 'vitest';
import { REEL_TAIL_BYTES } from '../container';
import { checkRange } from './check';

const SIZE = 880245;

/** A host that answers each Range as `answer` says, with `headers` on every response. */
function host(
	answer: (range: string) => { status: number; contentRange?: string },
	headers: Record<string, string> = {}
): typeof fetch {
	return (async (_url: string, init?: RequestInit) => {
		const range = new Headers(init?.headers).get('range') ?? '';
		const { status, contentRange } = answer(range);
		return new Response('', {
			status,
			headers: {
				...(contentRange ? { 'content-range': contentRange } : {}),
				'content-type': 'application/octet-stream',
				...headers
			}
		});
	}) as typeof fetch;
}

const correct = (range: string) =>
	range === 'bytes=0-0'
		? { status: 206, contentRange: `bytes 0-0/${SIZE}` }
		: { status: 206, contentRange: `bytes ${SIZE - REEL_TAIL_BYTES}-${SIZE - 1}/${SIZE}` };

describe('checkRange', () => {
	it('passes a host that answers both ranges properly, and says nothing of the type', async () => {
		const report = await checkRange('http://host/a.reel', host(correct));
		expect(report.suffix.ok).toBe(true);
		expect(report.head.ok).toBe(true);
		expect(report.reask).toBeNull();
		expect(report.verdicts).toEqual([
			'suffix range: 206 from the end of the file, progressive path available',
			'bounded range: 206',
			'no access-control-allow-origin: fine same-origin, but cross-origin needs CORS with `range` allowed'
		]);
	});

	it('gives the span a 206 came back with when it is the wrong one', async () => {
		// A host that answers every range with the whole file, as a 206.
		const report = await checkRange(
			'http://host/a.reel',
			host((range) =>
				range === 'bytes=0-0'
					? { status: 206, contentRange: `bytes 0-${SIZE - 1}/${SIZE}` }
					: { status: 206, contentRange: `bytes 0-${REEL_TAIL_BYTES}/${SIZE}` }
			)
		);
		expect(report.reask).toMatchObject({ status: 206, ok: false });
		expect(report.verdicts[0]).toBe(
			`suffix range: 206 but the wrong span (asked the last ${REEL_TAIL_BYTES} bytes, got 0-${REEL_TAIL_BYTES}/${SIZE}); the server misparses bytes=-N, so whole-file fallback`
		);
		expect(report.verdicts[1]).toBe(
			`bounded range: 206 but the wrong span (asked 0-0, got 0-${SIZE - 1}/${SIZE}); seeks will fall back`
		);
	});

	it('says the second ask works on a host that misparses only the suffix form', async () => {
		// sirv, which vite dev and vite preview serve with: bytes=-N reads as bytes=0-N.
		const from = SIZE - REEL_TAIL_BYTES;
		const report = await checkRange(
			'http://host/a.reel',
			host((range) =>
				range === 'bytes=0-0'
					? { status: 206, contentRange: `bytes 0-0/${SIZE}` }
					: range === `bytes=${from}-`
						? { status: 206, contentRange: `bytes ${from}-${SIZE - 1}/${SIZE}` }
						: { status: 206, contentRange: `bytes 0-${REEL_TAIL_BYTES}/${SIZE}` }
			)
		);
		expect(report.suffix.ok).toBe(false);
		expect(report.reask).toMatchObject({ status: 206, ok: true });
		expect(report.verdicts[0]).toBe(
			`suffix range: 206 but the wrong span (asked the last ${REEL_TAIL_BYTES} bytes, got 0-${REEL_TAIL_BYTES}/${SIZE}); the server misparses bytes=-N, so the player asks again with bytes=${from}-, which works: progressive, one more request per reel`
		);
	});

	it('says Range is ignored when a host answers 200', async () => {
		const report = await checkRange(
			'http://host/a.reel',
			host(() => ({ status: 200 }))
		);
		expect(report.verdicts.slice(0, 2)).toEqual([
			'suffix range: 200, Range ignored; whole-file fallback',
			'bounded range: 200, Range ignored; seeks will fall back'
		]);
	});

	it('calls out a missing or empty content type', async () => {
		for (const type of ['', ' ']) {
			const report = await checkRange(
				'http://host/a.reel',
				host(correct, { 'content-type': type })
			);
			expect(report.verdicts).toContain(
				'content-type: missing; serve .reel as application/octet-stream, which keeps CDNs from compressing it'
			);
		}
	});

	it('calls out a type other than octet-stream', async () => {
		const report = await checkRange(
			'http://host/a.reel',
			host(correct, { 'content-type': 'text/plain' })
		);
		expect(report.verdicts).toContain(
			'content-type: text/plain; application/octet-stream keeps CDNs from compressing it'
		);
	});
});
