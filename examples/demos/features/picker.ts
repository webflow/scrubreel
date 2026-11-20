import { pickReel, type ReelCodec } from '@webflow/scrubreel';
import { fmtBytes } from '../shared/hud';
import { FIRST_REEL, MANIFEST } from '../shared/reels';
import type { Feature, Mounted } from '../shared/types';

/** Viewport widths worth trying, besides this one. */
const WIDTHS = [360, 640, 960, 1024, 1280, 1600];

export const picker: Feature = {
	id: 'picker',
	label: 'Support & picker',
	why: 'One reel ships as a dozen files and only one of them should be downloaded, so `Scrubreel` asks the browser what it can decode in hardware, reads the viewport, takes the next rung up from it, never one stretched across the screen, and the smallest decodable file at that rung. Codec is never preferred outright: measured bytes decide, so a rung where h264 happens to beat AV1 wins. There is nothing to call and nothing to switch on; the ladder below is this page opening the same picker a second time to show its work.',
	how: 'The top block of the card is what this browser reported. Change the inputs under it and watch the pick move up and down the ladder, then scroll the picture: it stands as wide as the viewport being tried, up to the width of this one, and whatever wins is what the host above opens into it and drives, while the constructor beside it names no codec and no width. Uncheck every codec and there is no pick at all: the reel never opens, and its poster stands in the box, which is the case the poster is for.',
	panel: 'fit',
	async run(ctx) {
		const own = await pickReel(MANIFEST, FIRST_REEL);
		const probe = document.createElement('pre');
		probe.textContent = [
			`webcodecs       ${own.support.webcodecs}`,
			`codecs          ${own.support.codecs.join(', ') || 'none'}   (AV1 only on hardware, never on Android)`,
			`preferSoftware  ${own.support.preferSoftware}`,
			`target          width ${own.target.width}, ${own.target.orientation}   (viewport ${innerWidth}x${innerHeight}, touch ${matchMedia('(pointer: coarse)').matches})`
		].join('\n');

		const codecBoxes = new Map<ReelCodec, HTMLInputElement>();
		for (const codec of ['av1', 'h265', 'h264'] as const) {
			const label = document.createElement('label');
			label.className = 'inline';
			const box = document.createElement('input');
			box.type = 'checkbox';
			box.checked = own.support.codecs.includes(codec);
			label.append(box, ` ${codec}`);
			ctx.controls.append(label);
			codecBoxes.set(codec, box);
		}
		const width = document.createElement('select');
		for (const w of [...new Set([...WIDTHS, own.target.width])].sort((a, b) => a - b)) {
			const mine = w === own.target.width;
			width.add(
				new Option(mine ? `this viewport, ${w}px` : `viewport ${w}px`, String(w), false, mine)
			);
		}
		ctx.controls.append(width);

		const table = document.createElement('table');
		// Fifteen rungs stand over the picture they are picking for, so the rows are the short ones.
		table.className = 'compact ladder';
		table.innerHTML =
			'<thead><tr><th>file</th><th>codec</th><th>size</th><th>gop</th><th>bytes</th><th></th></tr></thead><tbody></tbody>';
		// In a box of its own that scrolls, under a heading that stays put: the
		// ladder is the long thing in the card, so it is the ladder that gives way
		// and the card around it never has to scroll.
		const ladder = document.createElement('div');
		ladder.className = 'table-scroll';
		ladder.append(table);
		const choice = document.createElement('p');
		choice.className = 'choice';
		ctx.readout.append(probe, ladder, choice);
		const tbody = table.querySelector('tbody')!;

		let mounted: Mounted | null = null;
		let generation = 0;
		/** Where the loop had got to, for the host that scrolls a box of its own. */
		let place: number | undefined;

		/**
		 * Re-pick, redraw the ladder, and open whatever won on the chosen host.
		 * The mount is torn down and rebuilt rather than retargeted: a different
		 * rung is a different file, which is a different decoder.
		 */
		const swap = async (run: number) => {
			// A later input is queued behind this one, and it picks for itself.
			if (run !== generation) return;
			const shape = (v: { width: number; height?: number }) =>
				v.height ? v.width / v.height : undefined;
			const codecs = [...codecBoxes].filter(([, b]) => b.checked).map(([c]) => c);
			const inputs = { codecs, width: Number(width.value) };
			// The same call the constructor makes on its own; here it is on its own,
			// so the whole ladder can be laid out beside the rung that won.
			const picked = await pickReel(MANIFEST, FIRST_REEL, inputs);
			if (run !== generation) return;
			tbody.innerHTML = picked.spec.variants
				.map(
					(v) =>
						`<tr class="${v === picked.variant ? 'picked' : ''}"><td>${v.file.split('?')[0]}</td><td>${v.codec}</td><td>${v.width}x${v.height}</td><td>${v.gop}</td><td>${fmtBytes(v.bytes)}</td><td>${v === picked.variant ? 'picked' : ''}</td></tr>`
				)
				.join('');
			// The rung that won, brought to the middle of the box. By hand, since
			// `scrollIntoView` would move the page as well.
			const won = tbody.querySelector<HTMLElement>('tr.picked');
			if (won) ladder.scrollTop = won.offsetTop - (ladder.clientHeight - won.offsetHeight) / 2;
			choice.textContent = picked.variant
				? `pick: ${picked.url!.split('?')[0]} (${fmtBytes(picked.variant.bytes)}), poster ${picked.poster.split('?')[0]}`
				: 'nothing decodable: the poster is the experience';

			// The scroll is where the picture is, so the stage keeps its height while
			// one section gives way to the next, and the next opens where the last
			// one stood. The loop's scroll is its own box, which goes with the
			// mount, so its place is taken along by hand.
			ctx.stage.style.minHeight = `${ctx.stage.offsetHeight}px`;
			place = mounted?.place ?? place;
			mounted?.dispose();
			mounted = null;
			// What the box holds: the rung that won, or with nothing decodable, the
			// poster the pick chose to stand in for it.
			const held =
				picked.variant ??
				picked.spec.posters?.find((p) => picked.poster.endsWith(p.poster)) ??
				picked.spec;
			const next = await ctx.mount({
				ids: [FIRST_REEL],
				pick: inputs,
				// With no rung to pick, the reel goes on the page all the same, as it
				// would on any page: it never opens, and its poster stands in.
				allowUndecodable: true,
				// The box is the viewport being tried: as wide as it, up to the stage's
				// own width, and in the shape of what it holds, which is a portrait one
				// on a phone held upright.
				size: { width: inputs.width, aspect: shape(held) },
				place
			});
			if (run !== generation) return next.dispose();
			mounted = next;
			ctx.stage.style.minHeight = '';
		};

		/**
		 * One swap at a time. A section still opening would otherwise share the
		 * stage with the next one, under the same id, and the next one's driver
		 * would measure it below the first, which is not where it stays.
		 */
		let swapping: Promise<unknown> = Promise.resolve();
		const apply = () => {
			const run = ++generation;
			const next = swapping.then(() => swap(run));
			swapping = next.catch(() => {});
			return next;
		};

		// Before the first swap, which holds the stage too and may throw.
		ctx.cleanup(() => {
			generation++;
			mounted?.dispose();
			ctx.stage.style.minHeight = '';
		});
		for (const box of codecBoxes.values()) box.addEventListener('change', apply);
		width.addEventListener('change', apply);
		await apply();
	}
};
