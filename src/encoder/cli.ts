#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pkg from '../../package.json' with { type: 'json' };
import type { ReelMarker } from '../container';
import type { ReelCodec } from '../manifest';
import { isReelCodec } from './codecs';
import { checkRange } from './check';
import {
	DEFAULT_CRF,
	DEFAULT_GOPS,
	DEFAULT_WIDTHS,
	encodeLadder,
	type LadderOptions,
	type LadderReel
} from './encode';
import { buildManifest, writeManifest } from './manifest';
import { checkRegions, muxReel, type RangeMode, type RegionOfInterest } from './mux';
import { formatReport, inspectReel } from './inspect';
import { consoleLogger, silentLogger } from './runner';

export type Command =
	| { command: 'encode'; options: LadderOptions; quiet: boolean; verbose: boolean }
	| { command: 'manifest'; dir: string; cachebust: boolean; name: string }
	| {
			command: 'mux';
			input: string;
			output: string;
			width: number;
			codec: ReelCodec;
			gop: number;
			crf: number;
			range: RangeMode;
			roi?: RegionOfInterest[];
	  }
	| { command: 'inspect'; file: string; json: boolean; frames: boolean }
	| { command: 'check'; url: string }
	| { command: 'help' }
	| { command: 'version' };

export const HELP = `scrubreel ${pkg.version}

  scrubreel encode <id>=<source>[:reverse] [...] --out <dir> [options]
      --width <n>            repeatable; default ${DEFAULT_WIDTHS.join(' ')}
      --gop <n>              repeatable, paired with --width; last repeats; default ${DEFAULT_GOPS.join(' ')}
      --codecs <list>        default h264,h265,av1 (minus what this ffmpeg lacks)
      --crf <n | id=n>       repeatable; bare = default (${DEFAULT_CRF}); id=n per reel
      --av1-crf-offset <n>   default 14
      --portrait <WxH>       add a portrait rung per codec (centered full-height crop)
      --portrait-gop <n>     default: the last --gop
      --portrait-only        skip the landscape encodes
      --range auto|tv|pc     color range: the master's (auto) or forced; pinned on every encode
      --marker [id:]name=start[-end]   a named stop; repeatable; a keyframe is forced at each start
      --no-align-keyframes   keep the plain GOP cadence even with markers
      --alpha                sources carry alpha: stacked color-over-matte frames, PNG posters
      --roi x,y,w,h,q        repeatable; a region of the frame (fractions 0..1) and its quantizer
                             offset (-1 best .. 1 worst), for the h264 and h265 rungs
      --poster-quality <q>   JPEG -q:v; default 5
      --no-cachebust         omit ?v=<hash8> from manifest file names
      --manifest-name <f>    default manifest.json
      --ffmpeg/--ffprobe <path>
      --tmp <dir>            intermediates (default: a temp dir, removed after)
      --dry-run              print every ffmpeg command, encode nothing
      --config <file.json>   encodeLadder's options as JSON, by their own names (widths, gops,
                             tmpDir, ...), plus "reels": [{ id, source, reverse, crf }]; flags win
      --quiet
  scrubreel manifest <dir> [--no-cachebust] [--name manifest.json]
  scrubreel mux <input> <output.reel> [--width 1080] [--codec h264] [--gop 5] [--crf 28] [--range auto] [--roi x,y,w,h,q]
  scrubreel inspect <file.reel> [--json] [--frames]
  scrubreel check <url>
  scrubreel --help | --version
`;

function num(value: string | undefined, name: string, fallback?: number): number {
	if (value === undefined) {
		if (fallback === undefined) throw new Error(`--${name} is required`);
		return fallback;
	}
	const n = Number(value);
	if (!Number.isFinite(n)) throw new Error(`--${name} must be a number, got "${value}"`);
	return n;
}

function list(values: string[] | undefined, name: string): number[] | undefined {
	if (!values?.length) return undefined;
	return values
		.flatMap((v) => v.split(/[\s,]+/))
		.filter(Boolean)
		.map((v) => num(v, name));
}

function parseReelArg(arg: string): LadderReel {
	const eq = arg.indexOf('=');
	if (eq <= 0) throw new Error(`expected <id>=<source>[:reverse], got "${arg}"`);
	const id = arg.slice(0, eq);
	let source = arg.slice(eq + 1);
	let reverse = false;
	if (source.endsWith(':reverse')) {
		reverse = true;
		source = source.slice(0, -':reverse'.length);
	}
	return { id, source, reverse };
}

export function parseMarkerArg(arg: string): { id?: string; marker: ReelMarker } {
	const m = /^(?:([A-Za-z0-9_]+):)?([^=]+)=(\d+)(?:-(\d+))?$/.exec(arg);
	if (!m) throw new Error(`--marker expects [id:]name=start[-end], got "${arg}"`);
	const marker: ReelMarker = { name: m[2], start: Number(m[3]) };
	if (m[4] !== undefined) marker.end = Number(m[4]);
	return m[1] ? { id: m[1], marker } : { marker };
}

export function parseRoiArg(arg: string): RegionOfInterest {
	const parts = arg.split(',').map((part) => part.trim());
	const n = parts.map(Number);
	if (
		parts.length !== 5 ||
		parts.some((part) => part === '') ||
		n.some((v) => !Number.isFinite(v))
	) {
		throw new Error(`--roi expects x,y,w,h,q, got "${arg}"`);
	}
	const region = { x: n[0], y: n[1], w: n[2], h: n[3], q: n[4] };
	checkRegions([region]);
	return region;
}

function parseRange(value: string | undefined): RangeMode {
	if (value === undefined || value === 'auto') return 'auto';
	if (value === 'tv' || value === 'pc') return value;
	throw new Error(`--range must be auto, tv or pc, got "${value}"`);
}

function parseCodecs(value: string | undefined): ReelCodec[] | undefined {
	if (!value) return undefined;
	const out: ReelCodec[] = [];
	for (const c of value.split(/[\s,]+/).filter(Boolean)) {
		if (!isReelCodec(c)) throw new Error(`unknown codec "${c}" (h264, h265, av1)`);
		out.push(c);
	}
	return out;
}

export async function parseCli(argv: string[]): Promise<Command> {
	const [command, ...rest] = argv;
	if (!command || command === '--help' || command === '-h' || command === 'help')
		return { command: 'help' };
	if (command === '--version' || command === '-v' || command === 'version')
		return { command: 'version' };

	if (command === 'encode') {
		const { values, positionals } = parseArgs({
			args: rest,
			allowPositionals: true,
			allowNegative: true,
			options: {
				out: { type: 'string' },
				width: { type: 'string', multiple: true },
				gop: { type: 'string', multiple: true },
				codecs: { type: 'string' },
				crf: { type: 'string', multiple: true },
				'av1-crf-offset': { type: 'string' },
				portrait: { type: 'string' },
				'portrait-gop': { type: 'string' },
				'portrait-only': { type: 'boolean' },
				range: { type: 'string' },
				marker: { type: 'string', multiple: true },
				'align-keyframes': { type: 'boolean' },
				alpha: { type: 'boolean' },
				roi: { type: 'string', multiple: true },
				'poster-quality': { type: 'string' },
				cachebust: { type: 'boolean' },
				'manifest-name': { type: 'string' },
				ffmpeg: { type: 'string' },
				ffprobe: { type: 'string' },
				tmp: { type: 'string' },
				'dry-run': { type: 'boolean' },
				config: { type: 'string' },
				quiet: { type: 'boolean' },
				verbose: { type: 'boolean' }
			}
		});
		const config: Partial<LadderOptions> & { reels?: LadderReel[] } = values.config
			? (JSON.parse(await readFile(values.config, 'utf8')) as Partial<LadderOptions>)
			: {};
		const reels = positionals.length ? positionals.map(parseReelArg) : (config.reels ?? []);
		let crf = config.crf;
		const perReel = new Map<string, number>();
		for (const v of values.crf ?? []) {
			const eq = v.indexOf('=');
			if (eq > 0) perReel.set(v.slice(0, eq), num(v.slice(eq + 1), 'crf'));
			else crf = num(v, 'crf');
		}
		for (const reel of reels) {
			const override = perReel.get(reel.id);
			if (override !== undefined) reel.crf = override;
		}
		const globalMarkers = [...(config.markers ?? [])];
		for (const v of values.marker ?? []) {
			const parsed = parseMarkerArg(v);
			if (parsed.id) {
				const reel = reels.find((r) => r.id === parsed.id);
				if (!reel) throw new Error(`--marker ${v}: no reel "${parsed.id}"`);
				(reel.markers ??= []).push(parsed.marker);
			} else {
				globalMarkers.push(parsed.marker);
			}
		}
		let portrait = config.portrait;
		if (values.portrait) {
			const m = /^(\d+)x(\d+)$/.exec(values.portrait);
			if (!m) throw new Error(`--portrait must be WxH, got "${values.portrait}"`);
			portrait = { width: Number(m[1]), height: Number(m[2]) };
		}
		if (portrait && values['portrait-gop']) {
			portrait = { ...portrait, gop: num(values['portrait-gop'], 'portrait-gop') };
		}
		const out = values.out ?? config.out;
		if (!out) throw new Error('--out <dir> is required');
		if (!reels.length)
			throw new Error('nothing to encode: pass <id>=<source> arguments or a --config with "reels"');
		const options: LadderOptions = {
			...config,
			reels,
			out,
			widths: list(values.width, 'width') ?? config.widths,
			gops: list(values.gop, 'gop') ?? config.gops,
			codecs: parseCodecs(values.codecs) ?? config.codecs,
			crf,
			av1CrfOffset:
				values['av1-crf-offset'] !== undefined
					? num(values['av1-crf-offset'], 'av1-crf-offset')
					: config.av1CrfOffset,
			portrait,
			portraitOnly: values['portrait-only'] ?? config.portraitOnly,
			range: values.range !== undefined ? parseRange(values.range) : config.range,
			markers: globalMarkers.length ? globalMarkers : undefined,
			alignKeyframes: values['align-keyframes'] === false ? false : config.alignKeyframes,
			alpha: values.alpha ? 'stacked' : config.alpha,
			roi: values.roi?.length ? values.roi.map(parseRoiArg) : config.roi,
			posterQuality:
				values['poster-quality'] !== undefined
					? num(values['poster-quality'], 'poster-quality')
					: config.posterQuality,
			cachebust: values.cachebust ?? config.cachebust,
			manifestName: values['manifest-name'] ?? config.manifestName,
			ffmpeg: values.ffmpeg ?? config.ffmpeg,
			ffprobe: values.ffprobe ?? config.ffprobe,
			tmpDir: values.tmp ?? config.tmpDir,
			dryRun: values['dry-run'] ?? config.dryRun
		};
		return { command: 'encode', options, quiet: !!values.quiet, verbose: !!values.verbose };
	}

	if (command === 'manifest') {
		const { values, positionals } = parseArgs({
			args: rest,
			allowPositionals: true,
			allowNegative: true,
			options: { cachebust: { type: 'boolean' }, name: { type: 'string' } }
		});
		if (!positionals[0]) throw new Error('scrubreel manifest <dir>');
		return {
			command: 'manifest',
			dir: positionals[0],
			cachebust: values.cachebust ?? true,
			name: values.name ?? 'manifest.json'
		};
	}

	if (command === 'mux') {
		const { values, positionals } = parseArgs({
			args: rest,
			allowPositionals: true,
			options: {
				width: { type: 'string' },
				codec: { type: 'string' },
				gop: { type: 'string' },
				crf: { type: 'string' },
				range: { type: 'string' },
				roi: { type: 'string', multiple: true }
			}
		});
		const [input, output] = positionals;
		if (!input || !output) throw new Error('scrubreel mux <input> <output.reel>');
		const codec = values.codec ?? 'h264';
		if (!isReelCodec(codec)) throw new Error(`unknown codec "${codec}" (h264, h265, av1)`);
		return {
			command: 'mux',
			input,
			output,
			width: num(values.width, 'width', 1080),
			codec,
			gop: num(values.gop, 'gop', 5),
			crf: num(values.crf, 'crf', 28),
			range: parseRange(values.range),
			roi: values.roi?.length ? values.roi.map(parseRoiArg) : undefined
		};
	}

	if (command === 'inspect') {
		const { values, positionals } = parseArgs({
			args: rest,
			allowPositionals: true,
			options: { json: { type: 'boolean' }, frames: { type: 'boolean' } }
		});
		if (!positionals[0]) throw new Error('scrubreel inspect <file.reel>');
		return {
			command: 'inspect',
			file: positionals[0],
			json: !!values.json,
			frames: !!values.frames
		};
	}

	if (command === 'check') {
		if (!rest[0]) throw new Error('scrubreel check <url>');
		return { command: 'check', url: rest[0] };
	}

	throw new Error(`unknown command "${command}"\n\n${HELP}`);
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
	let parsed: Command;
	try {
		parsed = await parseCli(argv);
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		return 2;
	}
	switch (parsed.command) {
		case 'help':
			console.log(HELP);
			return 0;
		case 'version':
			console.log(pkg.version);
			return 0;
		case 'encode': {
			const log = parsed.quiet ? silentLogger : consoleLogger;
			const result = await encodeLadder({ ...parsed.options, log });
			if (parsed.options.dryRun) {
				for (const line of result.commands) console.log(line);
			}
			return 0;
		}
		case 'manifest': {
			const manifest = await buildManifest(parsed.dir, {
				cachebust: parsed.cachebust,
				log: consoleLogger
			});
			const path = await writeManifest(parsed.dir, manifest, parsed.name);
			console.log(`wrote ${path}: ${manifest.reels.length} reel(s)`);
			return 0;
		}
		case 'mux': {
			const result = await muxReel({
				input: parsed.input,
				output: parsed.output,
				maxWidth: parsed.width,
				codec: parsed.codec,
				gop: parsed.gop,
				crf: parsed.crf,
				range: parsed.range,
				roi: parsed.roi
			});
			console.log(`${result.path}: ${result.bytes} bytes, ${result.header?.totalFrames} frames`);
			return 0;
		}
		case 'inspect': {
			const report = await inspectReel(parsed.file);
			console.log(
				parsed.json
					? JSON.stringify(report, null, 2)
					: formatReport(report, { frames: parsed.frames })
			);
			return 0;
		}
		case 'check': {
			const report = await checkRange(parsed.url);
			console.log(`${report.url}`);
			console.log(`  suffix range   ${report.suffix.status} ${report.suffix.contentRange ?? ''}`);
			console.log(`  bounded range  ${report.head.status} ${report.head.contentRange ?? ''}`);
			if (report.reask) {
				console.log(`  second ask     ${report.reask.status} ${report.reask.contentRange ?? ''}`);
			}
			console.log(`  accept-ranges  ${report.acceptRanges ?? '-'}`);
			console.log(`  content-type   ${report.contentType || '-'}`);
			console.log(`  encoding       ${report.contentEncoding ?? '-'}`);
			console.log(`  size           ${report.contentLength ?? '-'}`);
			console.log(
				`  cors           ${report.cors.allowOrigin ?? '-'} / expose: ${report.cors.exposeHeaders ?? '-'}`
			);
			for (const v of report.verdicts) console.log(`  · ${v}`);
			return report.suffix.ok ? 0 : 1;
		}
	}
}

export function invokedAs(script: string | undefined, self = import.meta.url): boolean {
	if (script === undefined) return false;
	try {
		return realpathSync(script) === realpathSync(fileURLToPath(self));
	} catch {
		return false;
	}
}

if (invokedAs(process.argv[1])) {
	main().then(
		(code) => process.exit(code),
		(error) => {
			// What the library reports itself is a message for the user; anything else keeps its stack.
			const own = error instanceof Error && error.message.startsWith('scrubreel: ');
			console.error(
				error instanceof Error
					? own
						? error.message
						: (error.stack ?? error.message)
					: String(error)
			);
			process.exit(1);
		}
	);
}
