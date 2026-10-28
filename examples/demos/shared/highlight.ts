/**
 * Colour for the code panels: a small scanner over the JavaScript the panels
 * show, and over the markup the two single-file components carry with it.
 *
 * It answers ranges rather than HTML, because the panels already thread nodes
 * of their own through the same text — the link on the manifest path, the `?`
 * beside the reels — and a range list is the one shape both can be laid over
 * without either knowing about the other. Anything the scanner has no opinion
 * about is left out and stays the panel's own colour, so a plain identifier
 * costs nothing.
 *
 * It is a scanner and not a parser: no regular-expression literals (none of
 * the code on show has one) and no JSX beyond what falls out of tokenising it
 * as expressions, which is the tag name lit as a type and the rest plain.
 */

export type Kind =
	| 'comment'
	| 'string'
	| 'number'
	| 'keyword'
	| 'type'
	| 'call'
	| 'property'
	| 'punct'
	| 'tag'
	| 'attr';

/** A run of `code` to paint, `[at, at + length)`. Ordered, never overlapping. */
export interface Token {
	at: number;
	length: number;
	kind: Kind;
}

const KEYWORDS = new Set([
	'as',
	'async',
	'await',
	'break',
	'case',
	'catch',
	'class',
	'const',
	'continue',
	'debugger',
	'default',
	'delete',
	'do',
	'else',
	'export',
	'extends',
	'false',
	'finally',
	'for',
	'from',
	'function',
	'get',
	'if',
	'import',
	'in',
	'instanceof',
	'let',
	'new',
	'null',
	'of',
	'return',
	'set',
	'static',
	'super',
	'switch',
	'this',
	'throw',
	'true',
	'try',
	'typeof',
	'undefined',
	'var',
	'void',
	'while',
	'yield'
]);

const WORD = /[\w$]/;
const WORD_START = /[A-Za-z_$]/;
const DIGIT = /[0-9]/;
const SPACE = /\s/;
/** The characters an operator is made of; a run of them is one token. */
const OPERATOR = /[-+*/%=<>!&|^~?:.,;]/;

const push = (out: Token[], kind: Kind, at: number, to: number) => {
	if (to > at) out.push({ at, length: to - at, kind });
};

/** The last character before `at` that is not whitespace, or '' at the start. */
function before(s: string, at: number): string {
	let i = at - 1;
	while (i >= 0 && SPACE.test(s[i])) i--;
	return i >= 0 ? s[i] : '';
}

/** The first character from `at` that is not whitespace, or '' at the end. */
function after(s: string, at: number, end: number): string {
	let i = at;
	while (i < end && SPACE.test(s[i])) i++;
	return i < end ? s[i] : '';
}

/** A quoted string, escapes included, from its opening quote. */
function quoted(s: string, i: number, end: number, out: Token[]): number {
	const quote = s[i];
	let j = i + 1;
	while (j < end) {
		if (s[j] === '\\') j += 2;
		else if (s[j] === quote || s[j] === '\n') {
			j += s[j] === quote ? 1 : 0;
			break;
		} else j++;
	}
	push(out, 'string', i, Math.min(j, end));
	return Math.min(j, end);
}

/**
 * A template literal. The quoted runs are string and each `${...}` is scanned
 * as the expression it is, so an interpolated call reads as a call.
 */
function template(s: string, i: number, end: number, out: Token[]): number {
	let chunk = i;
	let j = i + 1;
	while (j < end) {
		const c = s[j];
		if (c === '\\') {
			j += 2;
			continue;
		}
		if (c === '`') {
			push(out, 'string', chunk, ++j);
			return j;
		}
		if (c === '$' && s[j + 1] === '{') {
			push(out, 'string', chunk, j);
			push(out, 'punct', j, j + 2);
			j = expressions(s, j + 2, end, out, true);
			if (s[j] === '}') push(out, 'punct', j, ++j);
			chunk = j;
			continue;
		}
		j++;
	}
	push(out, 'string', chunk, end);
	return end;
}

/**
 * JavaScript from `i` to `end`. With `nested`, it stops at the `}` that closes
 * the `${` it was entered on rather than consuming it, so the template it came
 * from can pick up its own quoting again.
 */
function expressions(s: string, i: number, end: number, out: Token[], nested = false): number {
	let depth = 0;
	while (i < end) {
		const c = s[i];
		if (SPACE.test(c)) {
			i++;
			continue;
		}
		if (c === '/' && s[i + 1] === '/') {
			const line = s.indexOf('\n', i);
			const stop = line < 0 || line > end ? end : line;
			push(out, 'comment', i, stop);
			i = stop;
			continue;
		}
		if (c === '/' && s[i + 1] === '*') {
			const close = s.indexOf('*/', i + 2);
			const stop = close < 0 ? end : Math.min(end, close + 2);
			push(out, 'comment', i, stop);
			i = stop;
			continue;
		}
		if (c === "'" || c === '"') {
			i = quoted(s, i, end, out);
			continue;
		}
		if (c === '`') {
			i = template(s, i, end, out);
			continue;
		}
		if (DIGIT.test(c) || (c === '.' && DIGIT.test(s[i + 1] ?? ''))) {
			const at = i;
			while (i < end && /[\w.]/.test(s[i])) i++;
			push(out, 'number', at, i);
			continue;
		}
		if (WORD_START.test(c)) {
			const at = i;
			while (i < end && WORD.test(s[i])) i++;
			const word = s.slice(at, i);
			const next = after(s, i, end);
			// Capitals win over the call, so `new THREE.WebGLRenderer()` reads as
			// two names of things rather than a name and a function.
			const kind: Kind | null = KEYWORDS.has(word)
				? 'keyword'
				: /^[A-Z]/.test(word)
					? 'type'
					: next === '('
						? 'call'
						: before(s, at) === '.'
							? 'property'
							: null;
			if (kind) push(out, kind, at, i);
			continue;
		}
		if (c === '{') {
			depth++;
			push(out, 'punct', i, ++i);
			continue;
		}
		if (c === '}') {
			if (nested && depth === 0) return i;
			depth--;
			push(out, 'punct', i, ++i);
			continue;
		}
		if (OPERATOR.test(c)) {
			const at = i;
			while (i < end && OPERATOR.test(s[i])) i++;
			push(out, 'punct', at, i);
			continue;
		}
		push(out, 'punct', i, ++i);
	}
	return i;
}

/** The attributes of one open tag, from just past its name to past its `>`. */
function attributes(s: string, i: number, end: number, out: Token[]): number {
	while (i < end) {
		const c = s[i];
		if (SPACE.test(c)) {
			i++;
			continue;
		}
		if (c === '>') {
			push(out, 'tag', i, ++i);
			return i;
		}
		if (c === '/' && s[i + 1] === '>') {
			push(out, 'tag', i, (i += 2));
			return i;
		}
		if (c === '"' || c === "'") {
			i = quoted(s, i, end, out);
			continue;
		}
		// Svelte and Vue both put an expression in braces; `{{ }}` falls out of
		// the same scan, since the inner brace is depth to it.
		if (c === '{') {
			push(out, 'punct', i, ++i);
			i = expressions(s, i, end, out, true);
			if (s[i] === '}') push(out, 'punct', i, ++i);
			continue;
		}
		if (c === '=') {
			push(out, 'punct', i, ++i);
			continue;
		}
		const at = i;
		while (i < end && /[^\s=>/'"{]/.test(s[i])) i++;
		if (i === at) i++;
		else push(out, 'attr', at, i);
	}
	return i;
}

const TAG = /<\/?([A-Za-z][\w.-]*)/y;

/**
 * A `.vue` or `.svelte` file: markup, with whatever a `<script>` holds scanned
 * as JavaScript. `<style>` is left plain — there is none in these two, and a
 * stylesheet scanned as expressions would read worse than no colour at all.
 */
function markup(s: string, out: Token[]): void {
	let i = 0;
	const end = s.length;
	while (i < end) {
		const open = s.indexOf('<', i);
		if (open < 0) return;
		i = open;
		if (s.startsWith('<!--', i)) {
			const close = s.indexOf('-->', i + 4);
			const stop = close < 0 ? end : close + 3;
			push(out, 'comment', i, stop);
			i = stop;
			continue;
		}
		TAG.lastIndex = i;
		const tag = TAG.exec(s);
		if (!tag) {
			i++;
			continue;
		}
		push(out, 'tag', i, (i = TAG.lastIndex));
		const name = tag[1].toLowerCase();
		const closing = s[open + 1] === '/';
		i = attributes(s, i, end, out);
		if (closing || (name !== 'script' && name !== 'style')) continue;
		// The block's own contents, up to the tag that ends it.
		const shut = s.toLowerCase().indexOf(`</${name}`, i);
		const stop = shut < 0 ? end : shut;
		if (name === 'script') expressions(s, i, stop, out);
		i = stop;
	}
}

/**
 * What to paint in `code`, in order. `file` only says which scanner opens: a
 * single-file component starts in markup and finds its script inside, and
 * everything else is JavaScript from the first character.
 */
export function highlight(code: string, file = 'code.js'): Token[] {
	const out: Token[] = [];
	if (/\.(vue|svelte|html)$/.test(file)) markup(code, out);
	else expressions(code, 0, code.length, out);
	return out;
}
