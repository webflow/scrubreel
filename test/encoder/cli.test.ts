import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invokedAs, parseCli, parseMarkerArg } from '../../src/encoder/cli';

describe('parseCli', () => {
	it('maps the encode flags, pairing GOPs with widths and CRFs with reels', async () => {
		const parsed = await parseCli([
			'encode',
			'hero=a.mp4',
			'footer=a.mp4:reverse',
			'--out',
			'dist/reels',
			'--width',
			'1800',
			'--width',
			'1280,960',
			'--gop',
			'10',
			'--gop',
			'8',
			'--codecs',
			'h264,av1',
			'--crf',
			'26',
			'--crf',
			'footer=28',
			'--portrait',
			'540x960',
			'--portrait-gop',
			'6',
			'--range',
			'pc',
			'--no-cachebust',
			'--dry-run',
			'--av1-crf-offset',
			'12',
			'--marker',
			'open=12-20',
			'--marker',
			'hero:dock=40',
			'--alpha'
		]);
		expect(parsed.command).toBe('encode');
		if (parsed.command !== 'encode') return;
		expect(parsed.options).toMatchObject({
			out: 'dist/reels',
			widths: [1800, 1280, 960],
			gops: [10, 8],
			codecs: ['h264', 'av1'],
			crf: 26,
			av1CrfOffset: 12,
			portrait: { width: 540, height: 960, gop: 6 },
			range: 'pc',
			cachebust: false,
			dryRun: true,
			markers: [{ name: 'open', start: 12, end: 20 }],
			alpha: 'stacked'
		});
		expect(parsed.options.reels).toEqual([
			{ id: 'hero', source: 'a.mp4', reverse: false, markers: [{ name: 'dock', start: 40 }] },
			{ id: 'footer', source: 'a.mp4', reverse: true, crf: 28 }
		]);
	});

	it('turns keyframe alignment off with --no-align-keyframes, and leaves it alone otherwise', async () => {
		const off = await parseCli(['encode', 'a=a.mp4', '--out', 'x', '--no-align-keyframes']);
		const unset = await parseCli(['encode', 'a=a.mp4', '--out', 'x']);
		if (off.command !== 'encode' || unset.command !== 'encode') throw new Error('expected encode');
		expect(off.options.alignKeyframes).toBe(false);
		expect(unset.options.alignKeyframes).toBeUndefined();
	});

	it('takes --roi, repeated, as fractions of the frame and a quantizer offset', async () => {
		const parsed = await parseCli([
			'encode',
			'a=a.mp4',
			'--out',
			'x',
			'--roi',
			'0.25,0.1,0.5,0.4,-0.3',
			'--roi',
			'0, 0, 1, 0.2, 0.2'
		]);
		expect(parsed.command === 'encode' && parsed.options.roi).toEqual([
			{ x: 0.25, y: 0.1, w: 0.5, h: 0.4, q: -0.3 },
			{ x: 0, y: 0, w: 1, h: 0.2, q: 0.2 }
		]);
		const mux = await parseCli(['mux', 'in.mp4', 'out.reel', '--roi', '0,0,0.5,1,-1']);
		expect(mux.command === 'mux' && mux.roi).toEqual([{ x: 0, y: 0, w: 0.5, h: 1, q: -1 }]);
		await expect(parseCli(['encode', 'a=a.mp4', '--out', 'x', '--roi', '1,2,3'])).rejects.toThrow(
			/--roi expects x,y,w,h,q/
		);
		await expect(
			parseCli(['encode', 'a=a.mp4', '--out', 'x', '--roi', '0.8,0,0.5,1,0'])
		).rejects.toThrow(/fractions of the frame/);
	});

	it('rejects malformed arguments loudly', async () => {
		await expect(parseCli(['encode', 'a.mp4', '--out', 'x'])).rejects.toThrow(/<id>=<source>/);
		await expect(parseCli(['encode', 'a=a.mp4'])).rejects.toThrow(/--out/);
		await expect(parseCli(['encode', 'a=a.mp4', '--out', 'x', '--gop', 'ten'])).rejects.toThrow(
			/--gop must be a number/
		);
		await expect(parseCli(['encode', 'a=a.mp4', '--out', 'x', '--codecs', 'vp9'])).rejects.toThrow(
			/vp9/
		);
		await expect(
			parseCli(['encode', 'a=a.mp4', '--out', 'x', '--portrait', '9:16'])
		).rejects.toThrow(/WxH/);
		await expect(parseCli(['bogus'])).rejects.toThrow(/unknown command/);
		await expect(parseCli(['encode', 'a=a.mp4', '--out', 'x', '--marker', 'nope'])).rejects.toThrow(
			/--marker/
		);
		await expect(
			parseCli(['encode', 'a=a.mp4', '--out', 'x', '--marker', 'b:x=1'])
		).rejects.toThrow(/no reel "b"/);
		expect(parseMarkerArg('a:name with space=3-9')).toEqual({
			id: 'a',
			marker: { name: 'name with space', start: 3, end: 9 }
		});
	});

	it('maps the other subcommands', async () => {
		expect(await parseCli(['manifest', 'dist', '--no-cachebust', '--name', 'ladder.json'])).toEqual(
			{
				command: 'manifest',
				dir: 'dist',
				cachebust: false,
				name: 'ladder.json'
			}
		);
		expect(await parseCli(['mux', 'in.mp4', 'out.reel', '--codec', 'av1', '--gop', '6'])).toEqual({
			command: 'mux',
			input: 'in.mp4',
			output: 'out.reel',
			width: 1080,
			codec: 'av1',
			gop: 6,
			crf: 28,
			range: 'auto'
		});
		expect(await parseCli(['inspect', 'x.reel', '--json'])).toEqual({
			command: 'inspect',
			file: 'x.reel',
			json: true,
			frames: false
		});
		expect(await parseCli(['check', 'https://example.com/x.reel'])).toEqual({
			command: 'check',
			url: 'https://example.com/x.reel'
		});
		expect(await parseCli([])).toEqual({ command: 'help' });
		expect(await parseCli(['--version'])).toEqual({ command: 'version' });
	});

	describe('--config', () => {
		let dir: string;
		beforeAll(async () => {
			dir = await mkdtemp(join(tmpdir(), 'scrubreel-cli-'));
			await writeFile(
				join(dir, 'reels.json'),
				JSON.stringify({
					out: 'from-config',
					widths: [100],
					crf: 20,
					reels: [{ id: 'a', source: 'a.mp4', reverse: true }]
				})
			);
		});
		afterAll(async () => {
			await rm(dir, { recursive: true, force: true });
		});

		it('supplies reels and defaults, and the flags win', async () => {
			const fromConfig = await parseCli(['encode', '--config', join(dir, 'reels.json')]);
			if (fromConfig.command !== 'encode') throw new Error('expected encode');
			expect(fromConfig.options.out).toBe('from-config');
			expect(fromConfig.options.widths).toEqual([100]);
			expect(fromConfig.options.crf).toBe(20);
			expect(fromConfig.options.reels).toEqual([{ id: 'a', source: 'a.mp4', reverse: true }]);

			const overridden = await parseCli([
				'encode',
				'--config',
				join(dir, 'reels.json'),
				'--width',
				'200',
				'--out',
				'elsewhere',
				'b=b.mp4'
			]);
			if (overridden.command !== 'encode') throw new Error('expected encode');
			expect(overridden.options.widths).toEqual([200]);
			expect(overridden.options.out).toBe('elsewhere');
			expect(overridden.options.reels).toEqual([{ id: 'b', source: 'b.mp4', reverse: false }]);
		});
	});
});

describe('invokedAs', () => {
	let dir: string;
	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), 'scrubreel-bin-'));
		await mkdir(join(dir, 'pkg'));
		await mkdir(join(dir, 'bin'));
		await writeFile(join(dir, 'pkg', 'cli.js'), '');
		await writeFile(join(dir, 'pkg', 'other.js'), '');
		// How npm links a package's bin, and how pnpm links the package itself.
		await symlink(join(dir, 'pkg', 'cli.js'), join(dir, 'bin', 'scrubreel'));
		await symlink(join(dir, 'pkg'), join(dir, 'linked'));
	});
	afterAll(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it('knows the script it was started as, through a symlink to the file or to its folder', () => {
		const self = pathToFileURL(join(dir, 'pkg', 'cli.js')).href;

		expect(invokedAs(join(dir, 'pkg', 'cli.js'), self)).toBe(true);
		expect(invokedAs(join(dir, 'bin', 'scrubreel'), self)).toBe(true);
		expect(invokedAs(join(dir, 'linked', 'cli.js'), self)).toBe(true);
	});

	it('is false for another script, a missing one, and none', () => {
		const self = pathToFileURL(join(dir, 'pkg', 'cli.js')).href;

		expect(invokedAs(join(dir, 'pkg', 'other.js'), self)).toBe(false);
		expect(invokedAs(join(dir, 'pkg', 'gone.js'), self)).toBe(false);
		expect(invokedAs(undefined, self)).toBe(false);
	});
});
