/**
 * Whole reel files by URL, kept across visits. The session reads a file from it before first
 * fetching that URL, and again once it has dropped its own copy, and writes each completed
 * download to it. Entries are never revalidated, so a URL must always name the same bytes, as the
 * manifest's content-hashed URLs do. `put` must copy `bytes` to keep them, and must not transfer or
 * change them.
 */
export interface ReelStore {
	get(url: string): Promise<Uint8Array | null>;
	put(url: string, bytes: Uint8Array): Promise<void>;
	delete(url: string): Promise<void>;
	clear?(): Promise<void>;
}

/**
 * The Cache API, under `name`. Default 'scrubreel'. Null where it is unavailable (no HTTPS, a
 * private window on some browsers).
 */
export function cacheApiStore(name = 'scrubreel'): ReelStore | null {
	try {
		if (typeof caches === 'undefined') return null;
	} catch {
		return null;
	}
	const open = () => caches.open(name);
	return {
		async get(url) {
			try {
				const cache = await open();
				const hit = await cache.match(url);
				return hit ? new Uint8Array(await hit.arrayBuffer()) : null;
			} catch {
				return null;
			}
		},
		async put(url, bytes) {
			try {
				const cache = await open();
				await cache.put(
					url,
					new Response(bytes as BodyInit, {
						headers: {
							'content-type': 'application/octet-stream',
							'content-length': String(bytes.byteLength)
						}
					})
				);
			} catch {
				/* quota, private mode: the next visit downloads again */
			}
		},
		async delete(url) {
			try {
				await (await open()).delete(url);
			} catch {
				/* nothing to do */
			}
		},
		async clear() {
			try {
				await caches.delete(name);
			} catch {
				/* nothing to do */
			}
		}
	};
}

/** An in-memory store: tests, or a same-page cache handed between sessions. */
export function memoryStore(): ReelStore & { readonly entries: Map<string, Uint8Array> } {
	const entries = new Map<string, Uint8Array>();
	return {
		entries,
		async get(url) {
			return entries.get(url) ?? null;
		},
		async put(url, bytes) {
			entries.set(url, bytes);
		},
		async delete(url) {
			entries.delete(url);
		},
		async clear() {
			entries.clear();
		}
	};
}
