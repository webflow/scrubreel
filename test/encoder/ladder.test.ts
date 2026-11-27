/**
 * The whole ladder against a synthetic master. Needs ffmpeg with libx264 on
 * the machine; h265/av1 rungs are exercised only when their encoders exist.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { availableEncoders, probeStream, resolveTools, type Tools } from '../../src/encoder/ffmpeg';
import { encodeLadder } from '../../src/encoder/encode';
import { buildManifest, readReelHeader } from '../../src/encoder/manifest';
import { muxReel } from '../../src/encoder/mux';
import { parseHeader } from '../../src/container';

const exec = promisify(execFile);

async function findTools(): Promise<Tools | null> {
	try {
		const tools = await resolveTools();
		await exec(tools.ffmpeg, ['-version']);
		await exec(tools.ffprobe, ['-version']);
		return tools;
	} catch {
		return null;
	}
}

const tools = await findTools();

describe.skipIf(!tools)('encodeLadder', () => {
	let dir: string;
	let master: string;
	let codecs: Array<'h264' | 'h265' | 'av1'>;

	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), 'scrubreel-ladder-'));
		master = join(dir, 'master.mp4');
		await exec(tools!.ffmpeg, [
			'-hide_banner',
			'-v',
			'error',
			'-y',
			'-f',
			'lavfi',
			'-i',
			'testsrc2=size=128x72:rate=24:duration=1',
			'-c:v',
			'libx264',
			'-crf',
			'10',
			'-pix_fmt',
			'yuv420p',
			master
		]);
		const have = await availableEncoders(tools!.ffmpeg, ['libx264', 'libx265', 'libsvtav1']);
		codecs = (['h264', 'h265', 'av1'] as const).filter((c) =>
			have.has({ h264: 'libx264', h265: 'libx265', av1: 'libsvtav1' }[c])
		);
		expect(codecs).toContain('h264');
	});

	afterAll(async () => {
		if (dir) await rm(dir, { recursive: true, force: true });
	});

	it('encodes every rung, the posters and the manifest', async () => {
		const out = join(dir, 'reels');
		const result = await encodeLadder({
			reels: [
				{ id: 'demo', source: master },
				{ id: 'back', source: master, reverse: true, crf: 30 }
			],
			out,
			widths: [128, 64],
			gops: [4, 2],
			codecs,
			// 72 wide, not 36: x265 on x86-64 (BtbN's builds of 4.1 to 4.3, at least) overruns
			// its heap on a frame narrower than its 64 px CTU, and glibc aborts the encode.
			portrait: { width: 72, height: 128 },
			markers: [{ name: 'mid', start: 10, end: 14 }],
			tools: undefined,
			ffmpeg: tools!.ffmpeg,
			ffprobe: tools!.ffprobe
		} as Parameters<typeof encodeLadder>[0]);

		const names = (await readdir(out)).sort();
		// 2 reels × (2 widths + 1 portrait) × codecs
		const reels = names.filter((n) => n.endsWith('.reel'));
		expect(reels).toHaveLength(2 * 3 * codecs.length);
		expect(result.files).toHaveLength(reels.length);

		for (const name of reels) {
			const header = await readReelHeader(join(out, name));
			expect(header.totalFrames).toBe(24);
			expect(header.fullRange).toBe(false);
			const gop = Number(header.gop);
			// Keyframes every GOP, plus one forced at the marker start; nothing else.
			expect(header.markers).toEqual([{ name: 'mid', start: 10, end: 14 }]);
			expect(header.frames[10].ty).toBe('key');
			header.frames.forEach((f, i) => {
				if (i % gop === 0 || i === 10) return;
				if (i > 10 && (i - 10) % gop === 0) return; // x264 restarts its cadence from a forced key
				expect(f.ty, `${name} frame ${i}`).toBe('delta');
			});
			if (name.includes('-128-')) expect([header.width, header.height]).toEqual([128, 72]);
			if (name.includes('-64-')) expect([header.width, header.height]).toEqual([64, 36]);
			if (name.includes('-72x128-')) expect([header.width, header.height]).toEqual([72, 128]);
			// The level is the encoder's own pick, the lowest that fits these tiny rungs, not a
			// forced 5.1 (avc1.xxxx33, hvc1.….L153) that decoders capped at 4.1 refuse.
			if (header.codec.startsWith('avc1.')) {
				expect(parseInt(header.codec.slice(-2), 16), name).toBeLessThan(0x1f);
			}
			if (header.codec.startsWith('hvc1.')) {
				expect(Number(/\.L(\d+)/.exec(header.codec)?.[1]), name).toBeLessThan(93);
			}
			// The whole file round-trips through the reader too.
			expect(parseHeader(new Uint8Array(await readFile(join(out, name))))).toEqual(header);
		}

		// Posters: the legacy pair, the 64 pair and the portrait pair per reel.
		for (const id of ['demo', 'back']) {
			for (const n of [
				`${id}-poster.jpg`,
				`${id}-poster-end.jpg`,
				`${id}-poster-64.jpg`,
				`${id}-poster-end-64.jpg`,
				`${id}-poster-72x128.jpg`,
				`${id}-poster-end-72x128.jpg`
			]) {
				expect(existsSync(join(out, n)), n).toBe(true);
			}
			const first = await readFile(join(out, `${id}-poster.jpg`));
			const last = await readFile(join(out, `${id}-poster-end.jpg`));
			expect(first.equals(last)).toBe(false);
		}

		// The manifest names everything with a content hash and measured bytes.
		const manifest = JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'));
		expect(manifest).toEqual(result.manifest);
		expect(manifest.reels.map((r: { id: string }) => r.id)).toEqual(['back', 'demo']);
		const demo = manifest.reels[1];
		expect(demo.width).toBe(128);
		expect(demo.posters).toHaveLength(3);
		expect(demo.variants).toHaveLength(3 * codecs.length);
		for (const v of demo.variants) {
			const [bare, hash] = v.file.split('?v=');
			const bytes = await readFile(join(out, bare));
			expect(v.bytes).toBe((await stat(join(out, bare))).size);
			expect(hash).toBe(createHash('sha256').update(bytes).digest('hex').slice(0, 8));
			expect([4, 2]).toContain(v.gop);
		}
		// Reversed and un-reversed reels have the same frame count but different first frames.
		const back = manifest.reels[0];
		expect(back.variants).toHaveLength(demo.variants.length);

		// Rebuilding from disk is idempotent.
		expect(await buildManifest(out)).toEqual(manifest);
	});

	it('records full range when the master is full range', async () => {
		const pc = join(dir, 'master-pc.mp4');
		await exec(tools!.ffmpeg, [
			'-hide_banner',
			'-v',
			'error',
			'-y',
			'-f',
			'lavfi',
			'-i',
			'testsrc2=size=64x36:rate=24:duration=0.5',
			'-vf',
			'scale=out_range=pc',
			'-color_range',
			'pc',
			'-c:v',
			'libx264',
			'-crf',
			'10',
			'-pix_fmt',
			'yuv420p',
			pc
		]);
		const result = await muxReel({
			input: pc,
			maxWidth: 64,
			codec: 'h264',
			gop: 4,
			crf: 26,
			tools: tools!,
			tmpDir: dir
		});
		expect(result.header?.fullRange).toBe(true);
		expect(result.header?.totalFrames).toBe(12);
		// Told to ffmpeg at the scale and at the encoder, not read back from what it wrote.
		expect(result.commands[0]).toMatch(/in_range=pc:out_range=pc/);
		expect(result.commands[0]).toMatch(/ -color_range pc /);

		// The ladder pins it on the intermediates as well: the reversed reel and
		// the portrait cuts of a full-range master come out full range, and the
		// intermediates themselves, which the posters are cut from, are flagged.
		const out = join(dir, 'pc-reels');
		const ladder = await encodeLadder({
			reels: [
				{ id: 'pc', source: pc },
				{ id: 'pcback', source: pc, reverse: true }
			],
			out,
			widths: [64],
			gops: [4],
			codecs: ['h264'],
			portrait: { width: 32, height: 64 },
			tmpDir: dir,
			ffmpeg: tools!.ffmpeg,
			ffprobe: tools!.ffprobe
		});
		expect(ladder.files).toHaveLength(4);
		for (const file of ladder.files) {
			expect((await readReelHeader(file)).fullRange, file).toBe(true);
		}
		for (const name of ['pcback-reversed.mp4', 'pc-portrait.mp4', 'pcback-portrait.mp4']) {
			const info = await probeStream(tools!.ffprobe, join(dir, name), ['color_range']);
			expect(info.color_range, name).toBe('pc');
		}
	});

	it('stacks an alpha source over its matte and writes PNG posters', async () => {
		const alpha = join(dir, 'alpha.mov');
		// A synthetic RGBA source whose alpha ramps left → right.
		await exec(tools!.ffmpeg, [
			'-hide_banner',
			'-v',
			'error',
			'-y',
			'-f',
			'lavfi',
			'-i',
			"testsrc2=size=64x36:rate=24:duration=0.5,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='255*X/W'",
			'-c:v',
			'prores_ks',
			'-profile:v',
			'4444',
			'-pix_fmt',
			'yuva444p10le',
			alpha
		]);
		const out = join(dir, 'alpha-reels');
		const result = await encodeLadder({
			reels: [{ id: 'cut', source: alpha }],
			out,
			widths: [64],
			gops: [4],
			codecs: ['h264'],
			alpha: 'stacked',
			ffmpeg: tools!.ffmpeg,
			ffprobe: tools!.ffprobe
		});
		const header = await readReelHeader(join(out, 'cut-64-h264.reel'));
		expect(header.alpha).toBe('stacked');
		expect([header.width, header.height]).toEqual([64, 72]);
		expect(header.totalFrames).toBe(12);
		expect(existsSync(join(out, 'cut-poster.png'))).toBe(true);
		expect(existsSync(join(out, 'cut-poster-end.png'))).toBe(true);
		expect(result.manifest.reels[0].alpha).toBe('stacked');
		expect(result.manifest.reels[0].poster).toMatch(/^cut-poster\.png\?v=/);
		expect(result.manifest.reels[0].width).toBe(64);
	});

	it('dry-run records the command lines and writes nothing', async () => {
		const out = join(dir, 'dry');
		const result = await encodeLadder({
			reels: [{ id: 'demo', source: master }],
			out,
			widths: [128],
			gops: [4],
			codecs: ['h264'],
			dryRun: true,
			ffmpeg: tools!.ffmpeg,
			ffprobe: tools!.ffprobe
		});
		expect(result.commands.length).toBe(3); // two posters + one encode
		expect(result.commands[2]).toMatch(/libx264 .* -g 4 /);
		// Shell-quoted, so the filter's own quotes are escaped in the rendering.
		expect(result.commands[2]).toMatch(/min\(128,iw\)/);
		expect(result.commands[2]).toMatch(/-crf 26 /);
		// An unflagged master is limited range, and the encode is told so at both ends.
		expect(result.commands[2]).toMatch(/in_range=tv:out_range=tv/);
		expect(result.commands[2]).toMatch(/ -color_range tv /);
		expect(await readdir(out).catch(() => [])).toEqual([]);
	});

	it('dry-run marks regions on the h264 and portrait rungs, and warns that AV1 ignores them', async () => {
		const warned: string[] = [];
		const result = await encodeLadder({
			reels: [{ id: 'demo', source: master }],
			out: join(dir, 'dry-roi'),
			widths: [128, 64],
			gops: [4],
			codecs: ['h264', 'av1'],
			portrait: { width: 36, height: 64 },
			roi: [{ x: 0.25, y: 0, w: 0.5, h: 1, q: -0.5 }],
			dryRun: true,
			ffmpeg: tools!.ffmpeg,
			ffprobe: tools!.ffprobe,
			log: { info: () => {}, warn: (line: string) => warned.push(line) }
		});
		const rungs = result.commands.filter((c) => / -g \d+ /.test(c));
		const h264 = rungs.filter(
			(c) => c.includes('libx264') && (c.includes('min(128,') || c.includes('min(64,'))
		);
		const av1 = rungs.filter((c) => c.includes('libsvtav1'));
		expect(h264).toHaveLength(2);
		for (const c of h264)
			expect(c).toContain('addroi=x=iw*0.25:y=ih*0:w=iw*0.5:h=ih*1:qoffset=-0.5');
		expect(av1.length).toBeGreaterThan(0);
		for (const c of av1) expect(c).not.toContain('addroi');
		// 128×72 cut to 36×64 keeps the middle 0.2813 of the width, so the region covers all of it.
		const portrait = rungs.find((c) => c.includes('libx264') && c.includes('min(36,'));
		expect(portrait).toContain('addroi=x=iw*0:y=ih*0:w=iw*1:h=ih*1:qoffset=-0.5');
		expect(warned).toEqual([
			'roi: SVT-AV1 ignores regions of interest, so the av1 rungs are encoded without them'
		]);
	});

	it('gives a region more bits in a real x264 encode', async () => {
		const sizes: number[] = [];
		for (const roi of [undefined, [{ x: 0, y: 0, w: 0.5, h: 1, q: -1 }]]) {
			const result = await muxReel({
				input: master,
				maxWidth: 128,
				codec: 'h264',
				gop: 4,
				crf: 30,
				roi,
				tools: tools!,
				tmpDir: dir
			});
			sizes.push(result.bytes);
		}
		expect(sizes[1]).toBeGreaterThan(sizes[0]);
	});

	it('dry-run pins a forced range on the intermediates too, and leaves the posters alone', async () => {
		const result = await encodeLadder({
			reels: [{ id: 'demo', source: master, reverse: true }],
			out: join(dir, 'dry-pc'),
			widths: [128],
			gops: [4],
			codecs: ['h264'],
			portrait: { width: 36, height: 64 },
			range: 'pc',
			dryRun: true,
			ffmpeg: tools!.ffmpeg,
			ffprobe: tools!.ffprobe
		});
		// reverse, four posters, the 128 rung, the portrait cut, the portrait rung
		expect(result.commands).toHaveLength(8);
		const [reverse, ...rest] = result.commands;
		const posters = rest.slice(0, 4);
		const [rung, portrait, portraitRung] = rest.slice(4);
		expect(reverse).toMatch(/ -vf reverse,scale=in_range=pc:out_range=pc /);
		expect(reverse).toMatch(/ -color_range pc /);
		for (const poster of posters) expect(poster).not.toMatch(/range/);
		expect(rung).toMatch(/in_range=pc:out_range=pc/);
		expect(rung).toMatch(/ -color_range pc /);
		expect(portrait).toMatch(/scale=36:64:in_range=pc:out_range=pc/);
		expect(portrait).toMatch(/ -color_range pc /);
		expect(portraitRung).toMatch(/ -color_range pc /);
	});
});
