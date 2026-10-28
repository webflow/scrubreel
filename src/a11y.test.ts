import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { attachKeyboard, defaultValueText, type KeyboardLike, type SliderElement } from './a11y';
import { createSession } from './index';
import type { ReelSession } from './session';
import { fakeReel, installFakeWebCodecs, mountReel } from './testing';

class FakeSlider implements SliderElement {
	attrs = new Map<string, string>();
	#handlers = new Set<(event: KeyboardLike) => void>();
	setAttribute(name: string, value: string) {
		this.attrs.set(name, value);
	}
	getAttribute(name: string) {
		return this.attrs.get(name) ?? null;
	}
	hasAttribute(name: string) {
		return this.attrs.has(name);
	}
	removeAttribute(name: string) {
		this.attrs.delete(name);
	}
	addEventListener(_type: 'keydown', fn: (event: KeyboardLike) => void) {
		this.#handlers.add(fn);
	}
	removeEventListener(_type: 'keydown', fn: (event: KeyboardLike) => void) {
		this.#handlers.delete(fn);
	}
	press(key: string, shiftKey = false) {
		const event = {
			key,
			shiftKey,
			prevented: false,
			preventDefault() {
				this.prevented = true;
			}
		};
		for (const fn of this.#handlers) fn(event);
		return event.prevented;
	}
}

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

async function opened() {
	const url = `test://a11y/${urls++}.reel`;
	const frames: number[] = [];
	mountReel(
		session,
		url,
		fakeReel({
			frameCount: 20,
			gop: 4,
			markers: [
				{ name: 'intro', start: 0, end: 3 },
				{ name: 'dock', start: 8 },
				{ name: 'end', start: 16 }
			]
		})
	);
	const reel = session.open(url, { onFrame: (_f, i) => frames.push(i) });
	await reel.ready;
	return { reel, frames };
}

describe('attachKeyboard', () => {
	it('exposes a slider and steps, pages, jumps and snaps to markers', async () => {
		const { reel, frames } = await opened();
		const el = new FakeSlider();
		const detach = attachKeyboard(reel, el, { label: 'Hero reel' });
		expect(el.getAttribute('role')).toBe('slider');
		expect(el.getAttribute('tabindex')).toBe('0');
		expect(el.getAttribute('aria-label')).toBe('Hero reel');
		expect(el.getAttribute('aria-valuemax')).toBe('19');
		expect(el.getAttribute('aria-valuenow')).toBe('0');

		expect(el.press('ArrowRight')).toBe(true);
		expect(el.press('ArrowRight')).toBe(true);
		expect(frames).toEqual([1, 2]);
		expect(el.getAttribute('aria-valuenow')).toBe('2');
		expect(el.getAttribute('aria-valuetext')).toBe('intro, 11%');

		el.press('PageUp'); // +2 (10% of 20)
		expect(frames.at(-1)).toBe(4);
		el.press('ArrowRight', true); // next marker start
		expect(frames.at(-1)).toBe(8);
		expect(el.getAttribute('aria-valuetext')).toBe('dock, 42%');
		el.press('ArrowLeft', true);
		expect(frames.at(-1)).toBe(0);
		el.press('End');
		expect(frames.at(-1)).toBe(19);
		el.press('ArrowRight'); // clamped
		expect(frames.at(-1)).toBe(19);
		el.press('Home');
		expect(frames.at(-1)).toBe(0);
		el.press('ArrowLeft'); // clamped at 0
		expect(frames.at(-1)).toBe(0);
		expect(el.press('a')).toBe(false); // not ours

		detach();
		expect(el.hasAttribute('role')).toBe(false);
		el.press('ArrowRight');
		expect(frames.at(-1)).toBe(0);
	});

	it('wraps when asked, and keeps aria in step with frames shown by others', async () => {
		const { reel } = await opened();
		const el = new FakeSlider();
		attachKeyboard(reel, el, { wrap: true, step: 5 });
		el.press('ArrowLeft');
		expect(el.getAttribute('aria-valuenow')).toBe('15');
		reel.setFrame(9);
		expect(el.getAttribute('aria-valuenow')).toBe('9');
		expect(defaultValueText(reel, 9)).toBe('dock, 47%');
	});
});

describe('attachKeyboard key groups', () => {
	it('leaves paging and the ends alone when asked', async () => {
		const { reel } = await opened();
		const el = new FakeSlider();
		attachKeyboard(reel, el, { page: false, ends: false });
		reel.setFrame(10);
		for (const key of ['PageUp', 'PageDown', 'Home', 'End']) {
			expect(el.press(key)).toBe(false);
			expect(el.getAttribute('aria-valuenow')).toBe('10');
		}
		// Arrows and shift+arrows still work, which is the point of narrowing.
		el.press('ArrowRight');
		expect(el.getAttribute('aria-valuenow')).toBe('11');
	});
});
