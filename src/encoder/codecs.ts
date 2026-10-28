import type { ReelCodec } from '../manifest';

export const CODECS: readonly ReelCodec[] = ['h264', 'h265', 'av1'];

/** The ffmpeg encoder each codec needs; `availableEncoders` checks for them. */
export const ENCODER_NAMES: Record<ReelCodec, string> = {
	h264: 'libx264',
	h265: 'libx265',
	av1: 'libsvtav1'
};

/** Each codec's ffmpeg encoder arguments: no frame reordering, a strict GOP, fast decode. */
export const CODEC_ARGS: Record<ReelCodec, string[]> = {
	h264: [
		'-c:v',
		'libx264',
		'-tag:v',
		'avc1',
		'-refs',
		'1',
		'-sc_threshold',
		'0',
		'-bf',
		'0',
		'-level:v',
		'5.1',
		'-tune',
		'fastdecode',
		'-preset',
		'slower',
		'-profile:v',
		'main'
	],
	h265: [
		'-c:v',
		'libx265',
		'-tag:v',
		'hvc1',
		'-refs',
		'1',
		'-sc_threshold',
		'0',
		'-bf',
		'0',
		'-level:v',
		'5.1',
		'-tune',
		'fastdecode',
		'-preset',
		'slower',
		'-profile:v',
		'main'
	],
	av1: [
		'-c:v',
		'libsvtav1',
		'-preset',
		'4',
		'-svtav1-params',
		'tune=0:fast-decode=1:scd=0:pred-struct=1:enable-overlays=0'
	]
};

/**
 * The default `av1CrfOffset`. SVT-AV1's CRF scale is not x264/x265's: the same number means
 * much higher quality (and size).
 */
export const AV1_CRF_OFFSET = 14;

export function isReelCodec(value: string): value is ReelCodec {
	return (CODECS as readonly string[]).includes(value);
}
