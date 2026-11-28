import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { ReelMarker } from '../container';
import type { ReelCodec, ReelManifest } from '../manifest';
import { AV1_CRF_OFFSET, CODECS, ENCODER_NAMES } from './codecs';
import { availableEncoders, countFrames, probeStream, resolveTools } from './ffmpeg';
import { buildManifest, writeManifest } from './manifest';
import {
	checkRegions,
	muxReel,
	requireMp4box,
	resolveRange,
	scaleRange,
	type ColorRange,
	type RangeMode,
	type RegionOfInterest
} from './mux';
import { portraitFilter, renderPosters } from './posters';
import { createRunner, silentLogger, type Logger } from './runner';

export interface LadderReel {
	/** Names the reel's files. Letters, digits and underscores, unique: anything else throws. */
	id: string;
	source: string;
	/** Encode the source played backwards: a reel that ends on its opening frame. */
	reverse?: boolean;
	/** Overrides the ladder's `crf` for this reel. */
	crf?: number;
	/** Named stops for this reel, in addition to the ladder's. */
	markers?: ReelMarker[];
}

export interface LadderOptions {
	reels: LadderReel[];
	/** The output directory. Its manifest is built by `buildManifest` from every file in it. */
	out: string;
	/** Pixels, widest first. A width past the source's is not upscaled. Default 1800 1280 960. */
	widths?: number[];
	/**
	 * Keyframe intervals in frames, paired positionally with `widths`; the last value repeats.
	 * A shorter one makes a backward scrub step cheaper and the file larger. Default 10 8 6.
	 */
	gops?: number[];
	/**
	 * Default h264 h265 av1. One whose encoder this ffmpeg lacks is skipped with a warning to
	 * `log`; an encoder that rejects the encode throws.
	 */
	codecs?: ReelCodec[];
	/** Default 26. */
	crf?: number;
	/** Added to CRF for AV1. Default 14. See `AV1_CRF_OFFSET`. */
	av1CrfOffset?: number;
	/**
	 * A portrait rung per codec: a centered full-height crop at this size. `gop` defaults to the
	 * last of `gops`.
	 */
	portrait?: { width: number; height: number; gop?: number };
	/** Skip the landscape encodes; posters, the portrait rung and the manifest still run. */
	portraitOnly?: boolean;
	/** As `MuxOptions.range`, read once per reel. Default 'auto'. */
	range?: RangeMode;
	/** Named stops for every reel; a keyframe is forced at each start. */
	markers?: ReelMarker[];
	/** False keeps the plain GOP cadence even with markers. Default true. */
	alignKeyframes?: boolean;
	/** Sources carry alpha: encode stacked color-over-matte frames and PNG posters. */
	alpha?: 'stacked';
	/**
	 * Parts of the frame to give more bits, or fewer, on every h264 and h265 rung. The portrait
	 * rung gets each region where the centered crop puts it, and none that falls outside the crop.
	 * SVT-AV1 ignores regions, so the AV1 rungs are encoded without them, with a warning to `log`.
	 * See `RegionOfInterest`.
	 */
	roi?: RegionOfInterest[];
	/** JPEG `-q:v`. Default 5. */
	posterQuality?: number;
	/** `?v=<hash8>` on every manifest file name. Default true. */
	cachebust?: boolean;
	/** Default 'manifest.json'. */
	manifestName?: string;
	/**
	 * Record the ffmpeg command lines and encode nothing. ffprobe still reads every source.
	 * ffmpeg is never run, so no codec is skipped.
	 */
	dryRun?: boolean;
	/** For intermediates. Default: a fresh directory under the OS temp dir, removed afterwards. */
	tmpDir?: string;
	/** Default: as `resolveFfmpeg` finds it. */
	ffmpeg?: string;
	/** Default: as `resolveFfprobe` finds it. */
	ffprobe?: string;
	/** Progress and warnings. Default `silentLogger`. */
	log?: Logger;
}

export interface LadderResult {
	/** Empty under `dryRun`. */
	manifest: ReelManifest;
	/** The ffmpeg command lines, in order: run, or under `dryRun` only recorded. */
	commands: string[];
	/** Every `.reel` written. Under `dryRun`, the paths that would be written. */
	files: string[];
}

export const DEFAULT_WIDTHS = [1800, 1280, 960];
export const DEFAULT_GOPS = [10, 8, 6];
export const DEFAULT_CRF = 26;

/**
 * `regions`, given as fractions of a `sourceWidth`×`sourceHeight` frame, as fractions of the
 * centered full-height crop the portrait rung is cut to. A region outside the crop is dropped.
 */
export function portraitRegions(
	regions: RegionOfInterest[],
	sourceWidth: number,
	sourceHeight: number,
	portrait: { width: number; height: number }
): RegionOfInterest[] {
	const kept = Math.min(1, ((sourceHeight / sourceWidth) * portrait.width) / portrait.height);
	const offset = (1 - kept) / 2;
	const out: RegionOfInterest[] = [];
	for (const r of regions) {
		const from = Math.max(0, (r.x - offset) / kept);
		const to = Math.min(1, (r.x + r.w - offset) / kept);
		if (to > from) out.push({ ...r, x: from, w: to - from });
	}
	return out;
}

/** The GOP paired with a width; the last GOP repeats for any width past the list. */
export function gopFor(width: number, widths: number[], gops: number[]): number {
	const i = widths.indexOf(width);
	return gops[i] ?? gops[gops.length - 1];
}

const mb = (n: number) => `${(n / 1_000_000).toFixed(2)} MB`;

/**
 * Encode the whole ladder into `out`: every reel's posters, each rung, and the manifest, which is
 * written last. Needs the `mp4box` package, unless `dryRun`, and throws before any ffmpeg run
 * without it.
 */
export async function encodeLadder(options: LadderOptions): Promise<LadderResult> {
	const log = options.log ?? silentLogger;
	const widths = options.widths ?? DEFAULT_WIDTHS;
	const gops = options.gops ?? DEFAULT_GOPS;
	const crf = options.crf ?? DEFAULT_CRF;
	const av1Offset = options.av1CrfOffset ?? AV1_CRF_OFFSET;
	const dryRun = options.dryRun ?? false;
	const range = options.range ?? 'auto';

	for (const reel of options.reels) {
		if (!/^[A-Za-z0-9_]+$/.test(reel.id)) {
			throw new Error(`reel id "${reel.id}" must be letters, digits and underscores`);
		}
	}
	if (new Set(options.reels.map((r) => r.id)).size !== options.reels.length) {
		throw new Error('reel ids must be unique');
	}
	const roi = options.roi?.length ? options.roi : undefined;
	if (roi) checkRegions(roi);

	if (!dryRun) requireMp4box();
	const tools = await resolveTools({ ffmpeg: options.ffmpeg, ffprobe: options.ffprobe });
	const runner = createRunner(tools, dryRun);
	let codecs = options.codecs ?? [...CODECS];
	if (!dryRun) {
		const have = await availableEncoders(tools.ffmpeg, Object.values(ENCODER_NAMES));
		const missing = codecs.filter((c) => !have.has(ENCODER_NAMES[c]));
		for (const c of missing) log.warn(`skipping ${c}: this ffmpeg has no ${ENCODER_NAMES[c]}`);
		codecs = codecs.filter((c) => have.has(ENCODER_NAMES[c]));
	}
	if (roi && codecs.includes('av1')) {
		log.warn('roi: SVT-AV1 ignores regions of interest, so the av1 rungs are encoded without them');
	}

	await mkdir(options.out, { recursive: true });
	const ownTmp = !options.tmpDir;
	const tmp = options.tmpDir ?? (await mkdtemp(join(tmpdir(), 'scrubreel-')));
	const files: string[] = [];

	const crfFor = (reel: LadderReel, codec: ReelCodec) =>
		(reel.crf ?? crf) + (codec === 'av1' ? av1Offset : 0);
	const markersFor = (reel: LadderReel): ReelMarker[] | undefined => {
		const all = [...(options.markers ?? []), ...(reel.markers ?? [])];
		return all.length ? all : undefined;
	};
	const intermediateArgs = (input: string, filter: string, out: string, range: ColorRange) =>
		options.alpha
			? [
					'-i',
					input,
					'-vf',
					filter,
					'-an',
					'-c:v',
					'prores_ks',
					'-profile:v',
					'4444',
					'-pix_fmt',
					'yuva444p10le',
					'-color_range',
					range,
					out
				]
			: [
					'-i',
					input,
					'-vf',
					filter,
					'-an',
					'-c:v',
					'libx264',
					'-crf',
					'10',
					'-preset',
					'fast',
					'-pix_fmt',
					'yuv420p',
					'-color_range',
					range,
					out
				];
	const intermediateName = (base: string) =>
		options.alpha ? base.replace(/\.mp4$/, '.mov') : base;

	try {
		const ranges = new Map<string, ColorRange>();
		for (const reel of options.reels) {
			ranges.set(reel.id, await resolveRange(range, tools.ffprobe, reel.source));
		}
		const rangeOf = (reel: LadderReel) => ranges.get(reel.id)!;

		const inputs = new Map<string, string>();
		for (const reel of options.reels) {
			if (!reel.reverse) {
				inputs.set(reel.id, reel.source);
				continue;
			}
			const out = intermediateName(join(tmp, `${reel.id}-reversed.mp4`));
			log.info(`→ ${reel.id}: reversing ${basename(reel.source)}`);
			await runner.ffmpeg(
				intermediateArgs(
					reel.source,
					`reverse,scale=${scaleRange(rangeOf(reel))}`,
					out,
					rangeOf(reel)
				)
			);
			inputs.set(reel.id, out);
		}

		for (const reel of options.reels) {
			const input = inputs.get(reel.id)!;
			const probeTarget = dryRun && reel.reverse ? reel.source : input;
			const lastFrame = (await countFrames(tools.ffprobe, probeTarget)) - 1;
			await renderPosters(runner, {
				input,
				id: reel.id,
				outDir: options.out,
				widths,
				portrait: options.portrait,
				quality: options.posterQuality,
				format: options.alpha ? 'png' : 'jpg',
				lastFrame
			});
			log.info(`   posters  ${reel.id}`);
		}

		if (!options.portraitOnly) {
			for (const width of widths) {
				const gop = gopFor(width, widths, gops);
				for (const codec of codecs) {
					for (const reel of options.reels) {
						const output = join(options.out, `${reel.id}-${width}-${codec}.reel`);
						const c = crfFor(reel, codec);
						log.info(`→ ${reel.id} ${width}w ${codec} gop=${gop} crf=${c}`);
						const result = await muxReel({
							input: inputs.get(reel.id)!,
							output,
							maxWidth: width,
							codec,
							gop,
							crf: c,
							range: rangeOf(reel),
							markers: markersFor(reel),
							alignKeyframes: options.alignKeyframes,
							alpha: options.alpha,
							roi,
							tools,
							runner,
							tmpDir: tmp,
							dryRun
						});
						if (!dryRun) log.info(`   ${mb(result.bytes)}  ${output}`);
						files.push(output);
					}
				}
			}
		}

		if (options.portrait) {
			const { width, height } = options.portrait;
			const gop = options.portrait.gop ?? gops[gops.length - 1];
			for (const reel of options.reels) {
				let cropped: RegionOfInterest[] | undefined;
				if (roi) {
					const size = await probeStream(tools.ffprobe, reel.source, ['width', 'height']);
					cropped = portraitRegions(roi, Number(size.width), Number(size.height), {
						width,
						height
					});
				}
				const intermediate = intermediateName(join(tmp, `${reel.id}-portrait.mp4`));
				log.info(`→ ${reel.id}: portrait ${width}x${height} centered crop`);
				await runner.ffmpeg(
					intermediateArgs(
						inputs.get(reel.id)!,
						portraitFilter(width, height, rangeOf(reel)),
						intermediate,
						rangeOf(reel)
					)
				);
				for (const codec of codecs) {
					const output = join(options.out, `${reel.id}-${width}x${height}-${codec}.reel`);
					const c = crfFor(reel, codec);
					log.info(`→ ${reel.id} ${width}x${height} ${codec} gop=${gop} crf=${c}`);
					const result = await muxReel({
						input: intermediate,
						output,
						maxWidth: width,
						codec,
						gop,
						crf: c,
						range: rangeOf(reel),
						markers: markersFor(reel),
						alignKeyframes: options.alignKeyframes,
						alpha: options.alpha,
						roi: cropped,
						tools,
						runner,
						tmpDir: tmp,
						dryRun
					});
					if (!dryRun) log.info(`   ${mb(result.bytes)}  ${output}`);
					files.push(output);
				}
			}
		}

		if (dryRun) return { manifest: { reels: [] }, commands: runner.commands, files };
		const manifest = await buildManifest(options.out, {
			cachebust: options.cachebust ?? true,
			log
		});
		const path = await writeManifest(
			options.out,
			manifest,
			options.manifestName ?? 'manifest.json'
		);
		log.info(`   wrote ${path}`);
		return { manifest, commands: runner.commands, files };
	} finally {
		if (ownTmp) await rm(tmp, { recursive: true, force: true });
	}
}
