import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;

export interface Tools {
	ffmpeg: string;
	ffprobe: string;
}

async function optionalPackage(name: string): Promise<string | null> {
	try {
		const mod = (await import(name)) as { default?: unknown; path?: unknown };
		const value = mod.default ?? mod.path ?? mod;
		if (typeof value === 'string') return value;
		if (
			value &&
			typeof value === 'object' &&
			typeof (value as { path?: unknown }).path === 'string'
		) {
			return (value as { path: string }).path;
		}
	} catch {
		/* not installed */
	}
	return null;
}

/** `explicit`, else `FFMPEG_PATH`, else `ffmpeg-static` when installed, else `ffmpeg` on PATH. */
export async function resolveFfmpeg(explicit?: string): Promise<string> {
	if (explicit) return explicit;
	if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH;
	return (await optionalPackage('ffmpeg-static')) ?? 'ffmpeg';
}

/**
 * `explicit`, else `FFPROBE_PATH`, else `ffprobe-static` when installed, else an `ffprobe` found
 * beside `ffmpeg`, else `ffprobe` on PATH.
 */
export async function resolveFfprobe(explicit?: string, ffmpeg?: string): Promise<string> {
	if (explicit) return explicit;
	if (process.env.FFPROBE_PATH) return process.env.FFPROBE_PATH;
	const packaged = await optionalPackage('ffprobe-static');
	if (packaged) return packaged;
	if (ffmpeg && ffmpeg.includes('/')) {
		const sibling = join(dirname(ffmpeg), 'ffprobe');
		if (existsSync(sibling)) return sibling;
	}
	return 'ffprobe';
}

/** `resolveFfmpeg` and `resolveFfprobe` together. Neither checks that the binary exists. */
export async function resolveTools(
	explicit: { ffmpeg?: string; ffprobe?: string } = {}
): Promise<Tools> {
	const ffmpeg = await resolveFfmpeg(explicit.ffmpeg);
	const ffprobe = await resolveFfprobe(explicit.ffprobe, ffmpeg);
	return { ffmpeg, ffprobe };
}

export async function runFfmpeg(ffmpeg: string, args: string[]): Promise<void> {
	try {
		await exec(ffmpeg, ['-hide_banner', '-v', 'error', '-y', ...args], { maxBuffer: MAX_BUFFER });
	} catch (error) {
		const stderr = (error as { stderr?: string }).stderr ?? '';
		throw new Error(`ffmpeg failed: ${ffmpeg} ${args.join(' ')}\n${stderr}`.trim());
	}
}

export function commandLine(bin: string, args: string[]): string {
	const quote = (a: string) => (/^[\w./:=,+@%-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);
	return [bin, '-hide_banner', '-v', 'error', '-y', ...args].map(quote).join(' ');
}

/**
 * `stream=a,b,c` of the first video stream, as a key → value map of ffprobe's strings. A field
 * it has no value for reads `N/A` or `unknown`. A file with no video stream gives an empty map.
 */
export async function probeStream(
	ffprobe: string,
	file: string,
	fields: string[]
): Promise<Record<string, string>> {
	const { stdout } = await exec(
		ffprobe,
		[
			'-v',
			'error',
			'-select_streams',
			'v:0',
			'-show_entries',
			`stream=${fields.join(',')}`,
			'-of',
			'default=noprint_wrappers=1',
			file
		],
		{ maxBuffer: MAX_BUFFER }
	).catch((error: { stderr?: string }) => {
		throw new Error(`ffprobe failed on ${file}\n${error.stderr ?? ''}`.trim());
	});
	const out: Record<string, string> = {};
	for (const line of stdout.split('\n')) {
		const eq = line.indexOf('=');
		if (eq > 0) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
	}
	return out;
}

/** Frame count of the first video stream, counted when the container does not say. */
export async function countFrames(ffprobe: string, file: string): Promise<number> {
	const quick = await probeStream(ffprobe, file, ['nb_frames']);
	const n = Number(quick.nb_frames);
	if (Number.isFinite(n) && n > 0) return n;
	const { stdout } = await exec(
		ffprobe,
		[
			'-v',
			'error',
			'-select_streams',
			'v:0',
			'-count_frames',
			'-show_entries',
			'stream=nb_read_frames',
			'-of',
			'default=noprint_wrappers=1:nokey=1',
			file
		],
		{ maxBuffer: MAX_BUFFER }
	);
	const counted = Number(stdout.trim());
	if (!Number.isFinite(counted) || counted <= 0) throw new Error(`cannot count frames in ${file}`);
	return counted;
}

/** Width and height of the first video stream. */
export async function probeSize(
	ffprobe: string,
	file: string
): Promise<{ width: number; height: number }> {
	const info = await probeStream(ffprobe, file, ['width', 'height']);
	return { width: Number(info.width), height: Number(info.height) };
}

/** Which of the named encoders this ffmpeg build carries. */
export async function availableEncoders(ffmpeg: string, names: string[]): Promise<Set<string>> {
	const { stdout } = await exec(ffmpeg, ['-hide_banner', '-encoders'], { maxBuffer: MAX_BUFFER });
	return new Set(names.filter((name) => new RegExp(`\\s${name}\\s`).test(stdout)));
}
