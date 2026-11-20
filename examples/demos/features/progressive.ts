import { session } from '@webflow/scrubreel';
import { attachKeyboard } from '@webflow/scrubreel/a11y';
import { drawByteMap, readByteMap, type KnownFile } from '../shared/bytemap';
import { dragScrub, type DragScrub } from '../shared/drag';
import { fmtBytes, setText } from '../shared/hud';
import { FIRST_REEL } from '../shared/reels';
import type { Feature, Mounted } from '../shared/types';

/**
 * Real network shapes rather than round numbers, so the wait means something.
 * The dev server's throttle is in kB/s; the megabit figures are the ones
 * people quote.
 */
const NETWORKS: Array<[label: string, kbps: number]> = [
	['no throttle', 0],
	['3G, ~1.6 Mbps', 200],
	['4G, ~12 Mbps', 1500],
	['5G low band, ~48 Mbps', 6000],
	['5G, ~200 Mbps', 25000]
];

/** The one selected on arrival: fast enough to ride, slow enough to watch. */
const DEFAULT_KBPS = 6000;

/** Where the page lands on arrival: deep enough that the download has to re-aim before frame 0 is in. */
const LANDING = 125;

/**
 * What marks a run's URL as one nothing has seen. The count alone is not
 * enough: it starts over with the page, so the second visit's first run would
 * be the first visit's first run again, which the browser's own HTTP cache and
 * the persistent store both still hold whole. A run served from either has no
 * download to re-aim, which reads as the landing seek doing nothing.
 */
const VISIT = Date.now().toString(36);

/**
 * Drop every run the persistent store still holds, this visit's and any
 * before it. A run's bytes are written there when its download completes, and
 * that can land after the run was told to forget itself, or after a visit that
 * ended with a reload and never told it anything.
 */
async function sweepRuns(): Promise<void> {
	if (typeof caches === 'undefined') return;
	try {
		const store = await caches.open('scrubreel');
		const stale = (await store.keys()).filter((key) => new URL(key.url).searchParams.has('run'));
		await Promise.all(stale.map((key) => store.delete(key)));
	} catch {
		/* no store to sweep */
	}
}

// A visit that ended on this page with a reload never got to forget its last
// run, and the persistent cache page lists whatever the store holds.
void sweepRuns();

/**
 * Whether this host answers a Range request with the span or with the whole
 * file. Everything on this page rests on the first: a host that does the
 * second (Workers Static Assets with no Worker in front, a static server with
 * Range switched off) still plays the reel, which the library loads whole, but
 * there is then no early header and no download to re-aim, and a bar filling
 * grey from the left is all there is to see. Asked once, of the reel itself,
 * and the body let go the moment the status is in.
 */
let ranged: Promise<boolean> | null = null;
function hostServesRanges(url: string): Promise<boolean> {
	ranged ??= fetch(url, { headers: { Range: 'bytes=0-0' } }).then(
		(response) => {
			void response.body?.cancel().catch(() => {});
			return response.status === 206;
		},
		() => true
	);
	return ranged;
}

export const progressive: Feature = {
	id: 'progressive',
	label: 'Smart seek',
	why: 'A reel is one file, and waiting for all of it before the first frame is the whole cost of the format paid up front. The header sits at the end, so the source asks for it with a suffix range while the body streams from byte 0: frame 0 decodes a few hundred kilobytes in. Landing deep is the other half. Ask for a frame past what has arrived and the download re-aims at the GOP that frame sits in, so the file becomes resident in two places rather than one. None of that is a setting. The code below is the constructor every page here writes, and asking for frame 125 is `setFrame(125)`.',
	how: 'The page opens the way a visitor arriving mid-page does, on frame 125: the red island is where the download re-aimed itself, and that frame arrived from there rather than waiting for the grey bar to reach it. Drag across the picture, or use the wheel or the arrow keys, because the reel is yours to scrub the whole time it is loading. The grey bar is bytes from the front and the tick is the frame you asked for, so scrub ahead of the grey and watch the picture hold at the last frame that is down. Drop to 3G and it is unmissable. Changing the network starts the same load over at the new speed. "Land at frame n" follows wherever you scrub to: press it and the load starts over aiming there, so the island opens where you left the picture. Scrub back to the first frame and press it, and the load is the plain one, front to back, with nothing to re-aim.',
	async run(ctx) {
		const network = document.createElement('select');
		for (const [label, kbps] of NETWORKS) {
			network.add(new Option(label, String(kbps), false, kbps === DEFAULT_KBPS));
		}
		const label = document.createElement('label');
		label.className = 'inline';
		label.append('network ', network);
		// Lands where the picture was last scrubbed to, and reads that frame; a
		// load starting over does not move it, only a hand on the picture does.
		// The one button: a load from the front is this one with the picture
		// scrubbed back to its first frame.
		const deep = document.createElement('button');
		let atFrame = LANDING;
		setText(deep, `Land at frame ${atFrame}`);
		ctx.controls.append(label, deep);

		const bars = document.createElement('div');
		bars.className = 'bars';
		const diag = document.createElement('pre');
		const legend = document.createElement('p');
		legend.textContent =
			'Grey: bytes from the front. Red: the seek island. The tick: the frame asked for.';
		// Said only where it is true: see `hostServesRanges`.
		const whole = document.createElement('p');
		whole.className = 'error';
		whole.hidden = true;
		whole.textContent =
			'This host answered a Range request with the whole file, so the reel is loading front to back: there is no early header, and no download to re-aim. Behind a host that serves real 206s the red island opens at the frame you land on.';
		ctx.readout.append(bars, diag, legend, whole);

		let mounted: Mounted | null = null;
		let detach: (() => void) | null = null;
		/** Stops the keyboard following the decoder as the budget arms and releases it. */
		let unfollow: (() => void) | null = null;
		let drag: DragScrub | null = null;
		let run = 0;
		let generation = 0;
		/** The frame the current run is loading toward, so a speed change can redo it. */
		let landing = LANDING;
		/** Whether the picture has been scrubbed away from where this run landed. */
		let moved = false;

		/** Drop a finished run's bytes, from memory and from the persistent store: the next run must download again. */
		const forget = () => {
			const section = mounted?.sections[0];
			if (section) {
				section.reel?.dispose({ evictCache: true });
				if (section.url) session().evict(section.url);
			}
			void sweepRuns();
		};

		/**
		 * Every run opens a URL nothing has seen, so the download really happens
		 * again and can be watched from zero. The host above owns the picture
		 * either way: the bytes are the subject here, not who draws them.
		 */
		const start = async (frame: number) => {
			const gen = ++generation;
			unfollow?.();
			unfollow = null;
			detach?.();
			detach = null;
			drag?.stop();
			drag = null;
			forget();
			mounted?.dispose();
			mounted = null;
			landing = frame;
			moved = false;
			const kbps = Number(network.value);
			const fresh = `&run=${VISIT}-${++run}${kbps ? `&throttle=${kbps}` : ''}`;
			const next = await ctx.mount({
				ids: [FIRST_REEL],
				urlFor: (url) => `${url}${fresh}`,
				layout: 'preview',
				scrollDriven: false
			});
			if (gen !== generation) return next.dispose();
			mounted = next;
			const section = next.sections[0];
			if (section.url) void hostServesRanges(section.url).then((serves) => (whole.hidden = serves));
			// Through the page's reels, not the decoder handle: a handle is a loan the
			// budget takes back when the tab is left for a few seconds, and the reels
			// remember where the picture was for whichever handle comes next.
			drag = dragScrub(section.stage, (p) => next.reels.setProgress(p));
			// A preview stands on screen, so its decoder is armed by the time the
			// mount answers; a run with none has nothing to land.
			const reel = section.reel;
			if (!reel) return;
			// The whole of the landing seek: ask for the frame. What it costs is
			// the source's business, and the bars below are it doing the work.
			reel.setFrame(landing);
			// The frame count is only known at `ready`, so the driver learns where the
			// landing frame sits on the 0..1 grid once there is a grid to sit on.
			reel.ready.then(
				() => gen === generation && drag?.set(reel.progressAt(landing)),
				() => {}
			);
			// The slider reads a live reel, so it goes up and comes down with the decoder.
			const follow = () => {
				detach?.();
				const live = section.reel;
				detach = live ? attachKeyboard(live, section.stage) : null;
			};
			follow();
			const offs = [next.reels.pool.on('arm', follow), next.reels.pool.on('release', follow)];
			unfollow = () => offs.forEach((off) => off());
			// Without the scroll `focus` would do on its own: the page is put where
			// it is by the chooser, not by whichever box last took the keyboard.
			section.stage.focus({ preventScroll: true });
		};
		deep.addEventListener('click', () => start(atFrame));
		// A new speed mid-download would otherwise only apply to the next run,
		// leaving the bar crawling at the old one. Start the same load over.
		network.addEventListener('change', () => start(landing));

		/**
		 * The file's frame table and size, from whichever run last had them. Every
		 * run is the same bytes under a fresh URL, so the map can be drawn from
		 * them while the new header is still on its way, and on a host that answers
		 * a Range request with the whole file, that is the whole load.
		 */
		let known: KnownFile | null = null;
		let timer = 0;
		const draw = async () => {
			const reel = mounted?.sections[0].reel;
			if (reel) {
				const d = await reel.inspect();
				// A run that started while this inspect was out has its own reel to draw.
				if (reel !== mounted?.sections[0].reel) {
					timer = window.setTimeout(draw, 100);
					return;
				}
				if (reel.header && d.totalBytes)
					known = { frames: reel.header.frames, total: d.totalBytes };
				const total = d.totalBytes ?? known?.total ?? 0;
				// The frame asked for is where a scrub stands, ahead of what is shown
				// while the bytes are still on their way. The button follows it once it
				// has left the landing, so a load starting over never rewrites it.
				if (d.requested !== null && d.requested !== landing) moved = true;
				if (moved && d.requested !== null) {
					atFrame = d.requested;
					setText(deep, `Land at frame ${atFrame}`);
				}
				drawByteMap(bars, readByteMap(reel, d, known));
				// Short lines: the card stands over the picture, and a wrapped readout
				// is one nobody can read at a glance.
				diag.textContent = [
					`state      ${reel.state} (${reel.mode})`,
					`loaded     ${fmtBytes(d.loadedBytes)} of ${fmtBytes(total)}`,
					`asked for  ${d.requested ?? '-'}   shown ${d.displayed ?? '-'}   deferred ${d.deferred ?? '-'}`,
					`prefix     ${d.decodableThrough >= 0 ? `decodable through frame ${d.decodableThrough}` : 'nothing decodable yet'}`,
					`island     ${d.islandFrom >= 0 ? `frames ${d.islandFrom} to ${d.islandThrough}, fetched first` : 'none'}`,
					`decoder    ${d.decoder}   queue ${d.queue}   fed ${d.fed ?? '-'}`,
					`           configures ${d.stats.configures}   decodes ${d.stats.decodes}`
				].join('\n');
			}
			timer = window.setTimeout(draw, 100);
		};
		draw();

		ctx.cleanup(() => {
			generation++;
			clearTimeout(timer);
			unfollow?.();
			detach?.();
			drag?.stop();
			forget();
			mounted?.dispose();
		});
		await start(LANDING);
	}
};
