import { describe, expect, it } from 'vitest';
import {
	bytesForFrame,
	clampIndex,
	decodeBase64,
	decoderConfigCandidates,
	maxDecodableFrame,
	parseHeaderFromTail,
	parseTrailer
} from './format';
import { fakeReel } from './testing';

describe('parseTrailer', () => {
	it('reads the little-endian header offset off the end', () => {
		const { bytes, sampleBytes } = fakeReel();
		expect(parseTrailer(bytes, bytes.byteLength)).toBe(sampleBytes);
	});

	it('works on a tail slice, not just the whole file', () => {
		const { bytes, sampleBytes } = fakeReel();
		const tail = bytes.subarray(bytes.byteLength - 16);
		expect(parseTrailer(tail, bytes.byteLength)).toBe(sampleBytes);
	});

	it('rejects offsets that cannot fit the file', () => {
		const bad = new Uint8Array(8);
		new DataView(bad.buffer).setUint32(4, 9999, true);
		expect(parseTrailer(bad, 8)).toBe(-1);
		const zero = new Uint8Array(8);
		expect(parseTrailer(zero, 8)).toBe(-1);
		expect(parseTrailer(new Uint8Array(2), 2)).toBe(-1);
	});
});

describe('parseHeaderFromTail', () => {
	it('parses the header from a sufficient tail', () => {
		const { bytes, header } = fakeReel({ frameCount: 6 });
		const parsed = parseHeaderFromTail(bytes.subarray(bytes.byteLength - 4096), bytes.byteLength);
		expect(parsed?.totalFrames).toBe(6);
		expect(parsed?.frames).toEqual(header.frames);
	});

	it('answers null when the tail stops short of the header, so fetch a longer one', () => {
		const { bytes } = fakeReel({ frameCount: 40 });
		// 8 bytes holds the trailer but never the JSON before it.
		expect(parseHeaderFromTail(bytes.subarray(bytes.byteLength - 8), bytes.byteLength)).toBeNull();
	});

	it('throws on a corrupt trailer', () => {
		const junk = new Uint8Array(64).fill(0xff);
		expect(() => parseHeaderFromTail(junk, 64)).toThrow(/E1\b/);
	});
});

describe('maxDecodableFrame', () => {
	const { header } = fakeReel({ frameCount: 5, frameLen: 10 });

	it('walks the watermark monotonically', () => {
		expect(maxDecodableFrame(header.frames, 0)).toBe(-1);
		expect(maxDecodableFrame(header.frames, 9)).toBe(-1);
		expect(maxDecodableFrame(header.frames, 10)).toBe(0);
		expect(maxDecodableFrame(header.frames, 35)).toBe(2);
		expect(maxDecodableFrame(header.frames, 50)).toBe(4);
		expect(maxDecodableFrame(header.frames, 5000)).toBe(4);
	});

	it('continues from a previous answer without revisiting', () => {
		expect(maxDecodableFrame(header.frames, 35, 2)).toBe(2);
		expect(maxDecodableFrame(header.frames, 50, 2)).toBe(4);
	});

	it('bytesForFrame is its inverse gate', () => {
		expect(bytesForFrame(header.frames, 0)).toBe(10);
		expect(bytesForFrame(header.frames, 4)).toBe(50);
		// Clamped to the last frame.
		expect(bytesForFrame(header.frames, 99)).toBe(50);
	});
});

describe('decoderConfigCandidates', () => {
	it('orders candidates from most to least demanding', () => {
		const { header } = fakeReel();
		const candidates = decoderConfigCandidates(header, 'prefer-hardware');
		expect(candidates).toHaveLength(4);
		expect(candidates[0].hardwareAcceleration).toBe('prefer-hardware');
		expect(candidates[0].optimizeForLatency).toBe(true);
		expect(candidates[1].hardwareAcceleration).toBe('prefer-hardware');
		expect(candidates[1].optimizeForLatency).toBeUndefined();
		expect(candidates[2].hardwareAcceleration).toBeUndefined();
		expect(candidates[3].optimizeForLatency).toBeUndefined();
	});

	it('carries the description for h264/h265', () => {
		const { header } = fakeReel({ codec: 'avc1.640028' });
		for (const candidate of decoderConfigCandidates(header)) {
			expect(candidate.description).toBeInstanceOf(Uint8Array);
		}
	});

	it('omits the description for AV1, whose registration does not use one', () => {
		const { header } = fakeReel({ codec: 'av01.0.08M.08' });
		for (const candidate of decoderConfigCandidates(header)) {
			expect(candidate.description).toBeUndefined();
		}
	});

	it('honors the header color range, defaulting to limited', () => {
		const { header } = fakeReel();
		expect(decoderConfigCandidates(header)[0].colorSpace?.fullRange).toBe(false);
		expect(decoderConfigCandidates({ ...header, fullRange: true })[0].colorSpace?.fullRange).toBe(
			true
		);
	});
});

describe('small pieces', () => {
	it('decodeBase64 round-trips', () => {
		expect([...decodeBase64(btoa('\x00\x01\xfe'))]).toEqual([0, 1, 254]);
	});

	it('clampIndex bounds and sanitises', () => {
		expect(clampIndex(-3, 10)).toBe(0);
		expect(clampIndex(12, 10)).toBe(9);
		expect(clampIndex(5, 10)).toBe(5);
		expect(clampIndex(NaN, 10)).toBe(0);
		expect(clampIndex(3, 0)).toBe(0);
	});
});
