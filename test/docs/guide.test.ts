import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REEL_TAIL_BYTES } from '../../src/container';
import { HELP, parseCli } from '../../src/encoder/cli';
import { suggestTarget } from '../../src/manifest';

// What the package tells an integrating agent has to stay true: the guide
// loads, every path, command, flag, export and number it names is real, and
// no prompt is shown before it has been run.

interface Prompt {
	id: string;
	title: string;
	text: string;
	proven: string | null;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const skill = join(root, 'skills', 'scrubreel');
const read = (...path: string[]) => readFileSync(join(...path), 'utf8');

const pkg = JSON.parse(read(root, 'package.json')) as {
	name: string;
	version: string;
	repository: string;
	files: string[];
	engines: { node: string };
	exports: Record<string, string | Record<string, string>>;
};
const readme = read(root, 'README.md');
const prompts = (JSON.parse(read(skill, 'assets', 'prompts.json')) as { prompts: Prompt[] })
	.prompts;

const markdown = [
	'SKILL.md',
	...readdirSync(join(skill, 'references')).map((file) => join('references', file))
];
const main = read(skill, 'SKILL.md');
// The lines a project puts in its own AGENTS.md, which the README shows.
const snippet = read(skill, 'assets', 'agents-snippet.md');
const guide = [
	...markdown.map((file) => read(skill, file)),
	...prompts.map((p) => p.text),
	snippet
].join('\n');

const [, frontmatter = '', body = ''] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(main) ?? [];
const field = (name: string) =>
	(new RegExp(`^\\s*${name}: (.*)$`, 'm').exec(frontmatter)?.[1] ?? '').replace(
		/^(['"])(.*)\1$/,
		'$2'
	);

/** The source behind a package entry: `@webflow/scrubreel/scroll` is `src/scroll.ts`. */
function load(specifier: string): Promise<Record<string, unknown>> {
	const name =
		specifier === '@webflow/scrubreel' ? 'index' : specifier.slice('@webflow/scrubreel/'.length);
	const path = join(root, 'src', `${name}.ts`);
	return import(path) as Promise<Record<string, unknown>>;
}

describe('SKILL.md', () => {
	it('has frontmatter any YAML loader reads', () => {
		const lines = frontmatter.split('\n').filter((line) => line.trim());
		expect(lines.length).toBeGreaterThan(0);
		for (const line of lines) {
			const [, value] = /^\s*[\w-]+:(?: (.*))?$/.exec(line) ?? [];
			expect(/^\s*[\w-]+:(?: .*)?$/.test(line), line).toBe(true);
			// An unquoted value ends at ": " or " #", or fails to parse.
			if (value && !/^['"]/.test(value)) expect(value, line).not.toMatch(/: | #|^[[{>|*&!%@`]/);
		}
	});

	it('has the fields the Agent Skills spec asks for', () => {
		expect(field('name')).toBe('scrubreel');
		expect(field('description').length).toBeGreaterThan(0);
		expect(field('description').length).toBeLessThanOrEqual(1024);
	});

	it('names the version of the library it was written for', () => {
		expect(field('library')).toBe(pkg.name);
		expect(field('library-version')).toBe(pkg.version);
	});

	it('stays short enough to be read whole', () => {
		expect(body.split('\n').length).toBeLessThan(500);
	});
});

describe('the guide', () => {
	it('links to files that exist', () => {
		for (const file of markdown) {
			const links = [...read(skill, file).matchAll(/\]\(([^)\s]+)\)/g)]
				.map((m) => m[1]!)
				.filter((href) => !/^[a-z]+:/.test(href));
			for (const href of links) {
				const target = resolve(skill, dirname(file), href.split('#')[0]!);
				expect(existsSync(target), `${file} links to ${href}`).toBe(true);
			}
		}
	});

	it('names only files the package ships', () => {
		const built = new Set(
			Object.values(pkg.exports).flatMap((entry) =>
				typeof entry === 'string' ? [entry] : Object.values(entry)
			)
		);
		const paths = new Set(
			[...guide.matchAll(/node_modules\/@webflow\/scrubreel\/([\w./-]*[\w/])/g)].map((m) => m[1]!)
		);
		expect(paths.size).toBeGreaterThan(0);

		for (const path of paths) {
			const shipped =
				path === 'README.md' ||
				pkg.files.some(
					(entry) =>
						entry === path ||
						path.startsWith(`${entry}/`) ||
						// A folder, some of whose files ship.
						(path.endsWith('/') && entry.startsWith(path))
				);
			expect(shipped, `${path} is in package.json "files"`).toBe(true);

			if (path.startsWith('dist/')) expect(built, path).toContain(`./${path}`);
			else expect(existsSync(join(root, path)), path).toBe(true);
		}
	});

	it('gives commands the CLI accepts', async () => {
		const commands = [
			...guide.matchAll(/\bscrubreel (encode|manifest|mux|inspect|check)\b([^`\n]*)/g)
		];
		expect(commands.length).toBeGreaterThan(0);

		for (const [line, command, rest] of commands) {
			const args = rest!
				.replace(/<[^>]*>/g, 'placeholder')
				.split(/\s+/)
				.filter(Boolean);
			expect(HELP, line).toContain(`scrubreel ${command}`);
			if (args.length)
				await expect(parseCli([command!, ...args]), line).resolves.toMatchObject({ command });
		}
	});

	it('names flags the CLI has', () => {
		const flags = new Set([...guide.matchAll(/(?<![\w-])--[a-z][a-z0-9-]*/g)].map((m) => m[0]));
		expect(flags.size).toBeGreaterThan(0);
		for (const flag of flags) expect(HELP, flag).toContain(flag);
	});

	it('imports what the entries export', async () => {
		const imports = [
			...guide.matchAll(/import \{([^}]+)\} from '(@webflow\/scrubreel(?:\/[a-z0-9]+)?)'/g)
		];
		expect(imports.length).toBeGreaterThan(0);

		for (const [, names, specifier] of imports) {
			const entry = await load(specifier!);
			for (const name of names!.split(',').map((n) => n.trim()))
				expect(entry, `${name} from ${specifier}`).toHaveProperty(name);
		}
	});

	it.each([
		['@webflow/scrubreel', ['Scrubreel', 'configure', 'decodeMode']],
		['@webflow/scrubreel/scroll', ['bindScroll', 'scrollTriggerVars', 'sectionProgress']],
		['@webflow/scrubreel/a11y', ['prefersReducedMotion', 'onReducedMotionChange']],
		['@webflow/scrubreel/vite', ['scrubreelRangePlugin']],
		['@webflow/scrubreel/testing', ['fakeReel', 'installFakeWebCodecs']]
	])('names exports %s has', async (specifier, names) => {
		const entry = await load(specifier);
		expect(guide).toContain(specifier);
		for (const name of names) {
			expect(guide, name).toContain(name);
			expect(entry, `${name} from ${specifier}`).toHaveProperty(name);
		}
	});

	it('quotes the numbers the library uses', async () => {
		const scroll = await load('@webflow/scrubreel/scroll');
		const pool = await load('@webflow/scrubreel/pool');

		expect(guide).toContain(`Range: bytes=-${REEL_TAIL_BYTES}`);
		expect(guide).toContain(`Default \`${String(scroll.DEFAULT_SMOOTH)}\``);
		expect(guide).toContain(`Default \`${String(scroll.DEFAULT_SETTLE)}\``);
		expect(pool.DEFAULT_MAX_ACTIVE).toBe(2);
		expect(guide).toContain('Two decoders are held');
		expect(pkg.engines.node).toBe('>=22.12.0');
		expect(guide).toContain('Node 22.12+');
	});

	it("gives the portrait poster's media query the picker's own rule", () => {
		const at = (width: number, height: number, touch: boolean) =>
			suggestTarget({ width, height, touch, saveData: false }).orientation;

		expect(guide).toContain(
			'media="(orientation: portrait) and (pointer: coarse) and (max-width: 699px)"'
		);
		expect(at(699, 900, true)).toBe('portrait');
		expect(at(700, 900, true)).toBe('landscape');
		expect(at(375, 667, false)).toBe('landscape');
		expect(at(667, 375, true)).toBe('landscape');
	});
});

describe('prompts.json', () => {
	it('has an id, a title and a text for each prompt', () => {
		expect(new Set(prompts.map((p) => p.id)).size).toBe(prompts.length);
		for (const prompt of prompts) {
			expect(prompt.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
			expect(prompt.title.length).toBeGreaterThan(0);
			expect(prompt.text.length).toBeGreaterThan(0);
			// The docs site's origin is the one thing a prompt leaves open.
			for (const placeholder of prompt.text.match(/\{[^}]*\}/g) ?? [])
				expect(placeholder, prompt.id).toBe('{docs}');
		}
	});

	it('dates a prompt only once it has been run', () => {
		for (const prompt of prompts)
			if (prompt.proven !== null) expect(prompt.proven, prompt.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it('points every prompt at the guide', () => {
		for (const prompt of prompts)
			expect(prompt.text, prompt.id).toContain(
				'node_modules/@webflow/scrubreel/skills/scrubreel/SKILL.md'
			);
	});

	it('is what evals/evals.json runs, word for word', () => {
		const { docs, evals } = JSON.parse(read(root, 'evals', 'evals.json')) as {
			docs: string;
			evals: { name: string; prompt_id: string; prompt: string; site: string }[];
		};

		// Every prompt is run at least once; a prompt may be run on more than one site.
		expect([...new Set(evals.map((e) => e.prompt_id))].sort()).toEqual(
			prompts.map((p) => p.id).sort()
		);
		expect(new Set(evals.map((e) => e.name)).size).toBe(evals.length);
		for (const run of evals) {
			const shipped = prompts.find((p) => p.id === run.prompt_id)!;
			expect(run.prompt, run.name).toBe(shipped.text.replaceAll('{docs}', docs));
			expect(existsSync(join(root, 'evals', run.site)), run.site).toBe(true);
		}
	});
});

describe('agents-snippet.md', () => {
	it('is marked, so a later version can find it in AGENTS.md and replace it', () => {
		const lines = snippet.trim().split('\n');
		expect(lines[0]).toBe('<!-- BEGIN:scrubreel-agent-rules -->');
		expect(lines.at(-1)).toBe('<!-- END:scrubreel-agent-rules -->');
	});

	it('sends the agent to the guide and its house rules', () => {
		expect(snippet).toContain('node_modules/@webflow/scrubreel/skills/scrubreel/SKILL.md');
		expect(snippet).toContain('references/taste.md');
		expect(existsSync(join(skill, 'references', 'taste.md'))).toBe(true);
	});

	it('is what the README shows, word for word', () => {
		const fences = [...readme.matchAll(/^```md\n([\s\S]*?)\n```$/gm)].map((m) => m[1]);
		expect(fences).toContain(snippet.trimEnd());
		expect(readme).toContain(
			'node_modules/@webflow/scrubreel/skills/scrubreel/assets/agents-snippet.md'
		);
	});
});

describe('README.md', () => {
	it('shows prompts word for word, with the docs site filled in', () => {
		const { docs } = JSON.parse(read(root, 'evals', 'evals.json')) as { docs: string };
		const shown = [...readme.matchAll(/^> (.+)$/gm)].map((m) => m[1]!);
		const proven = prompts
			.filter((p) => p.proven !== null)
			.map((p) => p.text.replaceAll('{docs}', docs));

		expect(shown.length).toBeGreaterThan(0);
		for (const text of shown) expect(proven, 'a proven prompt in the README').toContain(text);
	});

	it('shows no prompt that has not been run', () => {
		for (const prompt of prompts.filter((p) => p.proven === null)) {
			const opening = prompt.text.split(/(?<=[.:]) /)[0]!;
			expect(readme, prompt.id).not.toContain(opening);
		}
	});

	it('installs from npm, as @webflow/scrubreel, and pins no git tag', () => {
		expect(pkg.name).toBe('@webflow/scrubreel');
		expect(pkg.repository).toBe('github:webflow/scrubreel');
		expect(readme).toContain('pnpm add @webflow/scrubreel\n');
		// The prompts that install, and the run's baseline prompt, name the same package.
		const { evals } = JSON.parse(read(root, 'evals', 'evals.json')) as {
			evals: { prompt: string; baseline_prompt: string }[];
		};
		const texts = [
			readme,
			...prompts.map((p) => p.text),
			...evals.flatMap((e) => [e.prompt, e.baseline_prompt])
		];
		for (const text of texts) expect(text).not.toMatch(/scrubreel@github:/);
		for (const text of [...prompts.map((p) => p.text), ...evals.map((e) => e.prompt)])
			if (text.includes('npm install')) expect(text).toContain('`npm install @webflow/scrubreel`');
		// The old home's tags carry no guide, and four of them outrank 0.1.1.
		expect(readme).not.toContain('joshkirk/');
	});

	it('points at the guide and at docs that ship', () => {
		expect(readme).toContain('node_modules/@webflow/scrubreel/skills/scrubreel/');
		expect(pkg.files).toContain('skills');

		// Maintainer documents stay in the repository.
		const repoOnly = ['docs/upstream.md', 'docs/internals.md'];
		const docs = new Set([...readme.matchAll(/`(docs\/[\w-]+\.md)`/g)].map((m) => m[1]!));
		expect(docs.size).toBeGreaterThan(0);
		for (const doc of docs) {
			expect(existsSync(join(root, doc)), doc).toBe(true);
			if (!repoOnly.includes(doc)) expect(pkg.files, doc).toContain(doc);
		}
	});
});

describe('release archives', () => {
	// A consumer installs a tag as a git dependency, which downloads the tag's
	// archive: it should hold what the package ships and nothing else.
	it('leave out every tracked file the package does not ship', () => {
		const ignored = read(root, '.gitattributes')
			.split('\n')
			.map((line) => /^\/(\S+)\s+export-ignore$/.exec(line.trim())?.[1])
			.filter((path): path is string => path !== undefined);
		const under = (path: string, entry: string) => path === entry || path.startsWith(`${entry}/`);
		const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
			.split('\n')
			.filter(Boolean);
		expect(tracked.length).toBeGreaterThan(0);
		for (const path of tracked) {
			const shipped = path === 'package.json' || pkg.files.some((entry) => under(path, entry));
			const skipped = ignored.some((entry) => under(path, entry));
			expect(shipped !== skipped, `${path}: ship it ("files") or export-ignore it`).toBe(true);
		}
	});
});

describe('what the repository tells its readers', () => {
	// The guide, the README, AGENTS.md and docs/ are written for released
	// software: GSAP 3 from npm, wherever they name GSAP, and no prerelease of
	// anything but this package, whose own version the release script writes
	// into the guide and the install line.
	const documents = [
		...['skills', 'docs'].flatMap((dir) =>
			readdirSync(join(root, dir), { recursive: true, encoding: 'utf8' })
				.map((file) => join(dir, file))
				.filter((file) => statSync(join(root, file)).isFile())
		),
		'README.md',
		'AGENTS.md'
	].map((file) => [file, read(root, file)] as const);

	it('reads every document', () => {
		expect(documents.map(([file]) => file)).toContain(join('skills', 'scrubreel', 'SKILL.md'));
		expect(documents.map(([file]) => file)).toContain(join('docs', 'hosting.md'));
	});

	// npm has the family's packages under @webflow/ only, and anyone can publish
	// the short names: an agent sent to one could install someone else's. The
	// messages and doc comments in src/ ship too.
	it('names the packages under their scope', () => {
		const short = '(?:pjax-max|scrubreel|runway-scroll|viewlines|gridstone)';
		const unscoped = new RegExp(
			[
				`\\b(?:from|import|require)\\s*\\(?\\s*['"\`]${short}(?=['"\`/])`,
				`\\b(?:npm|pnpm|yarn|bun) (?:i|install|add)\\b[^\\n\`;,]*?\\s${short}(?![\\w/-])`,
				`(?:unpkg\\.com|jsdelivr\\.net/npm|esm\\.sh|node_modules)/${short}(?![\\w-])`,
				`(?<![\\w/@.-])${short}/\\w+`
			].join('|'),
			'g'
		);
		const source = readdirSync(join(root, 'src'), { recursive: true, encoding: 'utf8' })
			.filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
			.map((file) => [join('src', file), read(root, 'src', file)] as const);

		expect(source.length).toBeGreaterThan(0);
		for (const [file, text] of [...documents, ...source])
			expect(text.match(unscoped), file).toBeNull();
	});

	it('names GSAP 3, if it names a version of GSAP at all', () => {
		for (const [file, text] of documents)
			for (const [named, major] of text.matchAll(/\bgsap(?:@[~^]?|\s*v?)(\d+)/gi))
				expect(major, `${file}: ${named}`).toBe('3');
	});

	it('names no prerelease but its own', () => {
		for (const [file, text] of documents) {
			for (const [named] of text.matchAll(/\b\d+\.\d+\.\d+-[0-9a-z][\w.-]*/gi))
				expect(named, `${file}: ${named}`).toBe(pkg.version);
		}
	});
});
