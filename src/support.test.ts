import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeReelSupport, type CodecProbe, type PowerProbe } from './support';

const allYes: CodecProbe = async () => ({ supported: true });
const only =
	(prefix: string[]): CodecProbe =>
	async ({ codec }) => ({
		supported: prefix.some((p) => codec.startsWith(p))
	});
const hardware: PowerProbe = async () => ({ supported: true, powerEfficient: true });
const software: PowerProbe = async () => ({ supported: true, powerEfficient: false });
const desktop = 'Mozilla/5.0 (Macintosh) Chrome/130';
const android = 'Mozilla/5.0 (Linux; Android 14) Chrome/130';

afterEach(() => vi.useRealTimers());

describe('probeReelSupport', () => {
	it('lists decodable codecs best first, AV1 only on hardware', async () => {
		expect(
			await probeReelSupport({ codecProbe: allYes, powerProbe: hardware, userAgent: desktop })
		).toEqual({
			webcodecs: true,
			codecs: ['av1', 'h265', 'h264'],
			preferSoftware: false
		});
		expect(
			(await probeReelSupport({ codecProbe: allYes, powerProbe: software, userAgent: desktop }))
				.codecs
		).toEqual(['h265', 'h264']);
		expect(
			(await probeReelSupport({ codecProbe: allYes, powerProbe: null, userAgent: desktop })).codecs
		).toEqual(['h265', 'h264']);
	});

	it('never serves AV1 on Android, and prefers software decode there', async () => {
		const result = await probeReelSupport({
			codecProbe: allYes,
			powerProbe: hardware,
			userAgent: android
		});
		expect(result).toEqual({ webcodecs: true, codecs: ['h265', 'h264'], preferSoftware: true });
	});

	it('allowSoftwareAv1 lifts both gates', async () => {
		const result = await probeReelSupport({
			codecProbe: allYes,
			powerProbe: software,
			userAgent: android,
			allowSoftwareAv1: true
		});
		expect(result.codecs).toEqual(['av1', 'h265', 'h264']);
	});

	it('a rejecting probe string counts as unsupported', async () => {
		const flaky: CodecProbe = async ({ codec }) => {
			if (codec.startsWith('hvc1')) throw new Error('malformed');
			if (codec.startsWith('hev1')) return { supported: false };
			return { supported: true };
		};
		expect(
			(await probeReelSupport({ codecProbe: flaky, powerProbe: null, userAgent: desktop })).codecs
		).toEqual(['h264']);
		expect(
			(await probeReelSupport({ codecProbe: only(['avc1']), powerProbe: null })).codecs
		).toEqual(['h264']);
	});

	it('answers "no WebCodecs" without touching anything', async () => {
		expect(await probeReelSupport({ codecProbe: null, userAgent: android })).toEqual({
			webcodecs: false,
			codecs: [],
			preferSoftware: true
		});
	});

	it('bounds an unanswered probe with the timeout', async () => {
		vi.useFakeTimers();
		const never: CodecProbe = () => new Promise(() => {});
		const pending = probeReelSupport({ codecProbe: never, powerProbe: null, timeoutMs: 100 });
		await vi.advanceTimersByTimeAsync(101);
		expect((await pending).codecs).toEqual([]);
	});
});
