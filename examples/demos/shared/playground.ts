/**
 * The code beside the copy: what a combination imports, the host's code, and
 * the feature's setup, editable in place.
 *
 * All of it is cut from the sources themselves, so what is shown is what ran.
 * An edit goes back the other way: the TypeScript is stripped to JavaScript in
 * the browser (Sucrase, fetched on the first edit and never otherwise),
 * wrapped in a function of the same parameters as the file's `setup`, with
 * the names the file imported as its scope, and called with the modules those
 * names came from. So an edited setup can lean on everything the file did and
 * on nothing else.
 */
import type { Setup } from './types';

/** One `import` statement, as the source wrote it. */
export interface ImportLine {
	text: string;
	from: string;
	/** Bound names, each with what it takes: `default`, `*`, or an export's name. */
	names: Array<[local: string, exported: string]>;
	typeOnly: boolean;
}

const IMPORT =
	/^[ \t]*import\s+(type\s+)?(?:([\w$]+)\s*,?\s*)?(?:\*\s+as\s+([\w$]+)|\{([^}]*)\})?\s*from\s*['"]([^'"]+)['"]\s*;?[ \t]*\n?/gm;

/** Every import statement in a source file, `.vue` and `.svelte` script blocks included. */
export function importLines(source: string): ImportLine[] {
	const lines: ImportLine[] = [];
	for (const m of source.matchAll(IMPORT)) {
		const [text, type, defaultName, namespace, named, from] = m;
		const names: ImportLine['names'] = [];
		if (defaultName) names.push([defaultName, 'default']);
		if (namespace) names.push([namespace, '*']);
		for (const part of (named ?? '').split(',')) {
			const spec = part.trim();
			if (!spec || spec.startsWith('type ')) continue;
			const [exported, local = exported] = spec.split(/\s+as\s+/);
			names.push([local, exported]);
		}
		lines.push({ text: text.trim(), from, names, typeOnly: Boolean(type) });
	}
	return lines;
}

/**
 * The imports a page needs for the code it is shown: every package import
 * whose names the shown code uses, cut down to those names. Relative imports
 * are the demo's own scaffolding and never appear; an import the shown code
 * never touches was for the scaffolding too.
 */
export function usedImports(source: string, code: string): string[] {
	const out: string[] = [];
	for (const line of importLines(source)) {
		if (line.typeOnly || line.from.startsWith('.')) continue;
		const used = line.names.filter(([local]) => new RegExp(`\\b${local}\\b`).test(code));
		if (!used.length) continue;
		const defaultName = used.find(([, e]) => e === 'default')?.[0];
		const namespace = used.find(([, e]) => e === '*')?.[0];
		const named = used
			.filter(([, e]) => e !== 'default' && e !== '*')
			.map(([local, exported]) => (local === exported ? exported : `${exported} as ${local}`));
		const parts = [
			defaultName,
			namespace && `* as ${namespace}`,
			named.length && `{ ${named.join(', ')} }`
		].filter(Boolean);
		out.push(`import ${parts.join(', ')} from '${line.from}';`);
	}
	return out;
}

/**
 * A line the file has to run but a reader of the panel is not here for: a
 * library's own one-time setup. Marked in the source, with its reason on the
 * same line, rather than matched by name here: the file that runs the line is
 * the file that knows whether it is worth showing.
 */
const UNSHOWN = /^[ \t]*\S.*\/\/ not shown\b.*\n?/gm;

/**
 * A host file's code, as a page would write it.
 *
 * What is left after the imports and the lines marked `// not shown`, and
 * where the file has a `drive`, the inside of it rather than the declaration.
 * The wrapper is this demo's own: every host is one function of a `Picture` so
 * that a combination can be picked at runtime, and neither that parameter nor
 * the `Driven` it answers is anything a page would write. What is left is the
 * library calls themselves, ended by the teardown its `stop` performs.
 */
export function hostCode(source: string): string {
	const body = source.replace(IMPORT, '').replace(UNSHOWN, '');
	const open = /^export (?:async )?function drive\([^)]*\)[^{\n]*\{\n/m.exec(body);
	if (!open) return tidy(body);
	const start = open.index + open[0].length;
	const close = body.indexOf('\n}\n', start);
	// Whatever the file does before `drive` and did not mark is a page's too:
	// starting Lenis, defining the element. Only the wrapper itself goes.
	const before = body.slice(0, open.index);
	const inside = dedent(asTeardown(body.slice(start, close < 0 ? undefined : close)));
	return tidy(`${before}\n${inside}`);
}

/** Strip one level of indentation, the `drive` the lines came out of. */
function dedent(body: string): string {
	return body
		.split('\n')
		.map((line) => (line.startsWith('\t') ? line.slice(1) : line))
		.join('\n');
}

/**
 * The closing `return { target, stop }` is the demo's contract with its own
 * mount, but what `stop` does is not: it is the teardown any page owes its
 * reel. So the block goes and its calls stay, as the one line the README
 * writes them on.
 */
function asTeardown(body: string): string {
	const start = body.search(/\n\treturn \{/);
	if (start < 0) return body;
	const calls = [...body.slice(start).matchAll(/^\s*([\w$.]+\([^;\n]*\));$/gm)].map((m) => m[1]);
	const kept = body.slice(0, start);
	return calls.length ? `${kept}\n\n\t// teardown: ${calls.map((c) => `${c};`).join(' ')}` : kept;
}

const tidy = (code: string) => code.replace(/\n{3,}/g, '\n\n').trim();

/**
 * The demo is written in TypeScript; the code it shows is JavaScript, because
 * that is the smaller of the two and the types are a reader's own business.
 * Sucrase strips them in place, which keeps every line where the source put it,
 * and it is here anyway for the edits. `.vue` and `.svelte` carry their script
 * in a block, so only that block goes through.
 */
export async function toJavaScript(code: string, file: string): Promise<string> {
	const { transform } = await import('sucrase');
	const strip = (source: string) =>
		transform(source, {
			transforms: file.endsWith('.tsx') ? ['typescript', 'jsx'] : ['typescript'],
			disableESTransforms: true,
			jsxRuntime: 'preserve'
		}).code;
	if (!/\.(vue|svelte)$/.test(file)) return tidy(strip(code));
	return tidy(
		code.replace(/(<script[^>]*>)([\s\S]*?)(<\/script>)/, (_all, open, body, close) => {
			// The lang attribute went with the types.
			return `${open.replace(/\s+lang=(["'])ts\1/, '')}\n${strip(body).trim()}\n${close}`;
		})
	);
}

export interface SetupSource {
	/** Whether the file's `setup` is `async`; an edit is compiled the same way. */
	async: boolean;
	/** The parameter list, as written: `{ reel, stage }`. */
	params: string;
	/** The statements between the braces, dedented. */
	body: string;
}

/**
 * A feature's `setup`, cut from its source, or null for a feature that adds
 * nothing. Prettier puts the method at one tab inside the `Feature` literal
 * and its statements at two, so the body ends at the first line holding
 * nothing but a tab and a brace.
 */
export function setupSource(source: string): SetupSource | null {
	const open = /^\t(async )?setup\(([^)]*)\)[^{\n]*\{\n/m.exec(source);
	if (!open) return null;
	const start = open.index + open[0].length;
	const close = source.indexOf('\n\t}', start);
	if (close < 0) throw new Error('scrubreel demo: the setup body never closes');
	const body = source
		.slice(start, close)
		.split('\n')
		.map((line) => (line.startsWith('\t\t') ? line.slice(2) : line))
		.join('\n');
	return { async: Boolean(open[1]), params: open[2], body };
}

/**
 * Where a feature's imports come from, keyed by the specifier as the feature
 * files write it. Loaded when an edit first needs one, since the file's own
 * `setup` already holds its imports and needs none of this.
 */
const MODULES: Record<string, () => Promise<Record<string, unknown>>> = {
	'@webflow/scrubreel': () => import('@webflow/scrubreel'),
	'@webflow/scrubreel/a11y': () => import('@webflow/scrubreel/a11y'),
	'@webflow/scrubreel/scroll': () => import('@webflow/scrubreel/scroll'),
	'../shared/drag': () => import('./drag'),
	'../shared/hud': () => import('./hud'),
	'../shared/reels': () => import('./reels'),
	'../shared/sections': () => import('./sections')
};

/** The names a feature file imported, bound to what it imported them from. */
async function scopeFor(source: string): Promise<Record<string, unknown>> {
	const scope: Record<string, unknown> = {};
	for (const line of importLines(source)) {
		if (line.typeOnly || !line.names.length) continue;
		const load = MODULES[line.from];
		if (!load) throw new Error(`scrubreel demo: nothing here for import from '${line.from}'`);
		const mod = await load();
		for (const [local, exported] of line.names) {
			if (exported === '*') scope[local] = mod;
			else if (exported in mod) scope[local] = mod[exported];
			else throw new Error(`scrubreel demo: '${line.from}' has no export "${exported}"`);
		}
	}
	return scope;
}

/**
 * An edited body as a `setup` the feature's `run` can be handed: the same
 * parameters as the file's, the file's own imports in scope. Throws the way
 * an editor would, at a syntax error, before anything on screen is touched.
 */
export async function compileSetup(source: string, body: string): Promise<Setup> {
	const cut = setupSource(source);
	if (!cut) throw new Error('scrubreel demo: this feature has no setup to edit');
	const [scope, { transform }] = await Promise.all([scopeFor(source), import('sucrase')]);
	const js = transform(`${cut.async ? 'async ' : ''}function setup(${cut.params}) {\n${body}\n}`, {
		transforms: ['typescript'],
		disableESTransforms: true
	}).code;
	const names = Object.keys(scope);
	const factory = new Function(...names, `${js}\nreturn setup;`) as (...args: unknown[]) => Setup;
	return factory(...names.map((name) => scope[name]));
}
