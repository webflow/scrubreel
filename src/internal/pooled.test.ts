import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSession } from '../index';
import type { ReelManifest } from '../manifest';
import { ReelPool } from '../pool';
import { Scrubreel, type ScrubreelOptions } from '../scrubreel';
import type { ReelSession } from '../session';
import { fakeReel, installFakeWebCodecs, mountReel, settle } from '../testing';
import { poolFrom } from './pooled';

let restore: () => void;
let session: ReelSession;
let made: Array<{ dispose(): void }>;

beforeEach(() => {
	restore = installFakeWebCodecs();
	made = [];
	session = createSession({
		mode: 'main',
		logger: null,
		fetch: vi.fn(() => new Promise<Response>(() => {})) as unknown as typeof fetch
	});
});

afterEach(() => {
	for (const one of made) one.dispose();
	session.dispose();
	restore();
});

/** A reel whose bytes are already in the cache, so arming needs no network. */
function mounted(id: string): string {
	const url = `test://pooled/${id}.reel`;
	mountReel(session, url, fakeReel({ frameCount: 12, gop: 4 }));
	return url;
}

/** A ladder holding one mounted reel, passed already loaded: the pick is then a few microtasks away. */
function ladder(id: string): ReelManifest {
	return {
		reels: [
			{
				id,
				poster: `test://pooled/${id}-poster.jpg`,
				posterEnd: `test://pooled/${id}-poster-end.jpg`,
				width: 64,
				height: 36,
				variants: [{ width: 64, height: 36, codec: 'h264', file: mounted(id), bytes: 1000 }]
			}
		]
	};
}

function scrubreel(options: ScrubreelOptions): Scrubreel {
	const one = new Scrubreel({ session, visibility: null, logger: null, ...options });
	made.push(one);
	return one;
}

describe('poolFrom', () => {
	it('attaches a wrapper mounted before the pick has landed, and keeps its progress', async () => {
		const shown: number[] = [];
		const reels = scrubreel({
			reels: 'hero',
			manifest: ladder('hero'),
			pick: { codecs: ['h264'] }
		});
		// A component on a first visit mounts here, with the ladder still on its
		// way, when the pool does not hold the reel yet.
		expect(() => reels.pool.attach('hero', () => {})).toThrow(/E23 hero\b/);

		const footing = poolFrom({ reels })!;
		footing.attach((_f, i) => shown.push(i));
		footing.setProgress(1);
		await reels.ready;
		await settle(20);
		// The last frame, where the progress was set, rather than the first.
		expect(shown).toEqual([11]);
	});

	it('attaches a wrapper to a reel with no rung this browser decodes, which never opens', async () => {
		const reels = scrubreel({ reels: 'hero', manifest: ladder('hero'), pick: { codecs: [] } });
		const footing = poolFrom({ reels })!;
		const handle = footing.attach(() => {});
		footing.setProgress(0.5);
		await reels.ready;
		await settle(20);

		expect(reels.picked()?.variant).toBeNull();
		expect(handle.reel).toBeNull();
		expect(footing.pool.reel('hero')).toBeNull();
		handle.dispose();
	});

	it('takes a bare pool and an id, as it always has', async () => {
		const shown: number[] = [];
		// Reaches of its own: the defaults are cut from a screen there is none of here.
		const pool = new ReelPool([{ id: 'hero', url: mounted('hero'), onFrame: () => {} }], {
			armReach: 260,
			releaseReach: 480,
			evictMargin: 60,
			step: 20,
			session,
			visibility: null
		});
		made.push(pool);
		const footing = poolFrom({ pool, reelId: 'hero' })!;
		expect(footing.pool).toBe(pool);

		footing.attach((_f, i) => shown.push(i));
		footing.setProgress(0);
		pool.update({ hero: 0 });
		await settle(20);
		expect(shown).toEqual([0]);
	});

	it('answers null where there is no reel it could mean', () => {
		const reels = scrubreel({
			reels: ['a', 'b'].map((id) => ({ id, url: mounted(id), onFrame: () => {} }))
		});
		expect(poolFrom({})).toBeNull();
		// A pool names no reel of its own accord, and two reels are not one.
		expect(poolFrom({ pool: reels.pool })).toBeNull();
		expect(poolFrom({ reels })).toBeNull();
		expect(poolFrom({ reels, reelId: 'b' })?.reelId).toBe('b');
	});
});
