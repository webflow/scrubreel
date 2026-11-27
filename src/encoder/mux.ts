import { readFile, writeFile, stat, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Movie, Sample, Track, VisualSampleEntry } from 'mp4box';
import {
	assembleReel,
	markerRange,
	type ReelFrameMeta,
	type ReelHeader,
	type ReelMarker
} from '../container';
import type { ReelCodec } from '../manifest';
import { CODEC_ARGS } from './codecs';
import { probeStream, resolveTools, type Tools } from './ffmpeg';
import { createRunner, type Runner } from './runner';

/**
 * A part of the frame that gets more bits, or fewer. `x`, `y`, `w` and `h` are fractions of the
 * frame's width and height, 0 to 1, so one region fits every rung. `q` is the quantizer offset
 * ffmpeg's `addroi` filter takes: -1 gives the region the most quality, 1 the least, 0 none.
 * x264 and x265 honor it. SVT-AV1 does not, so an AV1 rung is encoded without it.
 */
export interface RegionOfInterest {
	x: number;
	y: number;
	w: number;
	h: number;
	q: number;
}

/** Throw unless every region is inside the frame and its `q` is from -1 to 1. */
export function checkRegions(regions: RegionOfInterest[]): void {
	for (const r of regions) {
		const fractions = [r.x, r.y, r.w, r.h];
		const inside =
			fractions.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) &&
			r.w > 0 &&
			r.h > 0 &&
			r.x + r.w <= 1 + 1e-9 &&
			r.y + r.h <= 1 + 1e-9;
		if (!inside || !Number.isFinite(r.q) || r.q < -1 || r.q > 1) {
			throw new Error(
				`roi ${[r.x, r.y, r.w, r.h, r.q].join(',')}: x, y, w and h are fractions of the frame (0 to 1, x + w and y + h at most 1), and q is from -1 to 1`
			);
		}
	}
}

const fraction = (n: number) => String(Number(n.toFixed(6)));

/**
 * The `addroi` filters for `regions`, after the scale: one per region, or for stacked alpha two,
 * one on the color half and one on the matte half, so the matte's edges keep pace with the color.
 */
export function roiFilters(regions: RegionOfInterest[], alpha?: 'stacked'): string {
	const one = (x: number, y: number, w: number, h: number, q: number) =>
		`addroi=x=iw*${fraction(x)}:y=ih*${fraction(y)}:w=iw*${fraction(w)}:h=ih*${fraction(h)}:qoffset=${fraction(q)}`;
	return regions
		.flatMap((r) =>
			alpha === 'stacked'
				? [one(r.x, r.y / 2, r.w, r.h / 2, r.q), one(r.x, 0.5 + r.y / 2, r.w, r.h / 2, r.q)]
				: [one(r.x, r.y, r.w, r.h, r.q)]
		)
		.join(',');
}

/** The range an encode is pinned to and its header records: limited (`tv`) or full (`pc`). */
export type ColorRange = 'tv' | 'pc';
/** `auto` reads the input's flag; `tv`/`pc` override it. */
export type RangeMode = 'auto' | ColorRange;

export interface MuxOptions {
	input: string;
	/** Where the `.reel` is written. Without it nothing is kept but the header and the size. */
	output?: string;
	/** The width to scale down to, in pixels. A narrower source keeps its width. */
	maxWidth: number;
	codec: ReelCodec;
	/** Keyframe interval, in frames. */
	gop: number;
	/** Given to the encoder as it is: `AV1_CRF_OFFSET` is not added. */
	crf: number;
	/**
	 * 'auto' (default) reads the input's `color_range`, an unflagged input counting as limited;
	 * 'tv'/'pc' override it. The header records the result as `fullRange`.
	 */
	range?: RangeMode;
	/** Named stops, written to the header. Each start gets a keyframe (`alignKeyframes`). */
	markers?: ReelMarker[];
	/** False keeps the plain GOP cadence even with markers. Default true. */
	alignKeyframes?: boolean;
	/**
	 * The source carries alpha: each frame is encoded as the color image stacked over its matte,
	 * as luma. Frames are twice the picture's height. The header records `alpha: 'stacked'`.
	 */
	alpha?: 'stacked';
	/** Parts of the frame to give more bits, or fewer. Ignored for AV1. See `RegionOfInterest`. */
	roi?: RegionOfInterest[];
	/** Default: `resolveTools()`. */
	tools?: Tools;
	/** The runner to encode with. Its own `dryRun` then applies, not the option. */
	runner?: Runner;
	/** Where the intermediate MP4 is written. Default: the OS temp dir. */
	tmpDir?: string;
	/** Record the command line and encode nothing. Under 'auto', ffprobe still reads `input`. */
	dryRun?: boolean;
}

export interface MuxResult {
	path: string | null;
	bytes: number;
	/** Null under `dryRun`, where `bytes` is 0. */
	header: ReelHeader | null;
	/** The ffmpeg command line(s) run, or that would have run. */
	commands: string[];
}

/** The range to pin: the mode, or under `auto` the input's flag, where only `pc` is full. */
export function pinnedRange(range: RangeMode, colorRange?: string): ColorRange {
	if (range !== 'auto') return range;
	return colorRange === 'pc' ? 'pc' : 'tv';
}

/** `pinnedRange` with the input's flag read by ffprobe; `tv` and `pc` probe nothing. */
export async function resolveRange(
	range: RangeMode,
	ffprobe: string,
	input: string
): Promise<ColorRange> {
	if (range !== 'auto') return range;
	const info = await probeStream(ffprobe, input, ['color_range']);
	return pinnedRange(range, info.color_range);
}

export function scaleRange(range: ColorRange, from: ColorRange = range): string {
	return `in_range=${from}:out_range=${range}`;
}

/**
 * The ffmpeg filter for stacked alpha: color on top, the matte as luma below, both scaled to at
 * most `maxWidth` and written in `range`.
 */
export function stackedAlphaFilter(maxWidth: number, range: ColorRange): string {
	const scale = (from: ColorRange) =>
		`scale='min(${maxWidth},iw)':-2:${scaleRange(range, from)},format=yuv420p`;
	return `split[c][a];[c]${scale(range)}[c2];[a]alphaextract,${scale('pc')}[m];[c2][m]vstack`;
}

/** `-force_key_frames` for the marker starts, or nothing. */
export function keyframeArgs(markers: ReelMarker[] | undefined, align = true): string[] {
	if (!align || !markers?.length) return [];
	const starts = [...new Set(markers.map((m) => markerRange(m)[0]).filter((n) => n > 0))].sort(
		(a, b) => a - b
	);
	if (!starts.length) return [];
	return ['-force_key_frames', `expr:${starts.map((n) => `eq(n,${n})`).join('+')}`];
}

/** ffmpeg arguments for the MP4 `mp4ToReel` reads. `range` is the pinned one (`resolveRange`). */
export function encodeArgs(
	input: string,
	output: string,
	{
		maxWidth,
		codec,
		gop,
		crf,
		range,
		markers,
		alignKeyframes,
		alpha,
		roi
	}: Pick<
		MuxOptions,
		'maxWidth' | 'codec' | 'gop' | 'crf' | 'markers' | 'alignKeyframes' | 'alpha' | 'roi'
	> & {
		range: ColorRange;
	}
): string[] {
	const scale =
		alpha === 'stacked'
			? stackedAlphaFilter(maxWidth, range)
			: `scale='min(${maxWidth},iw)':-2:${scaleRange(range)}`;
	const regions = codec === 'av1' || !roi?.length ? '' : `,${roiFilters(roi, alpha)}`;
	return [
		'-i',
		input,
		...CODEC_ARGS[codec],
		'-vf',
		scale + regions,
		...keyframeArgs(markers, alignKeyframes ?? true),
		'-crf',
		String(crf),
		'-map_metadata',
		'-1',
		'-pix_fmt',
		'yuv420p',
		'-color_range',
		range,
		'-g',
		String(gop),
		'-movflags',
		'+faststart',
		'-an',
		output
	];
}

interface VideoTrack extends Track {
	codec: string;
	duration: number;
}

type Mp4box = typeof import('mp4box');
let mp4box: Mp4box | null = null;

/** Load the `mp4box` package, or throw the install hint. Encoding needs it; nothing else does. */
export function requireMp4box(): Mp4box {
	if (mp4box) return mp4box;
	try {
		mp4box = createRequire(import.meta.url)('mp4box') as Mp4box;
	} catch (error) {
		if ((error as { code?: string }).code !== 'MODULE_NOT_FOUND') throw error;
		throw new Error('scrubreel: encoding needs mp4box; install it with `npm i -D mp4box`');
	}
	return mp4box;
}

/**
 * Build a `.reel` from an MP4's first video track. Every sample must decode to exactly one
 * frame (no B-frames, no hidden alt-refs), as `encodeArgs` ensures. Throws when the MP4 has no
 * video track or no `avcC`, `hvcC` or `av1C` box, and when the `mp4box` package is not installed.
 */
export function mp4ToReel(
	mp4: Uint8Array,
	meta: {
		type: ReelCodec;
		gop: number;
		fullRange: boolean;
		markers?: ReelMarker[];
		alpha?: 'stacked';
	}
): { bytes: Uint8Array; header: ReelHeader } {
	const { createFile, DataStream, Endianness, MP4BoxBuffer } = requireMp4box();
	const file = createFile();
	let track: VideoTrack | null = null;
	let description: string | null = null;
	const chunks: Uint8Array[] = [];
	const frames: ReelFrameMeta[] = [];
	let offset = 0;
	let error: string | null = null;

	file.onError = (module, message) => {
		error = `${module}: ${message}`;
	};
	file.onReady = (info: Movie) => {
		const video = info.videoTracks[0] as VideoTrack | undefined;
		if (!video) {
			error = 'no video track';
			return;
		}
		track = video;
		const trak = file.getTrackById(video.id);
		const entry = trak.mdia.minf.stbl.stsd.entries[0] as VisualSampleEntry;
		const box = entry.hvcC ?? entry.avcC ?? entry.av1C;
		if (!box) {
			error = 'missing codec configuration box (expected hvcC, avcC or av1C)';
			return;
		}
		const stream = new DataStream(undefined, 0, Endianness.BIG_ENDIAN);
		box.write(stream as never);
		const payload = new Uint8Array(stream.buffer, 8);
		description = Buffer.from(payload).toString('base64');
		file.setExtractionOptions(video.id, undefined, { nbSamples: video.nb_samples });
		file.start();
	};
	file.onSamples = (_id, _user, samples: Sample[]) => {
		for (const sample of samples) {
			const data = sample.data;
			if (!data) continue;
			const chunk = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
			chunks.push(chunk);
			frames.push({
				o: offset,
				l: chunk.byteLength,
				t: Math.round((sample.cts / sample.timescale) * 1_000_000),
				ty: sample.is_sync ? 'key' : 'delta',
				i: frames.length
			});
			offset += chunk.byteLength;
		}
	};

	const buffer = mp4.buffer.slice(mp4.byteOffset, mp4.byteOffset + mp4.byteLength) as ArrayBuffer;
	file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(buffer, 0), true);
	file.flush();

	if (error) throw new Error(`scrubreel: ${error}`);
	if (!track || !description) throw new Error('scrubreel: mp4 parse produced no track');
	const video = track as VideoTrack;
	if (frames.length !== video.nb_samples) {
		throw new Error(`scrubreel: extracted ${frames.length} of ${video.nb_samples} samples`);
	}

	const samples = new Uint8Array(offset);
	let at = 0;
	for (const chunk of chunks) {
		samples.set(chunk, at);
		at += chunk.byteLength;
	}
	const header: ReelHeader = {
		codec: video.codec,
		fps: video.nb_samples / (video.duration / video.timescale),
		totalFrames: video.nb_samples,
		frames,
		width: video.video?.width ?? 0,
		height: video.video?.height ?? 0,
		gop: meta.gop,
		type: meta.type,
		description,
		fullRange: meta.fullRange
	};
	if (meta.markers?.length) {
		header.markers = [...meta.markers]
			.map((m) => {
				const [start, end] = markerRange(m);
				return end === start ? { name: m.name, start } : { name: m.name, start, end };
			})
			.sort((a, b) => a.start - b.start);
	}
	if (meta.alpha) header.alpha = meta.alpha;
	return { bytes: assembleReel(samples, header), header };
}

/** Encode `input` to a `.reel`, writing it when `output` is given. Needs the `mp4box` package. */
export async function muxReel(options: MuxOptions): Promise<MuxResult> {
	if (options.roi) checkRegions(options.roi);
	const tools = options.tools ?? (await resolveTools());
	const runner = options.runner ?? createRunner(tools, options.dryRun);
	if (!runner.dryRun) requireMp4box();
	const range = await resolveRange(options.range ?? 'auto', tools.ffprobe, options.input);
	const tmp = join(
		options.tmpDir ?? tmpdir(),
		`scrubreel-${Math.random().toString(36).slice(2, 12)}.mp4`
	);
	const before = runner.commands.length;
	await runner.ffmpeg(encodeArgs(options.input, tmp, { ...options, range }));
	const commands = runner.commands.slice(before);
	if (runner.dryRun) return { path: options.output ?? null, bytes: 0, header: null, commands };

	try {
		const mp4 = new Uint8Array(await readFile(tmp));
		const { bytes, header } = mp4ToReel(mp4, {
			type: options.codec,
			gop: options.gop,
			fullRange: range === 'pc',
			markers: options.markers,
			alpha: options.alpha
		});
		if (options.output) await writeFile(options.output, bytes);
		return {
			path: options.output ?? null,
			bytes: options.output ? (await stat(options.output)).size : bytes.byteLength,
			header,
			commands
		};
	} finally {
		await unlink(tmp).catch(() => {});
	}
}
