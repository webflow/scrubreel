import { assembleReel, type ReelFrameMeta, type ReelHeader, type ReelMarker } from './container';

export interface FakeReelSpec {
	frameCount?: number;
	gop?: number;
	/** Bytes per sample. */
	frameLen?: number;
	codec?: string;
	width?: number;
	height?: number;
	fps?: number;
	markers?: ReelMarker[];
	alpha?: 'stacked';
}

export interface FakeReel {
	bytes: Uint8Array;
	header: ReelHeader;
	/** Offset where the header begins == total sample bytes. */
	sampleBytes: number;
}

/** Microseconds per frame at 23.976 fps (24000/1001): the fakes' timestamp grid. */
export const FAKE_FRAME_US = 41708;

/**
 * Build a structurally valid `.reel`: `frameCount` same-length samples, a key every `gop`. Every
 * byte of a sample is its frame index + 1. Defaults: 12 frames, `gop` 4, `frameLen` 100, 64×36,
 * 24 fps, `'avc1.640028'`.
 */
export function fakeReel({
	frameCount = 12,
	gop = 4,
	frameLen = 100,
	codec = 'avc1.640028',
	width = 64,
	height = 36,
	fps = 24,
	markers,
	alpha
}: FakeReelSpec = {}): FakeReel {
	const frames: ReelFrameMeta[] = [];
	for (let i = 0; i < frameCount; i++) {
		frames.push({
			o: i * frameLen,
			l: frameLen,
			t: i * FAKE_FRAME_US,
			ty: i % gop === 0 ? 'key' : 'delta',
			i
		});
	}
	const header: ReelHeader = {
		codec,
		fps,
		totalFrames: frameCount,
		frames,
		width,
		height,
		gop,
		type: codec.startsWith('av01') ? 'av1' : 'h264',
		description: btoa('desc'),
		...(markers ? { markers } : {}),
		...(alpha ? { alpha } : {})
	};
	const sampleBytes = frameCount * frameLen;
	const samples = new Uint8Array(sampleBytes);
	for (const frame of frames) {
		samples.fill(frame.i + 1, frame.o, frame.o + frame.l);
	}
	return { bytes: assembleReel(samples, header), header, sampleBytes };
}
