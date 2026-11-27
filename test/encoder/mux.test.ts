import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseHeader, sampleView } from '../../src/container';
import { portraitRegions } from '../../src/encoder/encode';
import {
	checkRegions,
	encodeArgs,
	keyframeArgs,
	mp4ToReel,
	pinnedRange,
	roiFilters,
	scaleRange,
	stackedAlphaFilter,
	type RegionOfInterest
} from '../../src/encoder/mux';
import { portraitFilter } from '../../src/encoder/posters';

const mp4 = new Uint8Array(readFileSync(new URL('../fixtures/tiny-h264.mp4', import.meta.url)));

describe('mp4ToReel', () => {
	it('lifts the samples and the avcC payload into a valid container', () => {
		const { bytes, header } = mp4ToReel(mp4, { type: 'h264', gop: 4, fullRange: false });
		expect(header.totalFrames).toBe(12);
		expect(header.frames).toHaveLength(12);
		expect(header.width).toBe(32);
		expect(header.height).toBe(32);
		expect(header.codec.startsWith('avc1.')).toBe(true);
		expect(header.type).toBe('h264');
		expect(header.gop).toBe(4);
		expect(header.fullRange).toBe(false);
		expect(header.fps).toBeCloseTo(24, 3);

		// Samples are contiguous from zero, keys every GOP, timestamps unique and rising.
		let at = 0;
		header.frames.forEach((frame, i) => {
			expect(frame.i).toBe(i);
			expect(frame.o).toBe(at);
			expect(frame.l).toBeGreaterThan(0);
			expect(frame.ty).toBe(i % 4 === 0 ? 'key' : 'delta');
			if (i > 0) expect(frame.t).toBeGreaterThan(header.frames[i - 1].t);
			at += frame.l;
		});
		expect(Math.round(header.frames[1].t)).toBeCloseTo(1_000_000 / 24, -2);

		// The description is the avcC payload: configurationVersion 1, no box header.
		const description = Buffer.from(header.description, 'base64');
		expect(description[0]).toBe(1);

		// And the container round-trips through the reader.
		expect(parseHeader(bytes)).toEqual(header);
		expect(sampleView(bytes, header, 0).byteLength).toBe(header.frames[0].l);
		// The first sample of an H.264 stream starts with a NAL length prefix, not zeros.
		expect(sampleView(bytes, header, 0).some((b) => b !== 0)).toBe(true);
	});

	it('records the color range it is told', () => {
		const { header } = mp4ToReel(mp4, { type: 'h264', gop: 4, fullRange: true });
		expect(header.fullRange).toBe(true);
	});
});

describe('markers and alpha', () => {
	it('forces a keyframe at every marker start, deduplicated and sorted', () => {
		expect(
			keyframeArgs([
				{ name: 'b', start: 40 },
				{ name: 'a', start: 12, end: 20 },
				{ name: 'c', start: 40 },
				{ name: 'z', start: 0 }
			])
		).toEqual(['-force_key_frames', 'expr:eq(n,12)+eq(n,40)']);
		expect(keyframeArgs([{ name: 'a', start: 12 }], false)).toEqual([]);
		expect(keyframeArgs(undefined)).toEqual([]);
		const args = encodeArgs('in.mp4', 'out.mp4', {
			maxWidth: 640,
			codec: 'h264',
			gop: 8,
			crf: 26,
			range: 'tv',
			markers: [{ name: 'a', start: 12 }]
		});
		expect(args).toContain('-force_key_frames');
		expect(args[args.indexOf('-g') + 1]).toBe('8');
	});

	it('writes sorted, normalized markers and the alpha flag into the header', () => {
		const { header } = mp4ToReel(mp4, {
			type: 'h264',
			gop: 4,
			fullRange: false,
			markers: [
				{ name: 'late', start: 8, end: 8 },
				{ name: 'early', start: 6, end: 2 }
			],
			alpha: 'stacked'
		});
		expect(header.markers).toEqual([
			{ name: 'early', start: 2, end: 6 },
			{ name: 'late', start: 8 }
		]);
		expect(header.alpha).toBe('stacked');
		const plain = mp4ToReel(mp4, { type: 'h264', gop: 4, fullRange: false });
		expect(plain.header.markers).toBeUndefined();
		expect(plain.header.alpha).toBeUndefined();
	});

	it('stacks color over the matte in one filter graph', () => {
		const filter = stackedAlphaFilter(960, 'tv');
		expect(filter).toContain('alphaextract');
		expect(filter).toContain('vstack');
		expect(
			encodeArgs('in.mov', 'out.mp4', {
				maxWidth: 960,
				codec: 'h264',
				gop: 8,
				crf: 26,
				range: 'tv',
				alpha: 'stacked'
			})
		).toContain(filter);
	});
});

describe('regions of interest', () => {
	const roi: RegionOfInterest[] = [{ x: 0.25, y: 0.1, w: 0.5, h: 0.4, q: -0.3 }];
	const filterFor = (codec: 'h264' | 'h265' | 'av1', alpha?: 'stacked') => {
		const args = encodeArgs('in.mp4', 'out.mp4', {
			maxWidth: 960,
			codec,
			gop: 8,
			crf: 26,
			range: 'tv',
			alpha,
			roi
		});
		return args[args.indexOf('-vf') + 1];
	};

	it('adds an addroi after the scale, in fractions of the frame, for h264 and h265 only', () => {
		const region = 'addroi=x=iw*0.25:y=ih*0.1:w=iw*0.5:h=ih*0.4:qoffset=-0.3';
		expect(filterFor('h264')).toBe(`scale='min(960,iw)':-2:in_range=tv:out_range=tv,${region}`);
		expect(filterFor('h265')).toMatch(new RegExp(`,${region.replace(/[*.]/g, '\\$&')}$`));
		// SVT-AV1 ignores the side data, so the AV1 command carries none.
		expect(filterFor('av1')).not.toContain('addroi');
	});

	it('marks a stacked frame twice, on the color half and on the matte half', () => {
		expect(roiFilters([{ x: 0, y: 0.2, w: 1, h: 0.4, q: -0.5 }], 'stacked')).toBe(
			'addroi=x=iw*0:y=ih*0.1:w=iw*1:h=ih*0.2:qoffset=-0.5,' +
				'addroi=x=iw*0:y=ih*0.6:w=iw*1:h=ih*0.2:qoffset=-0.5'
		);
		expect(filterFor('h264', 'stacked')).toMatch(/vstack,addroi=.*,addroi=/);
	});

	it('refuses a region outside the frame, an empty one, and a q past ±1', () => {
		expect(() => checkRegions([{ x: 0.6, y: 0, w: 0.5, h: 1, q: 0 }])).toThrow(/fractions/);
		expect(() => checkRegions([{ x: 0, y: 0, w: 0, h: 1, q: 0 }])).toThrow(/fractions/);
		expect(() => checkRegions([{ x: 0, y: 0, w: 1, h: 1, q: -2 }])).toThrow(/q is from -1 to 1/);
		expect(() => checkRegions([{ x: 0, y: 0, w: 1, h: 1, q: 1 }])).not.toThrow();
	});

	it('moves a region into the portrait crop, and drops one the crop leaves out', () => {
		// 1920×1080 cut to 540×960 keeps the middle 0.3164 of the width.
		const [kept, ...rest] = portraitRegions(
			[
				{ x: 0.4, y: 0.2, w: 0.2, h: 0.5, q: -0.4 },
				{ x: 0, y: 0, w: 0.2, h: 1, q: -0.4 }
			],
			1920,
			1080,
			{ width: 540, height: 960 }
		);
		expect(rest).toEqual([]);
		expect(kept.x).toBeCloseTo(0.18395, 4);
		expect(kept.x + kept.w).toBeCloseTo(0.81605, 4);
		expect([kept.y, kept.h, kept.q]).toEqual([0.2, 0.5, -0.4]);
		// A region wider than the crop is clipped to it.
		const [all] = portraitRegions([{ x: 0, y: 0, w: 1, h: 1, q: 0.1 }], 1920, 1080, {
			width: 540,
			height: 960
		});
		expect([all.x, all.w]).toEqual([0, 1]);
	});
});

describe('color range', () => {
	it('pins the mode, or under auto the input flag, where only an explicit pc is full', () => {
		expect(pinnedRange('auto', 'pc')).toBe('pc');
		expect(pinnedRange('auto', 'tv')).toBe('tv');
		expect(pinnedRange('auto', 'unknown')).toBe('tv');
		expect(pinnedRange('auto', undefined)).toBe('tv');
		expect(pinnedRange('pc', 'tv')).toBe('pc');
		expect(pinnedRange('tv', 'pc')).toBe('tv');
	});

	it('tells ffmpeg the range at both ends of the encode instead of asking it', () => {
		for (const range of ['tv', 'pc'] as const) {
			const args = encodeArgs('in.mp4', 'out.mp4', {
				maxWidth: 640,
				codec: 'av1',
				gop: 8,
				crf: 40,
				range
			});
			expect(args[args.indexOf('-vf') + 1]).toBe(
				`scale='min(640,iw)':-2:in_range=${range}:out_range=${range}`
			);
			expect(args[args.indexOf('-color_range') + 1]).toBe(range);
			expect(args).not.toContain('auto');
		}
		expect(scaleRange('pc')).toBe('in_range=pc:out_range=pc');
		expect(scaleRange('tv', 'pc')).toBe('in_range=pc:out_range=tv');
	});

	it('pins the stacked branches: the color as it is, the matte from full range', () => {
		expect(stackedAlphaFilter(960, 'tv')).toBe(
			"split[c][a];[c]scale='min(960,iw)':-2:in_range=tv:out_range=tv,format=yuv420p[c2];[a]alphaextract,scale='min(960,iw)':-2:in_range=pc:out_range=tv,format=yuv420p[m];[c2][m]vstack"
		);
		const pc = stackedAlphaFilter(960, 'pc');
		expect(pc).toContain('in_range=pc:out_range=pc,format=yuv420p[c2]');
		expect(pc).toContain('alphaextract,scale');
		// The conversion to yuv420p is the pinned scale's own, never one ffmpeg inserts ahead of it.
		expect(pc).not.toMatch(/format=yuv420p,scale/);
	});

	it('pins the portrait crop only where it cuts an intermediate', () => {
		expect(portraitFilter(540, 960)).toBe("crop='min(iw,ih*540/960)':ih,scale=540:960");
		expect(portraitFilter(540, 960, 'pc')).toBe(
			"crop='min(iw,ih*540/960)':ih,scale=540:960:in_range=pc:out_range=pc"
		);
	});
});
