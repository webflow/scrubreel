/**
 * The handle's own behavior beyond the session suite, on a main-thread session over mounted fake
 * reels. Cues and marker lookups live in `cues.test.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from './index';
import type { ReelSession } from './session';
import { fakeReel, installFakeWebCodecs, mountReel, settle } from './testing';

let restore: () => void;
let session: ReelSession;
let urls = 0;

beforeEach(() => {
	restore = installFakeWebCodecs();
	session = createSession({ mode: 'main', logger: null });
});

afterEach(() => {
	session.dispose();
	restore();
	vi.useRealTimers();
});

const MARKERS = [
	{ name: 'open', start: 4, end: 7 },
	{ name: 'dock', start: 9 }
];

async function opened(spec: Parameters<typeof fakeReel>[0] = {}) {
	const url = `test://handle/${urls++}.reel`;
	const frames: number[] = [];
	mountReel(session, url, fakeReel({ frameCount: 12, gop: 4, markers: MARKERS, ...spec }));
	const reel = session.open(url, { onFrame: (_f, i) => frames.push(i) });
	await reel.ready;
	return { reel, frames };
}

describe('the picture', () => {
	it('reports the visible picture of a stacked-alpha reel', async () => {
		const { reel } = await opened({ width: 64, height: 72, alpha: 'stacked' });
		expect(reel.alpha).toBe(true);
		expect(reel.width).toBe(64);
		expect(reel.height).toBe(36);
		expect(reel.aspect).toBeCloseTo(64 / 36);
		const { reel: plain } = await opened();
		expect(plain.alpha).toBe(false);
		expect(plain.height).toBe(36);
	});
});

describe("'shown'", () => {
	it('passes the frame shown before, and null after a repaint', async () => {
		const { reel } = await opened();
		const seen: Array<[number, number | null]> = [];
		reel.on('shown', (index, previous) => seen.push([index, previous]));
		reel.setFrame(2);
		reel.setFrame(5);
		reel.repaint();
		expect(seen).toEqual([
			[2, null],
			[5, 2],
			[5, null]
		]);
	});
});
