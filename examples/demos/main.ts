/**
 * One page, two choices: who drives the reel, and what is being shown off.
 *
 * Everything under `hosts/` answers the first and everything under
 * `features/` the second, so a combination is picked here rather than written
 * out fifty-six times. The two are orthogonal: every feature runs on every
 * host, including one whose subject is not the scroll, which mounts a
 * preview instead of a scrolled section. A host that cannot serve a feature
 * says so through `blocks`.
 *
 * Beside the copy, the code a page would write for the combination: the
 * imports, the reels it opens, the host's own code, and the feature's setup,
 * cut from the sources and editable in place. An edit re-runs the feature on
 * the same host with the edited setup in the file's own place, its imports in
 * scope.
 */
import { ChevronRight, CircleQuestionMark, Moon, RotateCcw, Sun } from 'lucide';
import { FEATURES, featureById, featureSource } from './features';
import { HOSTS, hostById, hostSources } from './hosts';
import { drive as plainDrive } from './hosts/plain';
import { dropdown } from './shared/dropdown';
import { highlight } from './shared/highlight';
import { icon } from './shared/icons';
import {
	compileSetup,
	hostCode,
	setupSource,
	toJavaScript,
	usedImports
} from './shared/playground';
import { MANIFEST, sectionId, wrapperId } from './shared/reels';
import { mountWith } from './shared/sections';
import type { Feature, FeatureContext, Host, MountRequest, Mounted, Setup } from './shared/types';

const title = document.getElementById('title')!;
const why = document.getElementById('why')!;
const how = document.getElementById('how')!;
const note = document.getElementById('note')!;
const noteText = document.getElementById('note-text')!;
const importsEl = document.getElementById('imports')!;
const hostCodeEl = document.getElementById('host-code')!;
const setupBlock = document.getElementById('setup-block')!;
const setupFile = document.getElementById('setup-file')!;
const setup = document.getElementById('setup') as HTMLTextAreaElement;
const setupOpen = document.getElementById('setup-open')!;
const setupShadow = document.getElementById('setup-shadow')!;
const codePanel = document.getElementById('code-panel') as HTMLDetailsElement;
const codeStatus = document.getElementById('code-status')!;
const codeHint = document.getElementById('code-hint')!;
const codeReset = document.getElementById('code-reset') as HTMLButtonElement;
const reelsHelp = document.getElementById('reels-help')!;
const manifestHelp = document.getElementById('manifest-help')!;
const info = document.getElementById('info') as HTMLDetailsElement;
const controls = document.getElementById('controls')!;
const readout = document.getElementById('readout')!;
const stage = document.getElementById('stage')!;
const stageWrap = document.getElementById('stage-wrap')!;

let teardown: Array<() => void> = [];

/** What the setup panel holds: the combination on screen and the source it was cut from. */
let current: { host: Host; feature: Feature; source: string; body: string } | null = null;

/**
 * Set prose that may carry `code` spans. Split rather than parsed: the copy is
 * ours, and the halves alternate plain, code, plain.
 */
function prose(target: HTMLElement, text: string) {
	target.replaceChildren(
		...text.split('`').map((part, i) => {
			if (i % 2 === 0) return document.createTextNode(part);
			const code = document.createElement('code');
			code.textContent = part;
			return code;
		})
	);
}

/** Why `feature` cannot run on `host`, or null when it can. */
function blocked(feature: Feature, host: Host): string | null {
	return feature.blocks?.(host.id) ?? null;
}

function readUrl(): { host: Host; feature: Feature } {
	const params = new URLSearchParams(location.search);
	const feature = featureById(params.get('feature') ?? '');
	let host = hostById(params.get('host') ?? '');
	// A host the feature cannot use falls back to the first one that works,
	// rather than leaving a dead selection on screen.
	if (blocked(feature, host)) {
		host = HOSTS.find((h) => !blocked(feature, h)) ?? host;
	}
	return { host, feature };
}

function writeUrl(host: Host, feature: Feature) {
	const params = new URLSearchParams({ host: host.id, feature: feature.id });
	history.replaceState(null, '', `?${params}`);
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function status(text: string, error = false) {
	codeStatus.textContent = text;
	codeStatus.classList.toggle('error', error);
}

/**
 * The textarea grows to its lines, up to the stylesheet's cap, rather than
 * scrolling inside. Only while its panel is open: shut, it has no height to
 * measure, and the panel measures again on opening.
 */
function autosize() {
	if (!codePanel.open || setupBlock.hidden) return;
	setup.style.height = 'auto';
	setup.style.height = `${setup.scrollHeight}px`;
}
codePanel.addEventListener('toggle', autosize);

/*
 * Which drawers a combination was left with, kept for the session and for
 * that combination alone: opening the code on one host and feature says
 * nothing about the next, and coming back to one finds it as it was left.
 * A combination arrived at for the first time opens on its picture, with all
 * three folded: the copy, the imports and the code are there when they are
 * asked for.
 */
const PANELS_KEY = 'scrubreel-demo-panels';
const OPENS_WITH: string[] = [];
const panels = [...document.querySelectorAll<HTMLDetailsElement>('.intro details')];
const combination = (host: Host, feature: Feature) => `${host.id}/${feature.id}`;
/** The combination on screen, as the key the drawers are remembered under. */
let shown = '';
/** And as itself, for the chooser: a pick changes one half of it and keeps the other. */
let onScreen: { host: Host; feature: Feature } | null = null;
let openPanels: Record<string, string[]> = {};
try {
	openPanels = JSON.parse(sessionStorage.getItem(PANELS_KEY) ?? '{}');
} catch {
	/* no store, or nothing readable in it: the memory lasts the page */
}

/** Put the drawers back the way this combination was left, or open them as they open. */
function restorePanels() {
	const open = openPanels[shown] ?? OPENS_WITH;
	for (const panel of panels) panel.open = open.includes(panel.id);
}

for (const panel of panels) {
	panel.addEventListener('toggle', () => {
		if (!shown) return;
		// What is on screen, not what the store held: a restore writes back what
		// it put there, and a hand on one drawer leaves the others as they are.
		// Shut is recorded too, or a combination closed by hand opens again.
		openPanels[shown] = panels.filter((each) => each.open).map((each) => each.id);
		try {
			sessionStorage.setItem(PANELS_KEY, JSON.stringify(openPanels));
		} catch {
			/* no store: the memory lasts the page */
		}
	});
}

/**
 * Paint what is being typed. A `pre` drops the last newline and a textarea
 * keeps it, so a trailing one is given something to hold the line open with;
 * everything else is the same scanner the read-only blocks go through.
 */
function repaintSetup() {
	const text = setup.value;
	setupShadow.replaceChildren(
		...codeNodes(text.endsWith('\n') ? `${text} ` : text, false, 'setup.js')
	);
}
// Only sideways: the height follows the lines, so the two never scroll apart
// vertically, and `scrollTop` is copied for the case where the cap is hit.
setup.addEventListener('scroll', () => {
	setupShadow.scrollLeft = setup.scrollLeft;
	setupShadow.scrollTop = setup.scrollTop;
});

/**
 * The notes behind the `?`s in the shown call: where the ids came from, and
 * what the ladder they are looked up in is, and that it can be handed over
 * itself rather than as a path. Both are the part of a page that happens
 * before the page. They are popovers, so they leave the code column's
 * flow and dismiss themselves — and, being auto popovers, opening one shuts
 * the other; a browser without them keeps the notes hidden and is shown no
 * button to open either.
 */
const hasPopover = 'showPopover' in HTMLElement.prototype;
const helpNotes: Record<string, { note: HTMLElement; label: string }> = {
	reels: { note: reelsHelp, label: 'Where the reel ids come from' },
	manifest: { note: manifestHelp, label: 'A path to the ladder, or the ladder itself' }
};
for (const { note } of Object.values(helpNotes)) if (hasPopover) note.hidden = false;

const helpAnchor = (key: string) => document.querySelector(`button.help[data-help="${key}"]`);
const helpOpen = (key: string) => hasPopover && helpNotes[key].note.matches(':popover-open');

/**
 * The `?` itself. There is one per option on the page at a time, since the
 * reels are opened in one block, so each note finds its own anchor by the
 * option it explains rather than being handed one: a render that replaces the
 * buttons leaves nothing stale behind.
 */
function helpButton(key: string): HTMLElement {
	const { note, label } = helpNotes[key];
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'help';
	button.dataset.help = key;
	button.append(icon(CircleQuestionMark));
	button.title = label;
	button.setAttribute('aria-label', label);
	button.setAttribute('aria-expanded', String(helpOpen(key)));
	// Declarative, so a press while the note is open reads as the close it is,
	// rather than as a dismiss the same click then undoes.
	button.popoverTargetElement = note;
	return button;
}

/** Under its button, else over it, else as far down the screen as it fits. */
function placeHelp(key: string) {
	const { note } = helpNotes[key];
	const button = helpAnchor(key);
	// Nothing left to point at: the note goes with it.
	if (!button) {
		if (helpOpen(key)) note.hidePopover();
		return;
	}
	const anchor = button.getBoundingClientRect();
	const box = note.getBoundingClientRect();
	const gap = 8;
	// The lowest top that still keeps the foot of the note on the screen. Negative
	// for a note taller than the screen, which is pinned to `gap` and scrolls
	// inside itself instead.
	const room = innerHeight - gap - box.height;
	const under = anchor.bottom + gap;
	const over = anchor.top - box.height - gap;
	// The third case is a phone, where a note this long clears neither end of
	// the line it belongs to and is stood beside it rather than off the screen.
	const wanted = under <= room ? under : over >= gap ? over : room;
	// Clamped last, because the button can be off the screen itself: the code it
	// sits in scrolls, and a `?` below the fold would hang the note off the bottom.
	const top = Math.min(Math.max(gap, wanted), Math.max(gap, room));
	const left = Math.min(Math.max(gap, anchor.right - box.width), innerWidth - box.width - gap);
	note.style.left = `${Math.round(left)}px`;
	note.style.top = `${Math.round(top)}px`;
}

/** Whichever note is open, put back over its own `?`. */
function placeOpenHelp() {
	for (const key of Object.keys(helpNotes)) if (helpOpen(key)) placeHelp(key);
}

for (const [key, { note }] of Object.entries(helpNotes)) {
	// The cross-reference in a note's prose. A popover opened from inside
	// another counts as nested and would leave both on screen, so the note the
	// link stands in is shut by hand rather than declaratively.
	for (const link of note.querySelectorAll<HTMLElement>('[data-help-open]')) {
		link.addEventListener('click', () => {
			note.hidePopover();
			helpNotes[link.dataset.helpOpen!]?.note.showPopover();
		});
	}
	note.addEventListener('toggle', (event) => {
		const open = (event as ToggleEvent).newState === 'open';
		helpAnchor(key)?.setAttribute('aria-expanded', String(open));
		// It points at a line of code, so it follows the code rather than the screen.
		if (open) {
			placeHelp(key);
			addEventListener('scroll', placeOpenHelp, true);
			addEventListener('resize', placeOpenHelp);
		} else if (!Object.keys(helpNotes).some(helpOpen)) {
			removeEventListener('scroll', placeOpenHelp, true);
			removeEventListener('resize', placeOpenHelp);
		}
	});
}

/** A path to a ladder, as the shown code writes it: `'/reels/manifest.json'`. */
const MANIFEST_PATH = /\/[\w./-]*manifest\.json/g;

/**
 * Just past one option in the shown call — its value, and the comma after it —
 * which is where that option's `?` belongs. Quotes and brackets are counted so
 * a list of ids written one to a line does not end the option early.
 */
function optionEnd(code: string, name: string): number {
	const start = code.indexOf(`${name}:`);
	if (start < 0) return -1;
	let depth = 0;
	let quoted = false;
	for (let at = start + name.length + 1; at < code.length; at++) {
		const char = code[at];
		if (quoted) {
			if (char === "'") quoted = false;
		} else if (char === "'") quoted = true;
		else if (char === '[' || char === '{') depth++;
		else if (char === ',' && depth === 0) return at + 1;
		else if (char === ']' || char === '}') {
			if (depth > 0) depth--;
			// The constructor's own brace: the last option ends here, back over
			// the space or newline that the closer sits behind.
			else {
				let end = at;
				while (end > start && /\s/.test(code[end - 1])) end--;
				return end;
			}
		}
	}
	return code.length;
}

/**
 * The shown code, and the three things in it that are not only text: the
 * manifest path, which is a file on this origin and the first thing anyone
 * wants to look at, and, on the block that opens the reels, the `?` beside
 * `reels:` and the one beside `manifest:` that say where each came from.
 */
function codeNodes(code: string, help: boolean, file: string): Node[] {
	const marks: Array<{ at: number; length: number; node: Node }> = [];
	for (const match of code.matchAll(MANIFEST_PATH)) {
		const path = match[0];
		const link = document.createElement('a');
		link.className = 'code-link';
		link.href = path;
		link.target = '_blank';
		link.rel = 'noreferrer';
		link.title = 'The ladder this page picks from: open it';
		link.textContent = path;
		marks.push({ at: match.index, length: path.length, node: link });
	}
	if (help && hasPopover) {
		for (const key of Object.keys(helpNotes)) {
			const end = optionEnd(code, key);
			if (end >= 0) marks.push({ at: end, length: 0, node: helpButton(key) });
		}
	}
	marks.sort((a, b) => a.at - b.at);

	// The colour goes under all of that: a run the scanner named is a span, a
	// run it passed over is text, and a mark takes whichever it lands in.
	const tokens = highlight(code, file);
	const nodes: Node[] = [];
	let at = 0;
	let next = 0;
	const paint = (stop: number) => {
		while (at < stop) {
			while (next < tokens.length && tokens[next].at + tokens[next].length <= at) next++;
			const token = tokens[next];
			if (!token || token.at >= stop) {
				nodes.push(document.createTextNode(code.slice(at, stop)));
				break;
			}
			if (token.at > at) nodes.push(document.createTextNode(code.slice(at, token.at)));
			const end = Math.min(token.at + token.length, stop);
			const span = document.createElement('span');
			span.className = `tok tok-${token.kind}`;
			span.textContent = code.slice(Math.max(at, token.at), end);
			nodes.push(span);
			at = end;
		}
		at = stop;
	};
	for (const mark of marks) {
		paint(mark.at);
		nodes.push(mark.node);
		at = mark.at + mark.length;
	}
	paint(code.length);
	return nodes;
}

/** A labelled run of code blocks: a file name, or what the block is, over the code itself. */
function renderBlocks(
	target: HTMLElement,
	blocks: Array<{ label: string; code: string; hint?: string; help?: boolean; file?: string }>
) {
	target.replaceChildren(
		...blocks.flatMap(({ label, code, hint, help, file }) => {
			const head = document.createElement('div');
			// A label that opens `//` is one of ours rather than a file name, so it
			// is lettered as the comment it reads as.
			head.className = label.startsWith('//') ? 'code-file tok-comment' : 'code-file';
			head.textContent = label;
			if (hint) {
				const note = document.createElement('span');
				note.className = 'code-hint';
				note.textContent = hint;
				head.append(note);
			}
			const pre = document.createElement('pre');
			pre.className = 'code-body';
			pre.append(...codeNodes(code, help === true, file ?? 'code.js'));
			return [head, pre];
		})
	);
}

/**
 * The name over the host's block. Which of this demo's files the code was cut
 * from is the demo's business: what a reader has in front of them is the code
 * that drives the reel, so every host is labelled the same way `reels:` is.
 */
const DRIVER = '// THE DRIVER';

/**
 * And the name over the feature's: the block under it goes on from the driver
 * above it in the same panel, so it is named in the same hand rather than
 * handed a file name that would make it look like somewhere else.
 */
const SETUP = '// THE SETUP';

/**
 * A list as the shown code writes it: on the line where it fits, one entry to
 * a line where it does not, indented to sit inside the constructor.
 */
function list(entries: string[]): string {
	if (entries.length === 1) return entries[0];
	const flat = `[${entries.join(', ')}]`;
	return flat.length <= 70 ? flat : `[\n\t\t${entries.join(',\n\t\t')}\n\t]`;
}

/** The pick a page makes before any of the host's code: the same call every host's mount made. */
function reelsLine(request: MountRequest): string {
	const alone = request.ids.length === 1;
	const options: string[] = [];
	// A host that owns its pixels gets no box; every other page hands one over
	// and never touches a canvas. With no box there is nothing for the decoder
	// budget to measure either, so those reels name the section they stand in.
	if (request.draws === 'own') {
		options.push(
			`reels: ${list(
				request.ids.map((id) => `{ id: '${id}', section: '#${sectionId(id, alone)}' }`)
			)}`
		);
	} else if (alone) {
		// A page of one has nothing to pair, so it says it the short way.
		options.push(`wrapper: '#${wrapperId(request.ids[0], alone)}'`);
		options.push(`reels: '${request.ids[0]}'`);
	} else {
		// One reel or four, the call is the same: each reel names the box it fills,
		// so there is no second list to keep in the same order.
		options.push(
			`reels: ${list(
				request.ids.map((id) => `{ id: '${id}', wrapper: '#${wrapperId(id, alone)}' }`)
			)}`
		);
	}
	options.push(`manifest: '${request.manifest ?? MANIFEST}'`);
	const line = `const reels = new Scrubreel({ ${options.join(', ')} });`;
	// Wrapped only once it would not fit, so the short case stays one line.
	return line.length <= 84 && !line.includes('\n')
		? line
		: `const reels = new Scrubreel({\n${options.map((o) => `\t${o}`).join(',\n')}\n});`;
}

/**
 * Most features are not something a page switches on: they are what
 * `Scrubreel` is already doing behind the constructor, which is why there is
 * no setup under them to edit. The panel says so, so that the driver below is
 * read as the host the reader picked and not as the feature they came for.
 */
const BUILT_IN = 'this feature is built in: the constructor is the whole of it';

/**
 * Fill the code panels for a combination: the picked host's files, their
 * imports and the pick, and, on a fresh combination, the body of the feature's
 * own `setup`, ready to edit.
 */
async function renderCode(
	host: Host,
	feature: Feature,
	request: MountRequest,
	token: number,
	fresh: boolean
) {
	const [files, featureSrc] = await Promise.all([hostSources(host), featureSource(feature)]);
	// A later pick landed first.
	if (token !== shows) return;

	const cut = setupSource(featureSrc);
	const hostBlocks = await Promise.all(
		files.map(async ([file, source]) => ({
			label: DRIVER,
			code: await toJavaScript(hostCode(source), file),
			file
		}))
	);
	if (token !== shows) return;
	const imports: Array<{ label: string; code: string }> = [];
	imports.push({ label: '// THE REELS', code: "import { Scrubreel } from '@webflow/scrubreel';" });
	for (const [file, source] of files) {
		imports.push({
			label: DRIVER,
			code: usedImports(source, hostCode(source)).join('\n')
		});
	}
	if (cut) {
		const lines = usedImports(featureSrc, cut.body);
		if (lines.length) imports.push({ label: SETUP, code: lines.join('\n') });
	}
	renderBlocks(importsEl, imports);
	renderBlocks(hostCodeEl, [
		{
			label: '// THE REELS',
			code: reelsLine(request),
			help: true,
			hint: cut ? undefined : BUILT_IN
		},
		...hostBlocks
	]);
	// The button the note was pointing at has just been replaced by this render.
	placeOpenHelp();

	if (!fresh) return;
	// The panel holds the JavaScript, so that is what an edit is measured against
	// and what Reset puts back.
	const body = cut ? await toJavaScript(cut.body, `${feature.id}.ts`) : '';
	if (token !== shows) return;
	current = { host, feature, source: featureSrc, body };
	setupBlock.hidden = !cut;
	if (cut) {
		setupFile.textContent = SETUP;
		// The signature is code, and it is the reader's own: it goes through the
		// same scanner the body does, so the two read as the one function they are.
		setupOpen.replaceChildren(
			...codeNodes(`${cut.async ? 'async ' : ''}setup(${cut.params}) {`, false, 'setup.js')
		);
		setup.value = body;
		repaintSetup();
	}
	// Most features add nothing to the constructor, so the offer to edit is made
	// only where there is something to edit.
	codeHint.textContent = cut
		? 'what this page would write; the setup is yours to edit'
		: 'what this page would write';
	codeReset.hidden = true;
	status('');
	autosize();
}

let shows = 0;

/**
 * Put a combination on screen. A fresh one starts at the top of the page with
 * its code panels filled; a re-run from an edit keeps the scroll and the
 * panels, handing the feature the edited `setup` in place of the file's.
 * Answers what the feature threw, if it did, after putting it in the readout.
 */
async function show(
	host: Host,
	feature: Feature,
	options: { fresh: boolean; setup?: Setup }
): Promise<Error | null> {
	const token = ++shows;
	for (const stop of teardown.reverse()) stop();
	teardown = [];
	stage.replaceChildren();
	controls.replaceChildren();
	readout.replaceChildren();
	if (options.fresh) scrollTo({ top: 0 });

	title.textContent = `${feature.label} on ${host.label}`;
	prose(why, feature.why);
	prose(how, feature.how);
	note.hidden = false;
	prose(noteText, host.note);
	info.classList.toggle('fit', feature.panel === 'fit');
	writeUrl(host, feature);
	renderChooser(host, feature);
	shown = combination(host, feature);
	onScreen = { host, feature };
	// A re-run from an edit leaves the drawers alone; a combination arrived at
	// opens the ones it was left with, which on a first arrival is none. The
	// docked card is not one of them: folding it is a look at the picture under
	// it, not a preference, and a new combination's controls start in sight.
	if (options.fresh) {
		restorePanels();
		info.open = true;
	}

	// A handle on whatever is currently on screen, for the console.
	let demo: Record<string, unknown> = { host, feature, mounted: null };
	const expose = (extra: Record<string, unknown>) => {
		demo = { ...demo, ...extra };
		Object.assign(window, { __demo: demo });
	};
	let rendered = false;
	// The panels are filled beside the mount rather than before it, and their
	// height is the ground the glide below aims at, so the promise is kept.
	let coded: Promise<unknown> = Promise.resolve();
	const ctx: FeatureContext = {
		host,
		controls,
		readout,
		stage,
		async mount(request: MountRequest): Promise<Mounted> {
			const full = {
				controls: request.hostControls === false ? undefined : controls,
				// Who draws: the host, or `Scrubreel` into the box the page laid out.
				draws: request.scrollDriven === false ? ('wrapper' as const) : host.draws,
				...request
			};
			// The panels describe the mount the feature actually made, which is why
			// they are filled from `full` rather than from what the feature asked
			// for: who draws decides whether the page hands over a box at all. A
			// feature that mounts again on every input redraws them, its setup
			// untouched.
			//
			// Except in who draws, where a feature drives the reel itself. The rig
			// it mounts, a preview box scrubbed by hand, is the demo's and not a
			// page's; what the panel owes a reader is the host they picked,
			// so the driver shown is that host's and the constructor is the one it
			// asks for.
			coded = renderCode(
				host,
				feature,
				{ ...full, draws: host.draws },
				token,
				options.fresh && !rendered
			).catch((error) => status(message(error), true));
			rendered = true;
			const mounted =
				request.scrollDriven === false
					? await mountWith(stage, full, plainDrive)
					: await host.mount(stage, full);
			expose({ mounted });
			return mounted;
		},
		expose,
		cleanup: (fn) => teardown.push(fn)
	};
	expose({});
	let failed: Error | null = null;
	try {
		await feature.run(ctx, (options.setup ?? feature.setup) as never);
	} catch (error) {
		failed = error instanceof Error ? error : new Error(String(error));
		const line = document.createElement('p');
		line.className = 'error';
		line.textContent = failed.message;
		readout.append(line);
	}
	// An empty card would still stand in the corner of the picture.
	info.hidden = !controls.childElementCount && !readout.childElementCount;
	measureChrome();
	measureDock();
	measureRoom();
	// A combination picked is a combination to be looked at: once the panels
	// have their height, the page goes down to the stage on its own, leaving
	// the copy and the code above for whoever wants to scroll back up. The
	// first page of a session is left where it landed.
	if (options.fresh && token > 1) {
		await coded;
		if (token === shows) glideToStage();
	}
	return failed;
}

/** Down to the stage, under the chooser; without the travel where that is asked for. */
function glideToStage() {
	const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
	stageWrap.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
}

/**
 * Shows run one after another: a pick or an edit landing while a mount is
 * still opening waits for it, so no two features ever share the stage.
 */
let inflight: Promise<unknown> = Promise.resolve();
function queue<T>(work: () => Promise<T>): Promise<T> {
	const next = inflight.then(work, work);
	inflight = next.catch(() => {});
	return next;
}

/**
 * Run whatever the setup panel holds. The file's own text runs the file's own
 * `setup`, so no compiler is fetched until something is actually changed; a
 * body that will not compile leaves the screen as it is and says why.
 */
async function rerun() {
	if (!current) return;
	const { host, feature, source, body } = current;
	const edited = setup.value;
	const changed = edited !== body;
	codeReset.hidden = !changed;
	status(changed ? 'compiling…' : '');
	try {
		const setup = changed ? await compileSetup(source, edited) : feature.setup;
		const failed = await queue(() => show(host, feature, { fresh: false, setup }));
		if (failed) status(`threw: ${failed.message}`, true);
		else status(changed ? 'running your edit' : '');
	} catch (error) {
		status(message(error), true);
	}
}

let debounce = 0;
setup.addEventListener('input', () => {
	repaintSetup();
	autosize();
	clearTimeout(debounce);
	debounce = window.setTimeout(() => void rerun(), 600);
});
setup.addEventListener('keydown', (event) => {
	if (event.key === 'Tab') {
		event.preventDefault();
		setup.setRangeText('\t', setup.selectionStart, setup.selectionEnd, 'end');
		setup.dispatchEvent(new Event('input'));
	} else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
		event.preventDefault();
		clearTimeout(debounce);
		void rerun();
	}
});
codeReset.addEventListener('click', (event) => {
	// Inside the panel's summary, where a click would also fold the panel.
	event.preventDefault();
	event.stopPropagation();
	if (!current) return;
	setup.value = current.body;
	repaintSetup();
	autosize();
	clearTimeout(debounce);
	void rerun();
});

/**
 * The stage and the docked card clear the chooser rather than sliding under
 * it, and the chooser's height is whatever its row wrapped to. Measured after
 * every render and on resize, not only from the observer: observer callbacks
 * ride the rendering steps, which a background tab does not run.
 */
function measureChrome() {
	const height = document.querySelector('.chooser')!.getBoundingClientRect().height;
	document.documentElement.style.setProperty('--chrome', `${Math.round(height)}px`);
}

/**
 * The docked card and a reel's own HUD want the same corner of the screen, so
 * the card says how tall it stands and the stylesheet lifts every HUD clear of
 * it. Nothing while the card is hidden; its head alone while it is folded.
 */
function measureDock() {
	stageWrap.style.setProperty('--dock', `${info.hidden ? 0 : info.offsetHeight}px`);
	stageWrap.classList.toggle('docked', !info.hidden);
}

/**
 * How much of the stage is on screen for the card to stand in: from the
 * stage's top edge, or the chooser's foot once the stage has gone under it,
 * down to the bottom of the screen. The card is capped to it and scrolls
 * inside itself, so a tall readout keeps its head on screen while the stage is
 * still coming up from under the copy, rather than having it cropped off.
 */
function measureRoom() {
	const chooser = document.querySelector('.chooser')!;
	const chrome = getComputedStyle(chooser).position === 'sticky' ? chooser.clientHeight : 0;
	const top = Math.max(chrome, stageWrap.getBoundingClientRect().top);
	stageWrap.style.setProperty('--room', `${Math.max(0, Math.round(innerHeight - top))}px`);
}
let roomFrame = 0;
const queueRoom = () => {
	roomFrame ||= requestAnimationFrame(() => {
		roomFrame = 0;
		measureRoom();
	});
};

/*
 * The chooser: the driver a dropdown, the features a tab each beside it. A
 * driver is picked once and kept, so its list can stay folded away; the
 * features are what the page is for, so those stay in sight. Both are built
 * once; every combination shown says which driver and which tab is picked, and
 * which drivers are off, since that depends on the feature.
 */
const hostPick = dropdown(document.getElementById('hosts')!, 'Driver', (id) => {
	if (!onScreen) return;
	const { feature } = onScreen;
	void queue(() => show(hostById(id), feature, { fresh: true }));
});

/** A tab: a radio in its label, unseen, so the keyboard and the semantics are the browser's. */
const featureTabs = new Map<string, HTMLInputElement>();
const featureGroup = document.getElementById('features')!;
for (const candidate of FEATURES) {
	const tab = document.createElement('label');
	tab.className = 'radio';
	const input = document.createElement('input');
	input.type = 'radio';
	input.name = 'feature';
	input.value = candidate.id;
	input.addEventListener('change', () => {
		if (!onScreen) return;
		const { host } = onScreen;
		// A host the feature cannot use gives way to the first one that works.
		const next = blocked(candidate, host)
			? (HOSTS.find((h) => !blocked(candidate, h)) ?? host)
			: host;
		void queue(() => show(next, candidate, { fresh: true }));
	});
	tab.append(input, candidate.label);
	featureGroup.append(tab);
	featureTabs.set(candidate.id, input);
}

function renderChooser(host: Host, feature: Feature) {
	hostPick.set(
		HOSTS.map((candidate) => ({
			value: candidate.id,
			label: candidate.label,
			off: blocked(feature, candidate)
		})),
		host.id
	);
	const picked = featureTabs.get(feature.id);
	if (picked) {
		picked.checked = true;
		// On a phone the tabs are a strip that scrolls sideways, and the picked one
		// may be off the end of it. Moved by hand: `scrollIntoView` would take the
		// page up to the chooser as well, and a re-run from an edit keeps its place.
		const strip = featureGroup.getBoundingClientRect();
		const tab = picked.parentElement!.getBoundingClientRect();
		if (tab.left < strip.left || tab.right > strip.right) {
			featureGroup.scrollLeft += tab.left - strip.left - (strip.width - tab.width) / 2;
		}
	}
}

/*
 * The theme: the toggle in the chooser, which stores its pick, and the
 * system's preference until it has one. The stored pick was applied in
 * index.html, before the first paint; this keeps the icon and the store in
 * step with it.
 */
const THEME_KEY = 'scrubreel-demo-theme';
const themeButton = document.getElementById('theme') as HTMLButtonElement;
const isDark = () => document.documentElement.classList.contains('dark');
function paintTheme() {
	const dark = isDark();
	themeButton.replaceChildren(icon(dark ? Moon : Sun));
	themeButton.setAttribute(
		'aria-label',
		dark ? 'Switch to the light theme' : 'Switch to the dark theme'
	);
}
themeButton.addEventListener('click', () => {
	const dark = !isDark();
	document.documentElement.classList.toggle('dark', dark);
	try {
		localStorage.setItem(THEME_KEY, dark ? 'dark' : 'light');
	} catch {
		/* no store: the pick lasts the page */
	}
	paintTheme();
});
// Nothing stored: follow the system while it changes under the page.
let stored: string | null = null;
try {
	stored = localStorage.getItem(THEME_KEY);
} catch {
	/* no store */
}
if (!stored) {
	matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (event) => {
		document.documentElement.classList.toggle('dark', event.matches);
		paintTheme();
	});
}
paintTheme();

// The chevrons on the code panels and the arrow on Reset: the stylesheet turns the one and sizes the other.
for (const head of document.querySelectorAll('.code-head')) head.prepend(icon(ChevronRight));
codeReset.prepend(icon(RotateCcw));

measureChrome();
new ResizeObserver(measureChrome).observe(document.querySelector('.chooser')!);
new ResizeObserver(measureDock).observe(info);
// The stage's top moves with the scroll and with every drawer above it.
new ResizeObserver(measureRoom).observe(document.querySelector('.intro')!);
addEventListener('scroll', queueRoom, { passive: true });
addEventListener('resize', () => {
	measureChrome();
	measureRoom();
});
const initial = readUrl();
await queue(() => show(initial.host, initial.feature, { fresh: true }));
