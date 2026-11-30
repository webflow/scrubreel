// Build the demo media and encode the demo ladder with the library's own encoder.
//
// The source clips are four stock aerial reels, each the widest h264 rung of
// a ladder in `.af`, which is byte for byte this package's `.reel`, so no
// master is needed: each is unwrapped back into an mp4 (a stream copy, so
// exactly the frames that shipped) and the demo ladder is cut from that. Real
// footage, so progressive loading and the landing seek have megabytes to show
// rather than kilobytes.
//
// Nothing binary is committed except the small product ladder; run `pnpm media`.
// `pnpm media --force` re-does everything, and `pnpm media --product` only the
// product and its ladder, which is drawn here rather than shot and so is the
// one thing a change to this file can alter. `SOURCE_REELS=<dir>` names the
// directory that holds the clips; it is only asked for when a master or the
// main ladder actually has to be made.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { encodeLadder, readReelHeader, resolveFfmpeg } from '@webflow/scrubreel/encoder';

const force = process.argv.includes('--force');
const forceProduct = force || process.argv.includes('--product');
// `--product` alone touches only the product, which needs none of the clips.
const productOnly = forceProduct && !force;
const log = { info: (m) => console.log(m), warn: (m) => console.warn(m) };
mkdirSync('public', { recursive: true });
const ffmpeg = await resolveFfmpeg();

// Four environments, one reel each. Every page opens one of them; the pool and
// markers pages open all four, which is what makes a per-reel readout worth
// watching.
const REELS = ['solar', 'rail', 'oil', 'urban'];

const SOURCE = process.env.SOURCE_REELS ? resolve(process.env.SOURCE_REELS) : null;
// The main ladder is cut from the masters, and its markers from their headers,
// so the clips are needed for either and for nothing else.
const needsLadder = !productOnly && (force || !existsSync('public/reels/manifest.json'));
const needsMasters =
	needsLadder || (!productOnly && REELS.some((id) => !existsSync(`public/${id}.mp4`)));
if (needsMasters && !(SOURCE && existsSync(SOURCE))) {
	console.error(
		`no reels at ${SOURCE ?? 'SOURCE_REELS'}\n` +
			`The demo media is cut from four clips: point SOURCE_REELS at the directory\n` +
			`that holds ${REELS.map((id) => `${id}-1800-h264.af`).join(', ')}.`
	);
	process.exit(1);
}

// Structural markers, the same three on every reel, so a page can name a stop
// without knowing which reel it drew. A keyframe is forced at each start, so
// landing on one costs a single decode.
const markersFor = (frames) => [
	{ name: 'intro', start: 0, end: Math.round(frames * 0.25) },
	{ name: 'middle', start: Math.round(frames / 2) },
	{ name: 'outro', start: Math.round(frames * 0.78), end: frames - 1 }
];

const START = Uint8Array.of(0, 0, 0, 1);

/** The SPS and PPS of an avcC record, each behind a start code. */
function parameterSets(avcC) {
	const view = new DataView(avcC.buffer, avcC.byteOffset, avcC.byteLength);
	const parts = [];
	let p = 5;
	const take = (count) => {
		for (let i = 0; i < count; i++) {
			const length = view.getUint16(p);
			parts.push(START, avcC.subarray(p + 2, p + 2 + length));
			p += 2 + length;
		}
	};
	take(avcC[p++] & 0x1f);
	take(avcC[p++]);
	return Buffer.concat(parts);
}

/**
 * Unwrap one `.reel` back into an mp4 master. Its samples are length-prefixed
 * AVCC, so a start code per NAL, with the parameter sets ahead of every
 * keyframe (which an elementary stream carries and a container does not), is
 * an Annex B stream ffmpeg copies straight into an mp4. Answers the header.
 */
async function master(reel, out) {
	const header = await readReelHeader(reel);
	if (existsSync(out) && !force) return header;
	if (header.type !== 'h264') throw new Error(`${reel}: expected an h264 rung, got ${header.type}`);
	console.log(`→ unwrapping ${basename(reel)} → ${out}`);
	const bytes = new Uint8Array(readFileSync(reel));
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const sets = parameterSets(Buffer.from(header.description, 'base64'));
	const parts = [];
	for (const frame of [...header.frames].sort((a, b) => a.i - b.i)) {
		if (frame.ty === 'key') parts.push(sets);
		const end = frame.o + frame.l;
		for (let p = frame.o; p + 4 <= end;) {
			const length = view.getUint32(p);
			parts.push(START, bytes.subarray(p + 4, p + 4 + length));
			p += 4 + length;
		}
	}
	const raw = join(tmpdir(), `scrubreel-demo-${basename(out)}.h264`);
	writeFileSync(raw, Buffer.concat(parts));
	try {
		execFileSync(
			ffmpeg,
			// prettier-ignore
			['-hide_banner', '-v', 'error', '-y', '-framerate', String(header.fps), '-f', 'h264',
			 '-i', raw, '-c', 'copy', '-movflags', '+faststart', out],
			{ stdio: 'inherit' }
		);
	} finally {
		rmSync(raw, { force: true });
	}
	return header;
}

const headers = new Map();
if (needsMasters) {
	for (const id of REELS)
		headers.set(id, await master(`${SOURCE}/${id}-1800-h264.af`, `public/${id}.mp4`));
}

const render = (out, args) => {
	if (existsSync(out) && !forceProduct) return;
	console.log(`→ rendering ${out}`);
	execFileSync(ffmpeg, ['-hide_banner', '-v', 'error', '-y', ...args, out], { stdio: 'inherit' });
};
// An alpha source: a product, since none of the clips carry alpha and the demo
// is about what the sink does with a matte, not what is under it. A device,
// a drawn gradient on its screen (no stock footage, so the committed ladder is
// all ours), floating and tilting over its own shadow on
// transparency, six seconds long: a 4:5 frame that fills half a screen. The
// device is 300 by 576, short enough that the HUD in the corner of the screen
// stands clear of its foot, and its screen is that less a 12 px bezel.
const rounded = (r) =>
	`255*lt(pow(max(abs(X-W/2)-(W/2-${r}),0),2)+pow(max(abs(Y-H/2)-(H/2-${r}),0),2),${r}*${r})`;
const keep = "r='r(X,Y)':g='g(X,Y)':b='b(X,Y)'";
const bob = '10*sin(2*PI*t/6)';
render('public/product.mov', [
	'-f',
	'lavfi',
	'-i',
	'gradients=s=276x552:r=30:d=6:n=3:c0=0x1b2a6b:c1=0x3fb6c9:c2=0xf2a65a:type=linear:speed=0.015:seed=7',
	'-filter_complex',
	[
		// The screen: the gradient behind rounded corners.
		`[0:v]format=rgba,geq=${keep}:a='${rounded(36)}'[screen]`,
		// The body: a dark slab, rounder still.
		`color=c=0x14181e:s=300x576:d=6:r=30,format=rgba,geq=${keep}:a='${rounded(46)}'[body]`,
		// Screen into body, room around it for the tilt and the shadow, then the tilt.
		`[body][screen]overlay=12:12:format=auto,pad=w=iw+200:h=ih+200:x=100:y=100:color=black@0,rotate=a='0.06*sin(2*PI*t/6)':c=none,split[dev][sh0]`,
		// The shadow: the device's own silhouette, black, half transparent, blurred.
		'[sh0]colorchannelmixer=rr=0:gg=0:bb=0:aa=0.45,boxblur=26:2[shadow]',
		'color=c=black@0:s=640x800:d=6:r=30,format=rgba[bg]',
		`[bg][shadow]overlay=x='(W-w)/2+26':y='(H-h)/2+40+${bob}':format=auto[bg2]`,
		`[bg2][dev]overlay=x='(W-w)/2':y='(H-h)/2+${bob}':format=auto:shortest=1[out]`
	].join(';'),
	'-map',
	'[out]',
	'-r',
	'30',
	'-c:v',
	'prores_ks',
	'-profile:v',
	'4444',
	'-pix_fmt',
	'yuva444p10le'
]);

if (needsLadder) {
	await encodeLadder({
		reels: REELS.map((id) => ({
			id,
			source: `public/${id}.mp4`,
			markers: markersFor(headers.get(id).totalFrames)
		})),
		out: 'public/reels',
		// The masters are 1800 wide, so the ladder goes that far: a 1512 CSS-pixel
		// laptop asks for 1920 and would otherwise be handed a 960 rung to upscale.
		widths: [1800, 1280, 960, 640],
		gops: [10, 8, 6, 4],
		codecs: ['h264', 'h265', 'av1'],
		crf: 24,
		// A phone's own rung: 540 covers a 375 CSS px screen at 1.44x, which a
		// 360 cut stretched across it could not. The pick lands here on any
		// portrait touch device under 700 px.
		portrait: { width: 540, height: 960, gop: 4 },
		log
	});
}
// The product reel is its own ladder: stacked frames, PNG posters.
if (forceProduct || !existsSync('public/reels-product/manifest.json')) {
	await encodeLadder({
		reels: [{ id: 'product', source: 'public/product.mov' }],
		out: 'public/reels-product',
		widths: [640],
		gops: [4],
		codecs: ['h264', 'av1'],
		crf: 24,
		alpha: 'stacked',
		log
	});
}
console.log('media ready');
