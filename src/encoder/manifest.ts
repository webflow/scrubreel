import { createHash } from 'node:crypto';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
	parseHeaderFromTail,
	parseTrailer,
	REEL_TAIL_BYTES,
	type ReelHeader,
	type ReelMarker
} from '../container';
import type { PosterVariant, ReelCodec, ReelManifest, ReelSpec, ReelVariant } from '../manifest';
import { CODECS, isReelCodec } from './codecs';
import type { Logger } from './runner';
import { silentLogger } from './runner';

/** `<id>-<geometry>-<codec>.reel` or `.af`, geometry `W` (landscape) or `WxH` (portrait). */
export const REEL_NAME = /^(.+)-(\d+(?:x\d+)?)-(h264|h265|av1)\.(reel|af)$/;
/** `<id>-poster[-end][-<geometry>].jpg|png` */
export const POSTER_NAME = /^(.+?)-poster(-end)?(?:-(\d+(?:x\d+)?))?\.(jpg|png)$/;

/** `<name>?v=<hash8>`, hashed from the file's bytes. An unreadable file gives the bare name. */
export async function cachebust(file: string): Promise<string> {
	try {
		const hash = createHash('sha256')
			.update(await readFile(file))
			.digest('hex')
			.slice(0, 8);
		return `${basename(file)}?v=${hash}`;
	} catch {
		return basename(file);
	}
}

/** Read a `.reel`'s header from its tail, without reading the whole file. */
export async function readReelHeader(file: string): Promise<ReelHeader> {
	const handle = await open(file, 'r');
	try {
		const size = (await handle.stat()).size;
		let take = Math.min(REEL_TAIL_BYTES, size);
		let tail = new Uint8Array(take);
		await handle.read(tail, 0, take, size - take);
		let header = parseHeaderFromTail(tail, size);
		if (header === null) {
			const offset = parseTrailer(tail, size);
			take = size - offset;
			tail = new Uint8Array(take);
			await handle.read(tail, 0, take, offset);
			header = parseHeaderFromTail(tail, size);
		}
		if (!header) throw new Error(`scrubreel: cannot read header of ${file}`);
		return header;
	} finally {
		await handle.close();
	}
}

/** Width and height of a JPEG or a PNG, null for anything else. */
export function imageSize(bytes: Uint8Array): { width: number; height: number } | null {
	if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
		if (bytes.length < 24) return null;
		const view = new DataView(bytes.buffer, bytes.byteOffset);
		return { width: view.getUint32(16), height: view.getUint32(20) };
	}
	return jpegSize(bytes);
}

/** Width and height of a JPEG, null when the bytes hold none. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
	if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
	let i = 2;
	while (i + 9 < bytes.length) {
		if (bytes[i] !== 0xff) {
			i++;
			continue;
		}
		const marker = bytes[i + 1];
		if (marker === 0xff) {
			i++;
			continue;
		}
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			i += 2;
			continue;
		}
		const length = (bytes[i + 2] << 8) | bytes[i + 3];
		const sof =
			marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
		if (sof) {
			const height = (bytes[i + 5] << 8) | bytes[i + 6];
			const width = (bytes[i + 7] << 8) | bytes[i + 8];
			return { width, height };
		}
		if (marker === 0xda) return null;
		i += 2 + length;
	}
	return null;
}

export interface BuildManifestOptions {
	/** Append `?v=<hash8>` to every file name. Default true. */
	cachebust?: boolean;
	/** Where warnings go. Default `silentLogger`. */
	log?: Logger;
}

/**
 * The manifest for the `REEL_NAME` and `POSTER_NAME` files in `dir`, measured from the files
 * alone. A reel needs its `<id>-poster.jpg|png` to be listed. Reels come in file-name order.
 */
export async function buildManifest(
	dir: string,
	{ cachebust: bust = true, log = silentLogger }: BuildManifestOptions = {}
): Promise<ReelManifest> {
	const names = (await readdir(dir)).sort();
	const name = async (file: string) => (bust ? cachebust(file) : basename(file));

	const legacy = names
		.map((n) => POSTER_NAME.exec(n))
		.filter((m): m is RegExpExecArray => !!m && !m[2] && !m[3]);
	const ids = [...new Set(legacy.map((m) => m[1]))];

	const reels: ReelSpec[] = [];
	for (const id of ids) {
		const ext = legacy.find((m) => m[1] === id)![4];
		const posterFile = join(dir, `${id}-poster.${ext}`);
		const endFile = join(dir, `${id}-poster-end.${ext}`);
		const size = imageSize(await readFile(posterFile)) ?? { width: 0, height: 0 };
		const posters: PosterVariant[] = [
			{ ...size, poster: await name(posterFile), posterEnd: await name(endFile) }
		];
		for (const n of names) {
			const m = POSTER_NAME.exec(n);
			if (!m || m[1] !== id || m[2] || !m[3]) continue;
			const end = `${id}-poster-end-${m[3]}.${m[4]}`;
			if (!names.includes(end)) continue;
			const rung = imageSize(await readFile(join(dir, n))) ?? { width: 0, height: 0 };
			posters.push({
				...rung,
				poster: await name(join(dir, n)),
				posterEnd: await name(join(dir, end))
			});
		}

		const variants: ReelVariant[] = [];
		let markers: ReelMarker[] | undefined;
		let alpha: 'stacked' | undefined;
		for (const n of names) {
			const m = REEL_NAME.exec(n);
			if (!m || m[1] !== id) continue;
			if (m[4] === 'af') log.warn(`${n}: legacy .af extension, rename to .reel`);
			const file = join(dir, n);
			const codec = m[3] as ReelCodec;
			const header = await readReelHeader(file);
			if (isReelCodec(header.type) && header.type !== codec) {
				log.warn(`${n}: file name says ${codec} but the header says ${header.type}`);
			}
			variants.push({
				width: header.width,
				height: header.height,
				codec,
				gop: Number(header.gop),
				file: await name(file),
				bytes: (await stat(file)).size,
				...(header.alpha ? { alpha: header.alpha } : {})
			});
			if (!markers && header.markers?.length) markers = header.markers;
			if (header.alpha) alpha = header.alpha;
		}

		warnNeverPicked(id, variants, dir, log);
		reels.push({
			id,
			poster: posters[0].poster,
			posterEnd: posters[0].posterEnd,
			width: size.width,
			height: size.height,
			posters,
			variants,
			...(markers ? { markers } : {}),
			...(alpha ? { alpha } : {})
		});
	}
	return { reels };
}

/**
 * The rungs no browser picks: those at least as large as the H.264 rung of the same size. A
 * browser that decodes H.265 or AV1 decodes H.264 too, and the picker takes the smaller file.
 */
export function neverPicked(variants: ReelVariant[]): ReelVariant[] {
	return variants.filter(
		(v) =>
			v.codec !== 'h264' &&
			variants.some(
				(h) =>
					h.codec === 'h264' &&
					h.width === v.width &&
					h.height === v.height &&
					!!h.alpha === !!v.alpha &&
					h.bytes <= v.bytes
			)
	);
}

function warnNeverPicked(id: string, variants: ReelVariant[], dir: string, log: Logger): void {
	const losers = neverPicked(variants);
	if (!losers.length) return;
	const mb = (bytes: number) =>
		bytes < 1e6 ? `${Math.round(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;
	const total = variants.reduce((sum, v) => sum + v.bytes, 0);
	const codecs = CODECS.filter((c) => variants.some((v) => v.codec === c));
	const everywhere = codecs.filter((c) => {
		const sized = variants.filter(
			(v) =>
				v.codec === c &&
				variants.some((h) => h.codec === 'h264' && h.width === v.width && h.height === v.height)
		);
		return sized.length > 0 && sized.every((v) => losers.includes(v));
	});
	for (const codec of everywhere) {
		const bytes = losers.filter((v) => v.codec === codec).reduce((sum, v) => sum + v.bytes, 0);
		const keep = codecs.filter((c) => !everywhere.includes(c));
		log.warn(
			`${id}: ${codec} is larger than h264 at every size, so no browser picks it (${mb(bytes)} of ${mb(total)}). Encode again with --codecs ${keep.join(',')}`
		);
	}
	for (const v of losers.filter((l) => !everywhere.includes(l.codec))) {
		log.warn(
			`${v.file.split('?')[0]} is larger than the h264 rung of its size, so no browser picks it (${mb(v.bytes)}). Delete it and run scrubreel manifest ${dir}`
		);
	}
}

/** Write `manifest` into `dir` as `fileName`. Returns the path. Default 'manifest.json'. */
export async function writeManifest(
	dir: string,
	manifest: ReelManifest,
	fileName = 'manifest.json'
): Promise<string> {
	const path = join(dir, fileName);
	const { writeFile } = await import('node:fs/promises');
	await writeFile(path, JSON.stringify(manifest, null, 2) + '\n');
	return path;
}
