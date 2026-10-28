export {
	REEL_TAIL_BYTES,
	REEL_TRAILER_BYTES,
	assembleReel,
	bytesForFrame,
	markerRange,
	maxDecodableFrame,
	parseHeader,
	parseHeaderFromTail,
	parseTrailer,
	sampleView
} from './container';
export type { ReelChunkType, ReelFrameMeta, ReelHeader, ReelMarker } from './container';
export { parseContentRange, parseContentRangeTotal } from './http';

import type { ReelHeader } from './container';

/**
 * Decoder configs to try, best first: the hardware preference and the low-latency hint
 * together, then each alone, then neither. `hardwareAcceleration` defaults to
 * `'prefer-hardware'`. AV1 configs carry no `description`.
 */
export function decoderConfigCandidates(
	header: ReelHeader,
	hardwareAcceleration: HardwareAcceleration = 'prefer-hardware'
): VideoDecoderConfig[] {
	const base: VideoDecoderConfig = {
		codec: header.codec,
		codedWidth: header.width,
		codedHeight: header.height,
		colorSpace: {
			primaries: 'bt709',
			transfer: 'bt709',
			matrix: 'bt709',
			fullRange: header.fullRange ?? false
		}
	};
	if (!header.codec.startsWith('av01')) {
		base.description = decodeBase64(header.description);
	}
	return [
		{ ...base, hardwareAcceleration, optimizeForLatency: true },
		{ ...base, hardwareAcceleration },
		{ ...base, optimizeForLatency: true },
		{ ...base }
	];
}

export function decodeBase64(input: string): Uint8Array {
	const binary = atob(input);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/** Clamp `value` to `0..total - 1` without rounding it. A non-finite `value` gives 0. */
export function clampIndex(value: number, total: number): number {
	const max = Math.max(0, total - 1);
	if (!Number.isFinite(value)) return 0;
	return value < 0 ? 0 : value > max ? max : value;
}
