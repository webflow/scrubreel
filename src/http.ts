/** `bytes 123-456/789` → the three numbers; total null for `*`; unknown → null. */
export function parseContentRange(
	header: string | null
): { start: number; end: number; total: number | null } | null {
	if (!header) return null;
	const match = /^\s*bytes\s+(\d+)\s*-\s*(\d+)\s*\/\s*(\d+|\*)\s*$/i.exec(header);
	if (!match) return null;
	const start = Number(match[1]);
	const end = Number(match[2]);
	const total = match[3] === '*' ? null : Number(match[3]);
	if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
	if (total !== null && (!Number.isFinite(total) || total <= end)) return null;
	return { start, end, total };
}

/**
 * Whether `url` is on this document's or worker's own origin. Only a same-origin body is asked
 * for with `Range: bytes=0-`: a Range on a cross-origin request needs a preflight.
 */
export function sameOrigin(url: string): boolean {
	const here = (globalThis as { location?: { href: string; origin: string } }).location;
	if (!here?.origin || here.origin === 'null') return false;
	try {
		return new URL(url, here.href).origin === here.origin;
	} catch {
		return false;
	}
}

/**
 * The request options for a reel's body: `Range: bytes=0-` on its own origin, which makes the
 * browser ask for it uncompressed (`Accept-Encoding: identity`), and nothing elsewhere.
 */
export function bodyInit(url: string): RequestInit {
	return sameOrigin(url) ? { headers: { Range: 'bytes=0-' } } : {};
}

/** `bytes 123-456/789` → 789; unknown or star totals → null. */
export function parseContentRangeTotal(header: string | null): number | null {
	return parseContentRange(header)?.total ?? null;
}
