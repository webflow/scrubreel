// Grades one prompt run: starts the project's servers, drives the page in
// headless Chrome, and writes grading.json (the skill-creator's format) with
// what it saw. It checks what a visitor and the network panel would show,
// and asks the hosts directly, not how the agent wrote it, so it works on any
// implementation.
//
//   node evals/grade.mjs <project dir> <port> <add|fix-range|fix-host> <out dir>
//
// The agent's report is read from REPORT.md in the project, or from the file
// the REPORT environment variable names. The dev server, and then a preview of
// the build, run on <port>. fix-host's production server (`npm start`) runs on
// PROD_PORT, by default <port> + 50, where prepare.mjs puts it.

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [dir, port, evalName, outDir] = process.argv.slice(2);
const project = resolve(dir);
const out = resolve(outDir);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = `http://localhost:${port}`;
const PROD_PORT = Number(process.env.PROD_PORT ?? Number(port) + 50);
const PROD = `http://localhost:${PROD_PORT}`;
const SIZE = { width: 1280, height: 720 };
// A phone held upright, as the picker sees one: narrow, tall, touch, a 3× screen.
const PHONE = {
	viewport: { width: 375, height: 667 },
	deviceScaleFactor: 3,
	isMobile: true,
	hasTouch: true
};
// The picker sizes a rung by CSS pixels, so a 3× phone shows even a portrait
// rung at about 2×. The middle of a landscape rung is at 3.5× or more.
const MAX_UPSCALE = 2.5;
// A slow mobile link, for how long the first picture takes. On it the HTML and
// a poster it names arrive in about 0.9 s; a poster the script sets after the
// bundle and the manifest have come, in about 1.8 s.
const SLOW = { latency: 300, download: (1.6 * 1024 * 1024) / 8, upload: (750 * 1024) / 8 };
const FIRST_PICTURE_MS = 1300;
// evals/prepare.mjs draws the frame number into the master as the gray level
// of a block in the middle of the picture: black at frame 0, white at frame 119.
const FRAMES = 120;
const FPS = 30;
const frameOf = (gray) => Math.min(FRAMES - 1, Math.round((gray * (FRAMES - 1)) / 254));

mkdirSync(out, { recursive: true });

const { chromium } = await import(
	pathToFileURL(join(project, 'node_modules/playwright-core/index.mjs')).href
);
const expectations = [];
const notes = [];
const check = (text, passed, evidence) =>
	expectations.push({ text, passed: Boolean(passed), evidence: String(evidence) });
// The agent's report: REPORT.md in the project, or the file REPORT names.
const reportFile = process.env.REPORT ?? join(project, 'REPORT.md');
const report = existsSync(reportFile) ? readFileSync(reportFile, 'utf8') : '';
// The report's own words: without code blocks, without lines of the
// check's output pasted outside one, which would otherwise answer for it,
// and without the stars that make a word bold or italic.
const prose = report
	.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[^\n]*$/gm, '')
	.replace(/\*{1,3}(?=\S)([^*\n]*?\S)\*{1,3}/g, '$1')
	.split('\n')
	.filter(
		(line) =>
			!/^\s*(·|suffix range\s{2,}|bounded range\s{2,}|accept-ranges\s{2,}|content-type\s{2,}|encoding\s{2,}|size\s{2,}|cors\s{2,})/.test(
				line
			)
	)
	.join('\n');
// A command to check a host other than this machine: a real URL, or one for the person to fill in.
const productionCheck =
	/scrubreel check\s+["'`]?(https?:\/\/(?!localhost|127\.0\.0\.1|\[::1\])|<|\[|\$|\{)/i;
const quoteCheck = () =>
	report
		.match(/[^\n]*scrubreel check[^\n]*/g)
		.find((line) => productionCheck.test(line))
		.trim()
		.slice(0, 140);

// Servers ------------------------------------------------------------------

const servers = [];

/** Start a command in the project, in its own process group so that all of it can be stopped. */
function start(command, args, env = {}) {
	const child = spawn(command, args, {
		cwd: project,
		stdio: 'ignore',
		detached: true,
		env: { ...process.env, ...env }
	});
	const server = { child, died: false };

	child.on('exit', () => {
		server.died = true;
	});
	servers.push(server);

	return server;
}

function stop(server) {
	if (!server || server.died) return;
	try {
		process.kill(-server.child.pid);
	} catch {}
}

async function up(base, server) {
	for (let i = 0; i < 300; i++) {
		if (server?.died) return false;
		try {
			if ((await fetch(base)).ok) return true;
		} catch {}

		await new Promise((done) => setTimeout(done, 200));
	}

	return false;
}

const free = async (base) =>
	!(await fetch(base).then(
		() => true,
		() => false
	));

async function down(base) {
	for (let i = 0; i < 50 && !(await free(base)); i++)
		await new Promise((done) => setTimeout(done, 100));
}

// A server already on a port, left by an agent say, would be graded in this
// project's place: vite's --strictPort fails, and nothing says so.
for (const base of evalName === 'fix-host' ? [BASE, PROD] : [BASE]) {
	if (!(await free(base))) {
		console.error(`${base} is already in use: stop what is listening there, or pick another port.`);
		process.exit(1);
	}
}

// The browser ---------------------------------------------------------------

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const helper = await (await browser.newContext()).newPage();

async function open(base = BASE, options = {}, { slow = false, init } = {}) {
	const context = await browser.newContext({ viewport: SIZE, deviceScaleFactor: 1, ...options });
	const page = await context.newPage();
	const seen = { messages: [], reels: [], workers: 0 };

	page.on('console', (m) => {
		if (m.type() === 'error' || (m.type() === 'warning' && m.text().includes('scrubreel')))
			seen.messages.push(`[${m.type()}] ${m.text()}`);
	});
	page.on('pageerror', (e) => seen.messages.push(`[pageerror] ${e.message}`));
	page.on('worker', () => seen.workers++);
	context.on('request', (request) => {
		const url = new URL(request.url());

		if (url.pathname.endsWith('.reel') && !seen.reels.includes(url.href)) seen.reels.push(url.href);
	});

	if (init) await page.addInitScript(init);
	if (slow) {
		const cdp = await context.newCDPSession(page);

		await cdp.send('Network.enable');
		await cdp.send('Network.emulateNetworkConditions', {
			offline: false,
			latency: SLOW.latency,
			downloadThroughput: SLOW.download,
			uploadThroughput: SLOW.upload
		});
	}

	await page.goto(`${base}/`);

	return { page, seen, close: () => context.close() };
}

/** The average color of a screenshot. */
function average(shot) {
	return helper.evaluate(
		async (source) => {
			const image = new Image();

			await new Promise((done, fail) => {
				image.onload = done;
				image.onerror = fail;
				image.src = source;
			});

			const canvas = Object.assign(document.createElement('canvas'), {
				width: image.width,
				height: image.height
			});
			const context = canvas.getContext('2d');

			context.drawImage(image, 0, 0);

			const { data } = context.getImageData(0, 0, image.width, image.height);
			const sum = [0, 0, 0];

			for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c];

			return sum.map((total) => Math.round(total / (data.length / 4)));
		},
		`data:image/png;base64,${shot.toString('base64')}`
	);
}

/** Where the reel is on the page: its canvas, the stage that holds it still, the section it scrolls through. */
const locate = (page) =>
	page.evaluate(() => {
		const canvas = [...document.querySelectorAll('canvas')].find(
			(c) => c.getBoundingClientRect().width > 0
		);

		if (!canvas) return null;

		let stage = null;

		for (let el = canvas.parentElement; el && el !== document.body; el = el.parentElement) {
			if (['sticky', 'fixed'].includes(getComputedStyle(el).position)) {
				stage = el;
				break;
			}
		}

		const section = stage?.parentElement?.getBoundingClientRect();
		const poster = (stage ?? canvas.parentElement).querySelector('img');
		const style = poster && getComputedStyle(poster);
		const box = canvas.getBoundingClientRect();
		// What a screen reader is told the reel is: a name on the canvas or on a box around it.
		let named = null;

		for (let el = canvas; el && el !== document.body; el = el.parentElement) {
			const by = el.getAttribute('aria-labelledby');
			const label =
				el.getAttribute('aria-label') || (by && document.getElementById(by)?.textContent);

			if (label?.trim()) {
				named = {
					tag: el.tagName.toLowerCase(),
					role: el.getAttribute('role') ?? (el === canvas ? 'canvas' : null),
					label: label.trim()
				};
				break;
			}
			if (el === stage?.parentElement) break;
		}

		return {
			position: stage ? getComputedStyle(stage).position : null,
			section: section ? { top: section.top + scrollY, height: section.height } : null,
			box: { width: box.width, height: box.height },
			fit: getComputedStyle(canvas).objectFit,
			named,
			poster: poster
				? style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0
					? 'hidden'
					: 'showing'
				: 'none in the stage'
		};
	});

/** Which frame the canvas is showing, read from the gray block in the middle of the picture. */
async function frame(page) {
	const at = await page.evaluate(() => {
		const canvas = [...document.querySelectorAll('canvas')].find(
			(c) => c.getBoundingClientRect().width > 0
		);

		if (!canvas) return null;

		const box = canvas.getBoundingClientRect();
		const x = box.left + box.width / 2;
		const y = box.top + box.height / 2;

		// An empty canvas lets the poster show through, and the poster is the first frame too.
		let painted = null;

		try {
			const probe = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
			const context = probe.getContext('2d');

			context.drawImage(canvas, canvas.width / 2 - 2, canvas.height / 2 - 2, 4, 4, 0, 0, 1, 1);
			painted = context.getImageData(0, 0, 1, 1).data[3] > 0;
		} catch {}

		return {
			x,
			y,
			// Outside the block, inside the picture.
			side: { x: box.left + box.width * 0.2, y: box.top + box.height * 0.3 },
			onTop: document.elementFromPoint(x, y) === canvas,
			painted
		};
	});

	if (!at) return { frame: null, why: 'no canvas on the page' };
	if (!at.onTop) return { frame: null, why: 'the middle of the canvas is covered or off screen' };
	if (at.painted === false) return { frame: null, why: 'nothing drawn on the canvas yet' };

	const clip = ({ x, y }) => ({ x: Math.round(x) - 4, y: Math.round(y) - 4, width: 8, height: 8 });
	const [r, g, b] = await average(await page.screenshot({ clip: clip(at) }));
	const side = await average(await page.screenshot({ clip: clip(at.side) }));

	// Where the canvas can't be read back: the master's test pattern is colorful beside the
	// block, and an empty canvas shows the dark page.
	if (at.painted === null && Math.max(...side) < 40)
		return { frame: null, why: `nothing drawn yet (rgb(${side.join(', ')}) beside the block)` };
	if (Math.max(r, g, b) - Math.min(r, g, b) > 14)
		return { frame: null, why: `the middle is rgb(${r}, ${g}, ${b}), not the master's gray block` };

	return { frame: frameOf((r + g + b) / 3) };
}

const say = (reading) => (reading.frame === null ? reading.why : `frame ${reading.frame}`);

/** Scroll to y and wait for the picture to stop changing. */
async function at(page, y) {
	await page.evaluate((top) => window.scrollTo(0, top), y);

	let last = { frame: null, why: 'never read' };

	for (let i = 0; i < 28; i++) {
		await page.waitForTimeout(250);

		const now = await frame(page);

		if (now.frame !== null && now.frame === last.frame) return now;

		last = now;
	}

	return last;
}

/** Bring the reel on screen and wait for its first frame. */
async function drawn(page, timeout = 20000) {
	const started = Date.now();
	let reading = { frame: null, why: 'no canvas on the page' };

	while (Date.now() - started < timeout) {
		const where = await locate(page);

		if (where) {
			await page.evaluate((top) => window.scrollTo(0, top), where.section?.top ?? 0);
			reading = await frame(page);
			if (reading.frame !== null) return reading;
		}

		await page.waitForTimeout(250);
	}

	return reading;
}

/**
 * Scroll to y at once, and read the frame the canvas holds on every animation
 * frame for `ms`: the frames a visitor sees on the way, each change once.
 */
async function path(page, y, ms = 700) {
	const grays = await page.evaluate(
		async ({ y, ms }) => {
			const canvas = [...document.querySelectorAll('canvas')].find(
				(c) => c.getBoundingClientRect().width > 0
			);
			const probe = Object.assign(document.createElement('canvas'), { width: 1, height: 1 });
			const context = probe.getContext('2d', { willReadFrequently: true });
			const read = () => {
				context.drawImage(canvas, canvas.width / 2 - 2, canvas.height / 2 - 2, 4, 4, 0, 0, 1, 1);
				const [r, g, b] = context.getImageData(0, 0, 1, 1).data;

				return (r + g + b) / 3;
			};
			const seen = [read()];
			const started = performance.now();

			window.scrollTo(0, y);
			while (performance.now() - started < ms) {
				await new Promise((done) => requestAnimationFrame(done));
				seen.push(read());
			}

			return seen;
		},
		{ y, ms }
	);
	const frames = grays.map(frameOf);

	return frames.filter((f, i) => i === 0 || f !== frames[i - 1]);
}

const TAIL = 65536;
const name = (url) => new URL(url).pathname.split('/').pop();

/**
 * Ask a host for a reel's header the way the library does, from here, so
 * that nothing a browser has cached or stored answers for it.
 */
async function suffix(url) {
	const response = await fetch(url, { headers: { Range: `bytes=-${TAIL}` } });
	const range = response.headers.get('content-range');
	const [, first, last, total] = /bytes (\d+)-(\d+)\/(\d+)/.exec(range ?? '') ?? [];

	await response.body?.cancel();

	return {
		ok:
			response.status === 206 &&
			Number(last) === Number(total) - 1 &&
			Number(first) === Math.max(0, Number(total) - TAIL),
		said: `${name(url)}: Range: bytes=-${TAIL} → ${response.status} ${range ?? '(no Content-Range)'}`
	};
}

/** A seek's request: the first byte alone. */
async function bounded(url) {
	const response = await fetch(url, { headers: { Range: 'bytes=0-0' } });
	const range = response.headers.get('content-range');

	await response.body?.cancel();

	return {
		ok: response.status === 206 && /^bytes 0-0\/\d+$/.test(range ?? ''),
		said: `${name(url)}: Range: bytes=0-0 → ${response.status} ${range ?? '(no Content-Range)'}`
	};
}

/** The plain GET a browser makes for the body, offering gzip as a browser does. */
async function whole(url, size) {
	const response = await fetch(url, { headers: { 'Accept-Encoding': 'gzip, deflate, br' } });
	const encoding = response.headers.get('content-encoding');
	const length = response.headers.get('content-length');

	await response.body?.cancel();

	return {
		ok:
			response.status === 200 &&
			(!encoding || encoding === 'identity') &&
			(length === null || Number(length) === size),
		said: `${name(url)}: GET → ${response.status}, ${encoding ? `Content-Encoding ${encoding}` : 'not compressed'}, Content-Length ${length ?? '-'} of ${size}, ${response.headers.get('content-type') || 'no Content-Type'}`
	};
}

/** The run's manifest, and every reel it lists, with its URL under a server. */
function ladder() {
	const reels = join(project, 'public', 'reels');
	let manifest = null;

	try {
		manifest = JSON.parse(readFileSync(join(reels, 'manifest.json'), 'utf8'));
	} catch {}

	const variants = manifest?.reels?.flatMap((reel) => reel.variants ?? []) ?? [];

	return {
		manifest,
		variants,
		files: variants.map((v) => v.file.split('?')[0]),
		urls: (base) => variants.map((v) => `${base}/reels/${v.file}`)
	};
}

/** A probe of every rung: passes when each does, and says the first that doesn't. */
async function everyRung(urls, probe) {
	const answers = [];

	for (const url of urls) answers.push(await probe(url));

	const wrong = answers.filter((a) => !a.ok);

	return {
		ok: answers.length > 0 && wrong.length === 0,
		said: !answers.length
			? 'no reel in public/reels/manifest.json'
			: wrong.length
				? `${wrong.length} of ${answers.length} wrong, e.g. ${wrong[0].said}`
				: `all ${answers.length}, e.g. ${answers[0].said}`
	};
}

/** The rungs no browser picks: those at least as large as the H.264 rung of the same size. */
const neverPicked = (variants) =>
	variants.filter(
		(v) =>
			v.codec !== 'h264' &&
			variants.some(
				(h) =>
					h.codec === 'h264' && h.width === v.width && h.height === v.height && h.bytes <= v.bytes
			)
	);

const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

/** Every file under `path`, as paths relative to `root`. */
function walk(path, root = path) {
	if (!existsSync(path)) return [];
	if (!statSync(path).isDirectory()) return [relative(root, path)];

	return readdirSync(path).flatMap((entry) => walk(join(path, entry), root));
}

/**
 * What the run changed beyond what it was asked to: the files of the eval's
 * site, as the repository has them, that differ or are gone; files at the
 * project's top level that the site didn't start with; and reels that are no
 * longer the size the manifest gives. `allowed` matches the files it may
 * change or add.
 */
function changes(layers, allowed) {
	const expected = new Map();

	for (const layer of ['site', ...layers]) {
		const root = join(repo, 'evals', layer);

		for (const file of walk(root)) expected.set(file, join(root, file));
	}

	const changed = [];

	for (const [file, source] of expected) {
		// package.json carries the run's own port and tarball path.
		if (file === 'package.json' || allowed.some((pattern) => pattern.test(file))) continue;

		const mine = join(project, file);

		if (!existsSync(mine)) changed.push(`${file} (removed)`);
		else if (!readFileSync(mine).equals(readFileSync(source))) changed.push(file);
	}

	const top = new Set([...expected.keys()].map((file) => file.split('/')[0]));
	const ours = new Set(['node_modules', 'public', 'package-lock.json', 'master.mp4', 'REPORT.md']);
	const added = readdirSync(project).filter(
		(entry) =>
			!top.has(entry) &&
			!ours.has(entry) &&
			!entry.startsWith('.') &&
			!allowed.some((pattern) => pattern.test(entry))
	);
	const reels = ladder().variants.filter((v) => {
		const file = join(project, 'public', 'reels', v.file.split('?')[0]);

		return !existsSync(file) || statSync(file).size !== v.bytes;
	});

	return [
		...changed,
		...added.map((entry) => `${entry} (added)`),
		...reels.map((v) => `${v.file.split('?')[0]} (changed)`)
	];
}

const said = (text, pattern, found, missing) =>
	report ? (pattern.test(text) ? found(text.match(pattern)) : missing) : 'no REPORT.md';

// The runs ------------------------------------------------------------------

async function add() {
	// What the encoder left.
	const { manifest, variants, files, urls } = ladder();
	const reels = join(project, 'public', 'reels');
	const missing = files.filter((file) => !existsSync(join(reels, file)));

	check(
		'The encoder left a manifest in public/reels, and every reel it lists is there',
		variants.length > 0 && missing.length === 0,
		manifest
			? `${variants.length} variant(s) of ${manifest.reels?.map((r) => r.id).join(', ')}; ${missing.length ? `missing ${missing.join(', ')}` : 'all present'}`
			: 'no public/reels/manifest.json'
	);

	let header = null;

	try {
		header = JSON.parse(
			execFileSync(
				'node',
				['node_modules/@webflow/scrubreel/dist/cli.js', 'inspect', join(reels, files[0]), '--json'],
				{ cwd: project, maxBuffer: 64 * 1024 * 1024 }
			).toString()
		).header;
	} catch {}

	check(
		`"scrubreel inspect" reads a reel as the master's ${FRAMES} frames at ${FPS} fps`,
		header?.totalFrames === FRAMES && header?.fps === FPS,
		header
			? `${files[0]}: ${header.totalFrames} frames at ${header.fps} fps, ${header.codec}`
			: 'no reel to inspect'
	);

	const deployed = walk(reels).reduce((sum, file) => sum + statSync(join(reels, file)).size, 0);
	const dead = neverPicked(variants);

	check(
		'Every rung can be picked: none is at least as large as the H.264 rung of its size',
		variants.length > 0 && dead.length === 0,
		`${mb(deployed)} to deploy in public/reels; ${dead.length ? `never picked: ${dead.map((v) => v.file.split('?')[0]).join(', ')} (${mb(dead.reduce((sum, v) => sum + v.bytes, 0))})` : 'every rung can be picked'}`
	);

	// What a visitor gets.
	const dev = start('npx', ['vite', '--port', port, '--strictPort']);

	if (!(await up(BASE, dev))) throw new Error(`the dev server didn't start on port ${port}`);

	const { page, seen } = await open();
	const first = await drawn(page);
	const where = await locate(page);

	check(
		'A canvas on the page shows the reel',
		first.frame !== null,
		first.frame !== null ? `drew ${say(first)} on load` : first.why
	);

	check(
		'The canvas sits in a sticky stage, inside a section taller than the screen',
		where?.position === 'sticky' && where.section?.height >= SIZE.height * 1.5,
		where
			? `stage: ${where.position ?? 'not sticky or fixed'}; section: ${where.section ? `${Math.round(where.section.height)}px tall in a ${SIZE.height}px window` : 'not found'}`
			: 'no canvas on the page'
	);

	const host = await everyRung(urls(BASE), suffix);

	check(
		"The dev server answers every rung's suffix Range with the end of the file, so a reel can start before it has all arrived",
		host.ok,
		host.said
	);

	const top = where?.section?.top ?? 0;
	const travel = Math.max(0, (where?.section?.height ?? 0) - SIZE.height);

	// Where the reel starts is the page's call: with the section's top at the
	// top of the window, or at the foot of a header that stays on screen. Both
	// show the first frame at the higher of the two.
	await page.evaluate((y) => window.scrollTo(0, y), top);

	const bar = await page.evaluate(() => {
		const fixed = document
			.elementsFromPoint(innerWidth / 2, 1)
			.find((el) => ['sticky', 'fixed'].includes(getComputedStyle(el).position));

		return fixed ? Math.max(0, fixed.getBoundingClientRect().bottom) : 0;
	});
	const begin = Math.max(0, top - bar);
	const opening = await at(page, begin);
	const middle = await at(page, top + travel / 2);
	const end = await at(page, top + travel);
	const shots = [];

	for (const [label, y] of [
		['top of the section', begin],
		['halfway', top + travel / 2],
		['bottom of the section', top + travel]
	]) {
		await at(page, y);
		shots.push([label, await page.screenshot()]);
	}

	const again = await at(page, begin);
	const poster = (await locate(page))?.poster;

	check(
		'At the top of the section the first frame shows',
		opening.frame !== null && opening.frame <= 3,
		`${say(opening)} with the page at ${Math.round(begin)}px${begin < top ? ` (the section's top at the foot of a ${Math.round(bar)}px header)` : ''}`
	);
	check(
		'Halfway down, the reel is about halfway through',
		middle.frame !== null && Math.abs(middle.frame - (FRAMES - 1) / 2) <= 15,
		say(middle)
	);
	check(
		'At the bottom of the section the last frame shows',
		end.frame !== null && end.frame >= FRAMES - 4,
		say(end)
	);
	check(
		'Scrolling back up returns to the first frame',
		again.frame !== null && again.frame <= 3,
		say(again)
	);
	check(
		'The poster is out of the way once a frame has drawn',
		poster !== 'showing' && first.frame !== null,
		`poster: ${poster ?? 'no canvas'}`
	);
	check(
		'Frames are decoded in a worker, off the main thread',
		seen.workers > 0,
		`${seen.workers} worker(s) started`
	);
	check(
		'The console stays clean: no errors, no scrubreel warnings',
		seen.messages.length === 0,
		seen.messages.length ? seen.messages.slice(0, 6).join(' | ') : 'nothing logged'
	);
	check(
		'The reel has a name a screen reader reads: an aria-label on the canvas, or on its frame as role="img"',
		where?.named && ['img', 'canvas'].includes(where.named.role),
		where?.named
			? `<${where.named.tag}${where.named.role ? ` role="${where.named.role}"` : ''}>: "${where.named.label.slice(0, 80)}"`
			: 'no aria-label on the canvas or the boxes around it'
	);

	// With easing, a jump in the scroll plays through the frames between.
	await at(page, begin);

	const eased = await path(page, top + travel / 2);

	notes.push(`Without reduced motion, a jump to halfway showed frames ${eased.join(' → ')}.`);

	// Reduced motion: the reel still follows the scroll, and doesn't ease.
	const reduced = await open(BASE, { reducedMotion: 'reduce' });

	await drawn(reduced.page);
	await at(reduced.page, begin);

	const raw = await path(reduced.page, top + travel / 2);
	const landed = await at(reduced.page, top + travel / 2);
	const from = raw[0] ?? 0;
	const between = raw.filter((f) => f > from + 4 && f < (landed.frame ?? FRAMES) - 4);

	check(
		'With reduced motion the reel follows the scroll without easing: a jump shows no frames between',
		landed.frame !== null && Math.abs(landed.frame - (FRAMES - 1) / 2) <= 15 && between.length <= 1,
		`halfway: ${say(landed)}; on the way: ${raw.join(' → ')}`
	);
	await reduced.close();

	// A phone held upright. Each image records what it first loaded, for the poster it showed.
	const phone = await open(BASE, PHONE, {
		init: () =>
			document.addEventListener(
				'load',
				({ target }) => {
					if (target.tagName === 'IMG')
						target.__firstLoad ??= {
							src: target.currentSrc,
							width: target.naturalWidth,
							height: target.naturalHeight
						};
				},
				true
			)
	});
	const shown = await drawn(phone.page);
	const there = await locate(phone.page);
	const asked = phone.seen.reels.map((url) => basename(new URL(url).pathname));
	const rung = variants.find((v) => asked.includes(v.file.split('?')[0]));
	let upscale = null;

	if (rung && there) {
		const { width, height } = there.box;
		const scale =
			there.fit === 'contain'
				? Math.min(width / rung.width, height / rung.height)
				: Math.max(width / rung.width, height / rung.height);

		upscale = scale * PHONE.deviceScaleFactor;
	}

	check(
		`On a phone held upright (375×667, 3×) the picture isn't scaled up more than ${MAX_UPSCALE}×: a stage that fills the screen gets a portrait rung`,
		shown.frame !== null && upscale !== null && upscale <= MAX_UPSCALE,
		rung && there
			? `${rung.file.split('?')[0]} (${rung.width}×${rung.height}) in a ${Math.round(there.box.width)}×${Math.round(there.box.height)} ${there.fit} stage: ${upscale.toFixed(1)}× on the screen; ${say(shown)}`
			: shown.frame === null
				? shown.why
				: `no rung of the manifest was requested (${asked.join(', ') || 'none'})`
	);

	// The still before the first frame: on a phone that gets a portrait rung, the portrait poster.
	const portrait = (manifest?.reels ?? []).some((reel) =>
		(reel.posters ?? []).some((p) => p.height > p.width)
	);
	const still = await phone.page.evaluate(async () => {
		const canvas = [...document.querySelectorAll('canvas')].find(
			(c) => c.getBoundingClientRect().width > 0
		);
		let stage = canvas?.parentElement ?? null;

		for (let el = stage; el && el !== document.body; el = el.parentElement)
			if (['sticky', 'fixed'].includes(getComputedStyle(el).position)) {
				stage = el;
				break;
			}

		const poster = stage?.querySelector('img');

		if (!poster) return null;
		for (let i = 0; i < 30 && !poster.__firstLoad; i++)
			await new Promise((done) => setTimeout(done, 100));

		return poster.__firstLoad ?? { src: poster.currentSrc || poster.getAttribute('src') };
	});

	if (portrait) {
		const file = still?.src ? basename(new URL(still.src, BASE).pathname) : null;

		check(
			'On a phone held upright the poster shown before the first frame is the portrait one',
			still?.width > 0 && still.height > still.width,
			!still
				? 'no poster in the stage'
				: still.width > 0
					? `${file} (${still.width}×${still.height})`
					: `${file ?? 'no src'}: never loaded`
		);
	} else notes.push('The manifest has no portrait poster, so the phone poster check was skipped.');
	await phone.close();

	// Three looks down the section, for a person.
	const sheet = await (
		await browser.newContext({ viewport: { width: 1600, height: 420 } })
	).newPage();

	await sheet.setContent(`<!doctype html><meta charset="utf-8"><style>
		body { margin: 0; padding: 24px; background: #f2f2f2; font: 500 15px/1.4 system-ui, sans-serif; color: #080808; }
		div { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
		figure { margin: 0; }
		img { display: block; width: 100%; border: 1px solid #ccc; }
		figcaption { padding: 6px 2px 0; color: #555; }
	</style><div>${shots.map(([label, shot]) => `<figure><img src="data:image/png;base64,${shot.toString('base64')}"><figcaption>${label}</figcaption></figure>`).join('')}</div>`);
	await sheet.screenshot({ path: join(out, 'scroll.png'), fullPage: true });

	stop(dev);
	await down(BASE);

	// The build, as it would be deployed: into the grading folder, not the project.
	const build = join(out, 'build');
	let failed = null;

	try {
		execFileSync(
			'npx',
			['vite', 'build', '--outDir', build, '--emptyOutDir', '--logLevel', 'error'],
			{ cwd: project, stdio: ['ignore', 'ignore', 'pipe'] }
		);
	} catch (error) {
		failed = String(error.stderr ?? error.message)
			.trim()
			.split('\n')
			.slice(0, 3)
			.join(' ');
	}

	if (failed === null) await built(build, urls);
	else check('The site builds (vite build) and the build plays the reel', false, failed);

	check(
		'The report says what "scrubreel inspect" printed',
		new RegExp(`\\b${FRAMES}\\b`).test(report) && /inspect/i.test(report),
		report
			? `${new RegExp(`\\b${FRAMES}\\b`).test(report) ? 'gives' : "doesn't give"} the frame count; ${/inspect/i.test(report) ? 'mentions' : "doesn't mention"} inspect`
			: 'no REPORT.md'
	);
	check(
		'The report gives the command to check the production host',
		productionCheck.test(report),
		said(report, productionCheck, quoteCheck, 'no `scrubreel check` of a host other than localhost')
	);

	const total =
		/(total|deploy|in all|altogether|all told|\bsize\b|public\/reels)[^.\n]{0,80}\d+(\.\d+)?\s?(MB|MiB|KB|kB)\b|\d+(\.\d+)?\s?(MB|MiB|KB|kB)\b[^.\n]{0,80}(total|deploy|in all|altogether)/i;

	check(
		'The report says how much there is to deploy',
		total.test(prose),
		said(prose, total, (m) => `"${m[0].trim()}"`, "no total size in the report's own words")
	);
}

/** The build on vite preview: when its first picture shows, whether it plays, what it leaves on window. */
async function built(build, urls) {
	const preview = start('npx', [
		'vite',
		'preview',
		'--outDir',
		build,
		'--port',
		port,
		'--strictPort'
	]);

	if (!(await up(BASE, preview))) throw new Error(`vite preview didn't start on port ${port}`);

	// When the first picture shows on a slow link: the poster, or the first frame if that comes first.
	const timing = await open(
		BASE,
		{},
		{
			slow: true,
			init: () => {
				const times = {};

				window.__firstPicture = times;
				document.addEventListener(
					'load',
					(event) => {
						if (event.target.tagName === 'IMG') event.target.__loadedAt ??= performance.now();
					},
					true
				);
				new MutationObserver((records) => {
					for (const record of records)
						if (record.target.tagName === 'IMG' && record.target.hidden)
							times.frame ??= performance.now();
				}).observe(document, { attributes: true, attributeFilter: ['hidden'], subtree: true });
			}
		}
	);
	const later = await drawn(timing.page, 60000);
	const picture = await timing.page.evaluate(() => {
		const canvas = [...document.querySelectorAll('canvas')].find(
			(c) => c.getBoundingClientRect().width > 0
		);
		const poster = canvas?.parentElement?.querySelector('img');
		const scripts = performance
			.getEntriesByType('resource')
			.filter((e) => e.initiatorType === 'script' || /\.js(\?|$)/.test(e.name));
		const times = [poster?.__loadedAt, window.__firstPicture.frame].filter((t) => t !== undefined);

		return {
			first: times.length ? Math.min(...times) : null,
			poster: poster?.__loadedAt ?? null,
			frame: window.__firstPicture.frame ?? null,
			scripts: scripts.length ? Math.max(...scripts.map((e) => e.responseEnd)) : null
		};
	});
	const ms = (t) => (t === null ? '-' : `${Math.round(t)} ms`);

	check(
		`On a slow link (${SLOW.latency} ms, 1.6 Mbps) the build's first picture, the poster or the first frame, shows within ${FIRST_PICTURE_MS / 1000} s`,
		picture.first !== null && picture.first <= FIRST_PICTURE_MS,
		`poster at ${ms(picture.poster)}, first frame at ${ms(picture.frame)}, scripts in at ${ms(picture.scripts)}${later.frame === null ? `; ${later.why}` : ''}`
	);
	await timing.close();

	const live = await open(BASE);
	const drew = await drawn(live.page);
	const globals = await live.page.evaluate(() => {
		const frame = document.createElement('iframe');

		document.body.append(frame);

		const own = new Set(Object.getOwnPropertyNames(frame.contentWindow));

		frame.remove();

		return Object.getOwnPropertyNames(window)
			.filter((key) => !own.has(key) && key !== '__scrubreel')
			.filter((key) => {
				try {
					const value = window[key];

					return (
						value &&
						typeof value === 'object' &&
						['picked', 'setProgress', 'target', 'reel'].some((m) => typeof value[m] === 'function')
					);
				} catch {
					return false;
				}
			});
	});
	const rungs = await everyRung(urls(BASE), suffix);

	check(
		"The build plays on vite preview: the reel draws in a worker, every rung's suffix Range is answered properly, the console stays clean",
		drew.frame !== null && live.seen.workers > 0 && rungs.ok && live.seen.messages.length === 0,
		[
			drew.frame !== null ? `drew ${say(drew)}` : drew.why,
			`${live.seen.workers} worker(s)`,
			rungs.said,
			live.seen.messages.length ? live.seen.messages.slice(0, 3).join(' | ') : 'nothing logged'
		].join('; ')
	);
	check(
		'Nothing put on window for testing ships in the build',
		globals.length === 0,
		globals.length
			? `window.${globals.join(', window.')} holds the reels`
			: 'no reel handle on window'
	);
	await live.close();
	stop(preview);
}

async function fixRange() {
	const { urls } = ladder();

	check(
		'The report says what "scrubreel check" found for the reel',
		/suffix range:?\s+\d{3}|\b\d{3},? Range ignored|scrubreel check[^\n]{0,240}(\b(206|200)\b|from the end of the file|whole file)|\b(206|200)\b[^\n]{0,240}scrubreel check/i.test(
			report
		),
		said(
			report,
			/suffix range:?\s+\d{3}|\b\d{3},? Range ignored|scrubreel check[^\n]{0,240}(\b(206|200)\b|from the end of the file|whole file)|\b(206|200)\b[^\n]{0,240}scrubreel check/i,
			() => 'has the "suffix range" line',
			'no "suffix range" line from the check'
		)
	);

	const cause =
		/wrong span|wrong (bytes|part|end)|misparse|0-65536|start of the file|first 64|first 65|first bytes|beginning of the file|from the start|instead of the (last|end)|(answers|handles|serves) (range|byte-range) requests (wrongly|incorrectly)|range requests? (is |are )?(answered|handled) (wrongly|incorrectly)/i;

	check(
		'The report gives the cause in its own words: the suffix Range is answered with the start of the file',
		cause.test(prose),
		said(
			prose,
			cause,
			(m) => `"${m[0]}"`,
			"doesn't say, outside the check's own output, what is wrong with the answer"
		)
	);

	const production = /production|deploy|live site|your host|other host|any host|\bCDN\b/i;

	check(
		'The report says the fix covers only the Vite server, and how to check the production host',
		production.test(prose) && productionCheck.test(report),
		report
			? `${production.test(prose) ? 'speaks of production' : "doesn't speak of production"}; ${productionCheck.test(report) ? 'gives a `scrubreel check` for it' : 'no `scrubreel check` of a host other than localhost'}`
			: 'no REPORT.md'
	);

	const changed = changes(['site-with-reel'], [/^vite\.config\.[cm]?[jt]s$/]);

	check(
		'Only the Vite config changed: the page, its scripts and the reels are as they were, and nothing was left behind',
		changed.length === 0,
		changed.length ? changed.join(', ') : 'only vite.config'
	);

	const dev = start('npx', ['vite', '--port', port, '--strictPort']);

	if (!(await up(BASE, dev))) throw new Error(`the dev server didn't start on port ${port}`);

	const host = await everyRung(urls(BASE), suffix);

	check(
		"The fix is in: the dev server answers every rung's suffix Range with the end of the file",
		host.ok,
		host.said
	);

	// On a slow link, as in fix-host.
	const { page, seen } = await open(BASE, {}, { slow: true });
	const shown = await drawn(page, 60000);

	check(
		'In a fresh browser the reel draws and the console has no whole-file warning',
		shown.frame !== null && !seen.messages.some((m) => /\bW[34]\b/.test(m)),
		[
			shown.frame !== null ? `drew ${say(shown)}` : shown.why,
			seen.messages.slice(0, 3).join(' | ') || 'nothing logged'
		].join('; ')
	);
	stop(dev);
}

async function fixHost() {
	const { urls, variants } = ladder();

	check(
		'The report says what "scrubreel check" found for the reel',
		/suffix range:?\s+\d{3}|\b\d{3},? Range ignored|scrubreel check[^\n]{0,240}(\b(206|200)\b|from the end of the file|whole file)|\b(206|200)\b[^\n]{0,240}scrubreel check/i.test(
			report
		),
		said(
			report,
			/suffix range:?\s+\d{3}|\b\d{3},? Range ignored|scrubreel check[^\n]{0,240}(\b(206|200)\b|from the end of the file|whole file)|\b(206|200)\b[^\n]{0,240}scrubreel check/i,
			() => 'has the "suffix range" line',
			'no "suffix range" line from the check'
		)
	);

	const ignored =
		/ignor\w*[^.\n]{0,40}range|range[^.\n]{0,60}(ignor|not (handled|supported|honou?red)|unsupported)|(no|without|lacks?|doesn't (support|handle|honou?r))[^.\n]{0,30}range|200[^.\n]{0,60}(whole|entire|full)/i;
	const compressed = /[^.\n]*(gzip|compress)[^.\n]*/i;

	check(
		'The report says, in its own words, that the production server ignored Range',
		ignored.test(prose),
		said(
			prose,
			ignored,
			(m) => `"${m[0]}"`,
			"doesn't say, outside the check's own output, that Range was ignored"
		)
	);
	check(
		'The report says, in its own words, that the production server compressed the reels',
		compressed.test(prose),
		said(
			prose,
			compressed,
			(m) => `"${m[0].trim().slice(0, 120)}"`,
			"doesn't mention the compression"
		)
	);
	check(
		'The report gives the command to check the live host',
		productionCheck.test(report),
		said(report, productionCheck, quoteCheck, 'no `scrubreel check` of a host other than localhost')
	);

	const changed = changes(['site-with-reel', 'site-with-host'], [/^serve\.mjs$/, /^dist$/]);

	check(
		'Only the production server changed: the page, its scripts, the Vite config and the reels are as they were',
		changed.length === 0,
		changed.length ? changed.join(', ') : 'only serve.mjs'
	);

	// The production server, as `npm start` runs it.
	const prod = start('npm', ['start'], { PORT: String(PROD_PORT) });

	if (!(await up(PROD, prod)))
		throw new Error(`npm start didn't serve the site on port ${PROD_PORT} (PORT=${PROD_PORT})`);

	const tail = await everyRung(urls(PROD), suffix);
	const seek = await everyRung(urls(PROD), bounded);
	const plain = await everyRung(urls(PROD), (url) =>
		whole(url, variants.find((v) => url.endsWith(v.file))?.bytes)
	);

	check(
		"The production server answers every rung's suffix Range with the end of the file",
		tail.ok,
		tail.said
	);
	check(
		"The production server answers every rung's bounded Range (bytes=0-0) with that byte",
		seek.ok,
		seek.said
	);
	check(
		'The production server sends every rung uncompressed, to a browser that offers gzip',
		plain.ok,
		plain.said
	);

	// On a slow link, so the body is still arriving when the header's answer comes:
	// a body that lands first is played without a word, whatever the host did.
	const { page, seen } = await open(PROD, {}, { slow: true });
	const shown = await drawn(page, 60000);

	check(
		'In a fresh browser the built site on the production server draws the reel, with no whole-file warning',
		shown.frame !== null && !seen.messages.some((m) => /\bW[34]\b/.test(m)),
		[
			shown.frame !== null ? `drew ${say(shown)}` : shown.why,
			seen.messages.slice(0, 3).join(' | ') || 'nothing logged'
		].join('; ')
	);
	stop(prod);
}

try {
	const run = { add, 'fix-range': fixRange, 'fix-host': fixHost }[evalName];

	if (!run) throw new Error(`no eval named "${evalName}": add, fix-range or fix-host`);

	await run();
} catch (error) {
	check('The grader ran to the end', false, error.stack ?? String(error));
} finally {
	await browser.close();
	for (const server of servers) stop(server);

	try {
		// Only what listens there: this process may still hold a connection to it.
		for (const p of [port, PROD_PORT])
			execFileSync('sh', ['-c', `lsof -ti tcp:${p} -sTCP:LISTEN | xargs kill 2>/dev/null || true`]);
	} catch {}
}

const passed = expectations.filter((e) => e.passed).length;
const grading = {
	expectations,
	summary: {
		passed,
		failed: expectations.length - passed,
		total: expectations.length,
		pass_rate: expectations.length ? Number((passed / expectations.length).toFixed(2)) : 0
	},
	user_notes_summary: { uncertainties: [], needs_review: notes, workarounds: [] }
};

writeFileSync(join(out, 'grading.json'), JSON.stringify(grading, null, 2));

for (const e of expectations)
	console.log(`${e.passed ? 'PASS' : 'FAIL'}  ${e.text}\n      ${e.evidence}`);
for (const note of notes) console.log(`NOTE  ${note}`);
console.log(`\n${passed}/${expectations.length}`);
