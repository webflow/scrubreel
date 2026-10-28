import { afterEach, describe, expect, it } from 'vitest';
import { createSession } from './index';
import { cacheApiStore } from './persist';

const g = globalThis as Record<string, unknown>;

afterEach(() => {
	delete g.caches;
});

describe('cacheApiStore', () => {
	it('is null where reading `caches` throws, as Firefox does on an insecure origin', () => {
		Object.defineProperty(globalThis, 'caches', {
			configurable: true,
			get() {
				throw new DOMException('The operation is insecure.', 'SecurityError');
			}
		});
		expect(cacheApiStore()).toBeNull();
		// So a session left at the default `persist` starts without a store, rather than throwing.
		const s = createSession({ mode: 'main', logger: null });
		expect(s.store).toBeNull();
		s.dispose();
	});
});
