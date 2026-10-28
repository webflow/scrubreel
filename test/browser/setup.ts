/**
 * Global setup for the browser project: encode a tiny AV1 reel for Chromium
 * to decode. Stock Playwright Chromium has no H.264/H.265 decoders; dav1d
 * decodes AV1 in software, which is enough to exercise the worker, the
 * transferred frames and the range plugin end to end.
 */

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { TestProject } from 'vitest/node';
import { availableEncoders, resolveTools } from '../../src/encoder/ffmpeg';
import { muxReel } from '../../src/encoder/mux';

const exec = promisify(execFile);

export default async function setup(project: TestProject) {
	let url: string | null = null;
	let alphaUrl: string | null = null;
	try {
		const tools = await resolveTools();
		const have = await availableEncoders(tools.ffmpeg, ['libsvtav1']);
		if (have.has('libsvtav1')) {
			const dir = join(import.meta.dirname, '.cache', 'reels');
			await mkdir(dir, { recursive: true });
			const master = join(dir, 'master.mp4');
			await exec(tools.ffmpeg, [
				'-hide_banner',
				'-v',
				'error',
				'-y',
				'-f',
				'lavfi',
				'-i',
				'testsrc2=size=64x36:rate=24:duration=1',
				'-c:v',
				'libx264',
				'-crf',
				'10',
				'-pix_fmt',
				'yuv420p',
				master
			]);
			await muxReel({
				input: master,
				output: join(dir, 'demo-64-av1.reel'),
				maxWidth: 64,
				codec: 'av1',
				gop: 4,
				crf: 40,
				tools,
				tmpDir: dir
			});
			url = '/reels/demo-64-av1.reel';
			// An RGBA source whose alpha ramps left → right, stacked over its matte.
			const alphaMaster = join(dir, 'alpha.mov');
			await exec(tools.ffmpeg, [
				'-hide_banner',
				'-v',
				'error',
				'-y',
				'-f',
				'lavfi',
				'-i',
				"testsrc2=size=64x36:rate=24:duration=1,format=rgba,geq=r='255':g='255':b='255':a='255*X/W'",
				'-c:v',
				'prores_ks',
				'-profile:v',
				'4444',
				'-pix_fmt',
				'yuva444p10le',
				alphaMaster
			]);
			await muxReel({
				input: alphaMaster,
				output: join(dir, 'alpha-64-av1.reel'),
				maxWidth: 64,
				codec: 'av1',
				gop: 4,
				crf: 30,
				alpha: 'stacked',
				tools,
				tmpDir: dir
			});
			alphaUrl = '/reels/alpha-64-av1.reel';
		} else {
			console.warn('browser project: no libsvtav1 in this ffmpeg; decode test will skip');
		}
	} catch (error) {
		console.warn('browser project: no ffmpeg; decode test will skip', error);
	}
	project.provide('scrubreelDemo', url);
	project.provide('scrubreelAlphaDemo', alphaUrl);
}
