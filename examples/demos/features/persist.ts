import {
	configure,
	isReelCached,
	session,
	shutdown,
	type Reel,
	type ReelDiagnostics
} from '@webflow/scrubreel';
import { drawByteMap, readByteMap, type ByteMap } from '../shared/bytemap';
import { liveHud, setText } from '../shared/hud';
import { REEL_IDS } from '../shared/reels';
import type { Feature, Mounted } from '../shared/types';

/** Slow enough that a cold load is a wait and a stored one plainly is not, in kB/s. */
const SLOW_4G = 400;

/** What one visit learned about one reel. */
interface Visit {
	/** Whether the store held the file before the visit asked for it. */
	stored: boolean;
	/** When a decoder was first spent on it, and how long the first frame then took. */
	armedAt: number | null;
	firstFrame: number | null;
	/** 0..1 of the file, while a decoder is there to ask. */
	downloaded: number | null;
	/** The last answer a decoder gave about it. */
	seen: ReelDiagnostics | null;
	/** Which bytes are down and where the scrub stands, held as the last decoder left it. */
	map: ByteMap | null;
}

const ms = (n: number | null) => (n === null ? '…' : `${Math.round(n)} ms`);
const percent = (n: number | null) => (n === null ? '-' : `${Math.round(n * 100)}%`);

export const persist: Feature = {
	id: 'persist',
	label: 'Persistent cache',
	why: 'A reel is megabytes. Downloading it again on every visit is the difference between a page that opens and a page that waits, so a reel that finishes downloading is written to the Cache API and mounted from there next time: the second visit decodes from disk with no network at all. Nothing to switch on; the URL carries a content hash, so an entry can be unused but never stale.',
	how: 'On a fast connection there is nothing to see, so press "Reload on slow 4G" and scroll through all four reels. That first visit crawls: the store is empty, every byte comes down the wire, and scrolling ahead of the download is choppy, the picture holding on the last frame that is down until more arrive. The bar in each row draws the download: grey is the bytes that are down, and the tick is the frame the scroll asks for. A tick ahead of the grey is a picture on hold. Red means the reel was first asked for a frame deep inside it, so the download started there: Smart seek at work. Let the reels finish, which the table counts up to 100, and press it again: the same crawling connection, and every bar is full from the start, every reel is up in milliseconds and scrubs cleanly, because nothing is fetched at all. `from` says which of the two a reel was, and "Clear persisted" puts you back on the first visit.',
	panel: 'fit',
	async run(ctx) {
		const store = document.createElement('pre');
		const buttons = document.createElement('span');
		const reload = document.createElement('button');
		reload.textContent = 'Reload';
		const slow = document.createElement('button');
		slow.textContent = 'Reload on slow 4G';
		const clear = document.createElement('button');
		clear.textContent = 'Clear persisted';
		buttons.append(reload, slow, clear);
		ctx.controls.append(buttons);

		const ids = [...REEL_IDS].slice(0, ctx.host.maxSections);
		const table = document.createElement('table');
		table.className = 'compact';
		table.innerHTML =
			'<thead><tr><th>reel</th><th>from</th><th>first frame</th><th>down</th><th class="map">frames</th></tr></thead><tbody></tbody>';
		// The last column is a bar, as wide as it is drawn: it has no text to allow for.
		const widest = ['urban', 'network', '99999 ms', '100%'];
		const heads = table.querySelectorAll('th');
		widest.forEach((text, i) => (heads[i].dataset.widest = text));
		const tbody = table.querySelector('tbody')!;
		const rows = new Map<string, HTMLTableRowElement>();
		const bars = new Map<string, HTMLElement>();
		for (const id of ids) {
			const row = tbody.insertRow();
			row.insertCell().textContent = id;
			for (let i = 0; i < 3; i++) row.insertCell().textContent = '-';
			const bar = document.createElement('div');
			bar.className = 'bars';
			row.insertCell().append(bar);
			rows.set(id, row);
			bars.set(id, bar);
		}
		// The Smart seek page's map, a reel to a row.
		const legend = document.createElement('p');
		legend.className = 'legend';
		legend.textContent =
			'Grey: bytes from the front. Red: a seek island. The tick: the frame asked for.';
		ctx.readout.append(table, legend, store);

		/** What the store holds, as the paths it is keyed by. */
		const storedPaths = async () => {
			const keys =
				typeof caches === 'undefined' ? [] : await (await caches.open('scrubreel')).keys();
			return keys.map((k) => k.url.replace(location.origin, ''));
		};
		const listStore = async () => {
			const paths = await storedPaths();
			store.textContent = paths.length
				? `persisted:\n${paths.map((path) => '  ' + path).join('\n')}`
				: 'persisted: nothing yet';
			return paths;
		};

		let mounted: Mounted | null = null;
		let stops: Array<() => void> = [];
		let watch = 0;
		let generation = 0;
		let kbps = 0;

		/**
		 * A visit, without leaving the page: the default session is torn down and
		 * stood back up, so nothing in memory carries over and the store is the
		 * only thing that can make the second load fast. The throttle rides on a
		 * request header rather than the URL, so the slow load and the fast one
		 * are one cache entry.
		 */
		const load = async (throttle: number) => {
			const gen = ++generation;
			kbps = throttle;
			for (const stop of stops) stop();
			stops = [];
			clearTimeout(watch);
			mounted?.dispose();
			mounted = null;
			shutdown();
			configure({
				fetchInit: throttle ? { headers: { 'x-scrubreel-throttle': String(throttle) } } : undefined
			});
			// Read before anything is asked for: what is in the store now is what
			// this visit can be served without a network.
			const before = new Set(await listStore());

			const next = await ctx.mount({ ids, hostControls: false });
			if (gen !== generation) return next.dispose();
			mounted = next;
			const visits = new Map<string, Visit>(
				next.sections.map((section) => [
					section.id,
					{
						stored: section.url !== null && before.has(section.url),
						armedAt: null,
						firstFrame: null,
						downloaded: null,
						seen: null,
						map: null
					}
				])
			);

			// The budget holds two decoders and arms the rest as the visitor comes to
			// them, so a reel's clock starts when a decoder is spent on it rather than
			// when the page opened: the first frame is timed from there.
			const armed = (id: string, reel: Reel) => {
				const visit = visits.get(id);
				if (!visit || visit.armedAt !== null) return;
				const at = (visit.armedAt = performance.now());
				reel.firstFrame.then(
					() => gen === generation && (visit.firstFrame = performance.now() - at),
					() => {}
				);
			};
			for (const section of next.sections) if (section.reel) armed(section.id, section.reel);
			stops.push(next.reels.pool.on('arm', armed));

			// The store is written when a file COMPLETES, not when it first decodes,
			// and on a throttled connection those are half a minute apart. Each ask
			// waits for the last one's answers, so a slow decoder is never asked twice.
			let listed = 0;
			const ask = async () => {
				let complete = 0;
				for (const section of next.sections) {
					const visit = visits.get(section.id)!;
					// A whole reel is asked too: the file's size is what places the tick.
					const d = await section.reel?.inspect();
					if (d) visit.seen = d;
					// Whole is whole whoever fetched it: the prefetcher brings files in
					// ahead of the visitor, and a reel scrolled past finishes without a
					// decoder to report on it. Short of that, only a live reel can say.
					if (section.url && isReelCached(section.url)) visit.downloaded = 1;
					else if (d?.totalBytes) visit.downloaded = d.loadedBytes / d.totalBytes;
					if (visit.downloaded === 1) complete++;
				}
				if (gen !== generation) return;
				if (complete !== listed) {
					listed = complete;
					setTimeout(listStore, 300);
				}
				watch = window.setTimeout(ask, 100);
			};
			void ask();

			for (const section of next.sections) {
				const visit = visits.get(section.id)!;
				const row = rows.get(section.id)!;
				const bar = bars.get(section.id)!;
				stops.push(
					liveHud(section.hud, () => {
						const from = visit.stored ? 'store' : 'network';
						setText(row.cells[1], from);
						setText(row.cells[2], visit.armedAt === null ? '-' : ms(visit.firstFrame));
						setText(row.cells[3], percent(visit.stored ? 1 : visit.downloaded));
						row.classList.toggle('live', section.reel !== null);
						// Read, never held: away from this reel the budget takes its decoder.
						const reel = section.reel;
						// The bytes are as the decoder last answered and the tick is the
						// handle's own, read every frame, so it rides the scroll.
						if (reel && visit.seen) visit.map = readByteMap(reel, visit.seen);
						const whole = visit.stored || visit.downloaded === 1;
						drawByteMap(bar, {
							prefix: whole ? 1 : (visit.map?.prefix ?? 0),
							island: whole ? null : (visit.map?.island ?? null),
							tick: visit.map?.tick ?? null
						});
						return [
							`reel         ${section.id}`,
							`network      ${kbps ? `slow 4G, ${kbps} kB/s` : 'no throttle'}`,
							`from         ${visit.stored ? 'the store: nothing was fetched' : 'the network: the store had no copy'}`,
							`first frame  ${visit.armedAt === null ? 'no decoder yet' : ms(visit.firstFrame)}`,
							`downloaded   ${percent(visit.stored ? 1 : visit.downloaded)}   (the store is written when it reaches 100)`,
							`shown        ${reel ? `${reel.shownFrame ?? '-'}/${reel.frameCount}` : 'no decoder here right now'}`
						];
					})
				);
			}
		};

		reload.addEventListener('click', () => void load(0));
		slow.addEventListener('click', () => void load(SLOW_4G));
		clear.addEventListener('click', async () => {
			await session().clearPersisted();
			await listStore();
		});

		// `configure` only takes before the default session is used, and by now
		// another feature on this page has almost certainly used it. `load` tears
		// it down first; put it back the way it was on the way out.
		ctx.cleanup(() => {
			generation++;
			for (const stop of stops) stop();
			clearTimeout(watch);
			mounted?.dispose();
			shutdown();
			configure({});
		});
		await load(0);
	}
};
