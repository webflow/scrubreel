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

/** `bytes 123-456/789` → 789; unknown or star totals → null. */
export function parseContentRangeTotal(header: string | null): number | null {
	return parseContentRange(header)?.total ?? null;
}
