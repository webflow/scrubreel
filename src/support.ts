import { withTimeout } from './internal/timeout';
import type { ReelCodec } from './manifest';

export interface ReelSupport {
	/** `VideoDecoder` exists here. */
	webcodecs: boolean;
	/**
	 * Decodable codecs, best first. AV1 is listed only where its decode is hardware-backed, and
	 * never on Android, unless `allowSoftwareAv1`. Empty means nothing decodes: keep the poster.
	 */
	codecs: ReelCodec[];
	/**
	 * True on Android. A session already defaults to `hardwareAcceleration: 'prefer-software'`
	 * there.
	 */
	preferSoftware: boolean;
}

/** One `isConfigSupported`-shaped probe. */
export type CodecProbe = (config: { codec: string }) => Promise<{ supported?: boolean }>;
/** A `decodingInfo`-shaped probe for the AV1 hardware gate. */
export type PowerProbe = () => Promise<{ supported?: boolean; powerEfficient?: boolean }>;

export interface ProbeOptions {
	/** Default `VideoDecoder.isConfigSupported`; null means no WebCodecs. */
	codecProbe?: CodecProbe | null;
	/**
	 * Default `navigator.mediaCapabilities.decodingInfo` on a 1080p30 AV1 stream; null means AV1
	 * decode is not hardware-backed.
	 */
	powerProbe?: PowerProbe | null;
	/** Default `navigator.userAgent`, for the Android rules. */
	userAgent?: string;
	/** Bound on the probes, ms. Past it the answer is `codecs: []`. Default 2500. */
	timeoutMs?: number;
	/** List AV1 without hardware-backed decode too, Android included. Default false. */
	allowSoftwareAv1?: boolean;
}

/**
 * The codec strings probed for each codec: one supported string is enough. A reel's own decoder
 * config comes from its header.
 */
export const CODEC_PROBES: Record<ReelCodec, string[]> = {
	av1: ['av01.0.08M.08'],
	h265: ['hvc1.1.6.L93.B0', 'hev1.1.6.L93.B0'],
	h264: ['avc1.640028', 'avc1.4D401F', 'avc1.42E01E']
};

/** The `decodingInfo` configuration the default `powerProbe` asks about: 1080p30 AV1. */
export const AV1_DECODING_PROBE = {
	type: 'file' as const,
	video: {
		contentType: 'video/mp4; codecs="av01.0.08M.08"',
		width: 1920,
		height: 1080,
		bitrate: 8_000_000,
		framerate: 30
	}
};

const defaultCodecProbe = (): CodecProbe | null =>
	typeof VideoDecoder === 'undefined' ? null : (config) => VideoDecoder.isConfigSupported(config);

const defaultPowerProbe = (): PowerProbe | null =>
	typeof navigator === 'undefined' || !navigator.mediaCapabilities
		? null
		: () => navigator.mediaCapabilities.decodingInfo(AV1_DECODING_PROBE);

const ORDER: readonly ReelCodec[] = ['av1', 'h265', 'h264'];

/**
 * What this browser can decode: whether WebCodecs exists, and which reel codecs. Never rejects: a
 * probe that fails counts as unsupported. Each call probes again, so keep the answer.
 */
export async function probeReelSupport(options: ProbeOptions = {}): Promise<ReelSupport> {
	const probe = options.codecProbe === undefined ? defaultCodecProbe() : options.codecProbe;
	const power = options.powerProbe === undefined ? defaultPowerProbe() : options.powerProbe;
	const userAgent =
		options.userAgent ?? (typeof navigator === 'undefined' ? '' : navigator.userAgent);
	const isAndroid = /android/i.test(userAgent);
	const allowSoftwareAv1 = options.allowSoftwareAv1 ?? false;

	if (!probe) return { webcodecs: false, codecs: [], preferSoftware: isAndroid };

	const codecs = await withTimeout(
		detect(probe, power, isAndroid, allowSoftwareAv1),
		options.timeoutMs ?? 2500,
		[] as ReelCodec[]
	);
	return { webcodecs: true, codecs, preferSoftware: isAndroid };
}

async function detect(
	probe: CodecProbe,
	power: PowerProbe | null,
	isAndroid: boolean,
	allowSoftwareAv1: boolean
): Promise<ReelCodec[]> {
	const hardwareAv1 = power
		? power().then(
				(info) => info.supported === true && info.powerEfficient === true,
				() => false
			)
		: Promise.resolve(false);
	const results = await Promise.all(
		ORDER.map((codec) =>
			Promise.all(
				CODEC_PROBES[codec].map((string) =>
					probe({ codec: string }).then(
						(result) => result.supported === true,
						() => false
					)
				)
			).then((answers) => answers.some(Boolean))
		)
	);
	const av1Allowed = allowSoftwareAv1 || ((await hardwareAv1) && !isAndroid);
	return ORDER.filter((codec, i) => results[i] && (codec !== 'av1' || av1Allowed));
}
