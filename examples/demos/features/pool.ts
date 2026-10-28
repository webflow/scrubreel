import { setText } from '../shared/hud';
import { REEL_IDS } from '../shared/reels';
import type { Feature } from '../shared/types';

const secs = (ms: number | null) => (ms === null ? '-' : `${(ms / 1000).toFixed(1)}s`);

export const pool: Feature = {
	id: 'pool',
	label: 'Decoder budget',
	why: 'A decoder is expensive and a page can hold more reels than a phone can afford to keep open, so `Scrubreel` keeps two of them open and no more: it arms the reels the visitor is about to reach, releases the rest, and a long page costs about what a short one does. There is no line for it. The code below is the same `new Scrubreel` as every other page here, with four ids in it instead of one.',
	how: 'Scroll the four sections and read the table, which stays on screen as you go. `dist` is pixels from the viewport to that reel, measured for you, and is the only thing the budget goes on. Two decoders are live at most. Stop scrolling and watch `evicts`: a reel off screen counts down for three seconds, then hands its decoder back, keeps its last frame and re-arms on your next scroll. `pre` runs ahead of all that, so bytes land before a decoder is spent on them.',
	panel: 'fit',
	async run(ctx) {
		const mounted = await ctx.mount({ ids: [...REEL_IDS] });
		ctx.cleanup(mounted.dispose);
		const reels = mounted.reels;
		ctx.expose({ reels });

		const table = document.createElement('table');
		table.className = 'compact';
		table.innerHTML =
			'<thead><tr><th>reel</th><th>state</th><th>evicts</th><th>pre</th><th>dist</th></tr></thead><tbody></tbody>';
		const widest = ['urban', 'opening', '3.0s', 'loading', '-99999'];
		table.querySelectorAll('th').forEach((th, i) => (th.dataset.widest = widest[i]));
		ctx.readout.append(table);
		const tbody = table.querySelector('tbody')!;
		const rows = new Map<string, HTMLTableRowElement>();
		for (const section of mounted.sections) {
			const row = tbody.insertRow();
			row.insertCell().textContent = section.id;
			for (let i = 0; i < 4; i++) row.insertCell().textContent = '-';
			rows.set(section.id, row);
		}

		let frame = 0;
		const sections = mounted.sections;
		const tick = () => {
			const diagnostics = reels.pool.diagnostics as Record<
				string,
				{
					state: string;
					prefetch: string;
					distance: number;
					idleIn: number | null;
					reel: { displayed: number | null } | null;
				}
			>;
			for (const section of sections) {
				const d = diagnostics[section.id];
				const row = rows.get(section.id)!;
				setText(row.cells[1], d.state);
				setText(row.cells[2], secs(d.idleIn));
				setText(row.cells[3], d.prefetch);
				setText(row.cells[4], String(Math.round(d.distance)));
				row.classList.toggle('live', d.state === 'ready' || d.state === 'opening');
				row.classList.toggle('going', d.idleIn !== null && d.idleIn < 2000);
				setText(
					section.hud,
					`${section.id}\nstate ${d.state}   prefetch ${d.prefetch}` +
						`\nframe ${d.reel?.displayed ?? '-'}   evicts ${secs(d.idleIn)}`
				);
			}
			frame = requestAnimationFrame(tick);
		};
		tick();
		ctx.cleanup(() => cancelAnimationFrame(frame));
	}
};
