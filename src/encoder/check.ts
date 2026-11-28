import { REEL_TAIL_BYTES } from '../container';
import { parseContentRange } from '../http';

export interface CheckReport {
	url: string;
	/** The answer to `bytes=-N`. `ok`: a 206 for the file's end, as progressive loading needs. */
	suffix: { status: number; contentRange: string | null; ok: boolean };
	/** The answer to `bytes=0-0`. `ok`: a 206 for that byte, as seeking needs. */
	head: { status: number; contentRange: string | null; ok: boolean };
	/**
	 * Asked only when the suffix answer gave the size but the wrong span: the answer to
	 * `bytes=<size - N>-`, the second ask the player makes there. `ok`: a 206 from that offset.
	 */
	reask: { status: number; contentRange: string | null; ok: boolean } | null;
	acceptRanges: string | null;
	contentType: string | null;
	contentEncoding: string | null;
	/** The file's size, read from `Content-Range` rather than `Content-Length`. */
	contentLength: number | null;
	cors: { allowOrigin: string | null; exposeHeaders: string | null };
	/**
	 * One line per finding. Compression, content type and CORS are judged only here, and only from
	 * the ranged answers.
	 */
	verdicts: string[];
}

function span(contentRange: string | null): string {
	return contentRange?.replace(/^\s*bytes\s+/i, '').trim() || 'no Content-Range';
}

async function probe(url: string, range: string, fetchFn: typeof fetch) {
	const response = await fetchFn(url, { headers: { Range: range } });
	void response.body?.cancel().catch(() => {});
	return response;
}

/**
 * Test with ranged GETs how a host answers Range for a `.reel`: the suffix form, a bounded range,
 * and, when the suffix form is misparsed, the explicit offset the player asks for next. It sends
 * no `Origin` and no unranged GET, so it sees neither a CORS policy nor how the host compresses an
 * unranged body, which matters only for a reel on another origin.
 */
export async function checkRange(url: string, fetchFn: typeof fetch = fetch): Promise<CheckReport> {
	const suffix = await probe(url, `bytes=-${REEL_TAIL_BYTES}`, fetchFn);
	const head = await probe(url, 'bytes=0-0', fetchFn);
	const suffixRange = parseContentRange(suffix.headers.get('content-range'));
	const headRange = parseContentRange(head.headers.get('content-range'));
	const total = suffixRange?.total ?? headRange?.total ?? null;
	const suffixOk =
		suffix.status === 206 &&
		!!suffixRange &&
		suffixRange.total !== null &&
		suffixRange.start === Math.max(0, suffixRange.total - REEL_TAIL_BYTES);
	const headOk = head.status === 206 && !!headRange && headRange.start === 0 && headRange.end === 0;
	const misparsed = !suffixOk && suffix.status === 206 && suffixRange?.total != null;
	const from = misparsed ? Math.max(0, suffixRange!.total! - REEL_TAIL_BYTES) : -1;
	const again = misparsed ? await probe(url, `bytes=${from}-`, fetchFn) : null;
	const againRange = again ? parseContentRange(again.headers.get('content-range')) : null;
	const againOk = !!again && again.status === 206 && againRange?.start === from;
	const encoding = suffix.headers.get('content-encoding');
	const type = suffix.headers.get('content-type');
	const verdicts: string[] = [];
	const suffixSpan = suffix.headers.get('content-range');
	const headSpan = head.headers.get('content-range');
	verdicts.push(
		suffixOk
			? 'suffix range: 206 from the end of the file, progressive path available'
			: suffix.status === 206
				? `suffix range: 206 but the wrong span (asked the last ${REEL_TAIL_BYTES} bytes, got ${span(suffixSpan)}); the server misparses bytes=-N, so ${
						againOk
							? `the player asks again with bytes=${from}-, which works: progressive, one more request per reel`
							: 'whole-file fallback'
					}`
				: `suffix range: ${suffix.status}, Range ignored; whole-file fallback`
	);
	verdicts.push(
		headOk
			? 'bounded range: 206'
			: head.status === 206
				? `bounded range: 206 but the wrong span (asked 0-0, got ${span(headSpan)}); seeks will fall back`
				: `bounded range: ${head.status}, Range ignored; seeks will fall back`
	);
	if (encoding && encoding !== 'identity') {
		verdicts.push(
			`content-encoding: ${encoding} on a ranged answer; compression breaks the final-size buffer, so disable it for .reel`
		);
	}
	if (!type?.trim()) {
		verdicts.push(
			'content-type: missing; serve .reel as application/octet-stream, which keeps CDNs from compressing it'
		);
	} else if (!/octet-stream/.test(type)) {
		verdicts.push(`content-type: ${type}; application/octet-stream keeps CDNs from compressing it`);
	}
	if (!suffix.headers.get('access-control-allow-origin')) {
		verdicts.push(
			'no access-control-allow-origin: fine same-origin, but cross-origin needs CORS with `range` allowed'
		);
	} else if (!/content-range/i.test(suffix.headers.get('access-control-expose-headers') ?? '')) {
		verdicts.push(
			'CORS without content-range in expose-headers, so the loader cannot read the size cross-origin'
		);
	}
	return {
		url,
		suffix: {
			status: suffix.status,
			contentRange: suffix.headers.get('content-range'),
			ok: suffixOk
		},
		head: { status: head.status, contentRange: head.headers.get('content-range'), ok: headOk },
		reask: again
			? { status: again.status, contentRange: again.headers.get('content-range'), ok: againOk }
			: null,
		acceptRanges: suffix.headers.get('accept-ranges'),
		contentType: type,
		contentEncoding: encoding,
		contentLength: total,
		cors: {
			allowOrigin: suffix.headers.get('access-control-allow-origin'),
			exposeHeaders: suffix.headers.get('access-control-expose-headers')
		},
		verdicts
	};
}
