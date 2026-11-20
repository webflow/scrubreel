// Sets up the projects a prompt run works in, outside the repo so the agent
// can't find the source it's being tested without:
//
//   pnpm build && node evals/prepare.mjs <workspace dir> [iteration]
//
// Needs ffmpeg with libx264 on PATH.
//
// <workspace>/packages/     the package as `npm pack` makes it, and the same without its guide
// <workspace>/templates/    the eval sites with their dependencies, a generated master.mp4,
//                           and (for site-with-reel) its encoded reels, once per package
// <workspace>/iteration-N/<eval>/<with_skill|without_skill>/project/   a copy for each run, on its own port

import { execFileSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workspace = resolve(process.argv[2]);
const iteration = `iteration-${process.argv[3] ?? 1}`;
// The baseline is this package without its guide: what an agent has to go
// on when nothing tells it how scrubreel is meant to be used. BASELINE names
// another package to use instead, as npm pack takes one: a tarball, a
// folder, a version.
const BASELINE = process.env.BASELINE;
const { evals } = JSON.parse(readFileSync(join(repo, 'evals', 'evals.json'), 'utf8'));
const run = (cmd, args, cwd, env) =>
	execFileSync(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'inherit'] })
		.toString()
		.trim();
const install = (dir, ...what) =>
	run('npm', ['install', '--silent', '--no-audit', '--no-fund', ...what], dir);

// The README less its section that hands the package to an agent: from its
// heading to the next one, but not one inside a code block (the AGENTS.md
// lines the section shows have a heading of their own).
const withoutAgentSection = (text) => {
	const lines = text.split('\n');
	const start = lines.indexOf('## Hand it to an agent');
	let end = start + 1;

	if (start === -1) throw new Error('the README has no section that hands the package to an agent');
	for (let fenced = false; end < lines.length && (fenced || !lines[end].startsWith('## ')); end++) {
		if (lines[end].startsWith('```')) fenced = !fenced;
	}
	return [...lines.slice(0, start), ...lines.slice(end)].join('\n');
};

if (!existsSync(join(repo, 'dist', 'cli.js'))) throw new Error('run `pnpm build` first');

const packages = join(workspace, 'packages');

mkdirSync(packages, { recursive: true });

// The package, exactly as it would be published.
const tarball = join(
	packages,
	run('npm', ['pack', '--silent', '--pack-destination', packages], repo).split('\n').at(-1)
);
const bare = join(packages, 'without-skill.tgz');

// And the baseline: the same package less skills/, and less the README's
// section that hands it to an agent.
if (BASELINE) {
	const packed = ['pack', '--silent', '--ignore-scripts', '--pack-destination', packages, BASELINE];

	renameSync(join(packages, run('npm', packed, repo).split('\n').at(-1)), bare);
} else {
	const before = join(packages, 'before');
	const unpacked = join(before, 'package');
	const readme = join(unpacked, 'README.md');

	rmSync(before, { recursive: true, force: true });
	mkdirSync(before);
	run('tar', ['-xzf', tarball, '-C', before]);
	rmSync(join(unpacked, 'skills'), { recursive: true });
	writeFileSync(readme, withoutAgentSection(readFileSync(readme, 'utf8')));
	renameSync(
		join(
			unpacked,
			run('npm', ['pack', '--silent', '--ignore-scripts'], unpacked).split('\n').at(-1)
		),
		bare
	);
}

// The master: four seconds of test pattern whose frame number can be read
// back off the screen. A block in the middle goes from black at frame 0 to
// white at frame 119, which is how grade.mjs knows what the canvas shows.
const master = join(workspace, 'templates', 'master.mp4');

mkdirSync(dirname(master), { recursive: true });

if (!existsSync(master)) {
	const filter = '[0][1]overlay=(W-w)/2:(H-h)/2:shortest=1,format=yuv420p';

	run('ffmpeg', [
		...['-hide_banner', '-loglevel', 'error', '-y'],
		...['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30'],
		...['-f', 'lavfi', '-i', "color=c=black:size=480x480:rate=30,format=gray,geq=lum='255*N/119'"],
		...['-filter_complex', filter, '-frames:v', '120'],
		...['-c:v', 'libx264', '-crf', '14', '-preset', 'fast', master]
	]);
}

const templates = { with_skill: tarball, without_skill: bare };
const sites = [...new Set(evals.map((e) => e.site))];
// Each site is the plain one with these folders' files laid over it, in order.
const layers = {
	site: [],
	'site-with-reel': ['site-with-reel'],
	'site-with-host': ['site-with-reel', 'site-with-host']
};
// The sites that start with a reel on them.
const encoded = new Set(['site-with-reel', 'site-with-host']);
let reels = null;

for (const [config, pkg] of Object.entries(templates)) {
	for (const site of sites) {
		const dir = join(workspace, 'templates', config, site);

		rmSync(dir, { recursive: true, force: true });
		cpSync(join(repo, 'evals', 'site'), dir, { recursive: true });
		for (const layer of layers[site]) cpSync(join(repo, 'evals', layer), dir, { recursive: true });
		install(dir);
		install(dir, pkg);
		cpSync(master, join(dir, 'master.mp4'));

		if (!encoded.has(site)) continue;

		// Encoding needs mp4box, which the package leaves to the project. Only
		// these sites encode here: in the plain one, installing it is the agent's.
		install(dir, 'mp4box@^2.4.1');

		// Its reels: encoded once, the same bytes for both packages.
		if (!reels) {
			reels = join(workspace, 'templates', 'reels');
			rmSync(reels, { recursive: true, force: true });
			run(
				'node',
				[
					'node_modules/@webflow/scrubreel/dist/cli.js',
					'encode',
					'hero=master.mp4',
					'--out',
					reels,
					'--quiet'
				],
				dir
			);
		}

		cpSync(reels, join(dir, 'public', 'reels'), { recursive: true });
	}
}

let port = 5401;

for (const { name, site } of evals) {
	for (const config of Object.keys(templates)) {
		const project = join(workspace, iteration, name, config, 'project');
		const manifest = join(project, 'package.json');

		rmSync(project, { recursive: true, force: true });
		mkdirSync(dirname(project), { recursive: true });
		const template = join(workspace, 'templates', config, site);

		cpSync(template, project, { recursive: true, verbatimSymlinks: true });
		writeFileSync(manifest, readFileSync(manifest, 'utf8').replaceAll('5400', String(port)));

		// site-with-host's production server (`npm start`) listens 50 above the dev server.
		const server = join(project, 'serve.mjs');

		if (existsSync(server))
			writeFileSync(server, readFileSync(server, 'utf8').replaceAll('5450', String(port + 50)));

		// npm records the tarball by a path relative to the template; keep it true here.
		for (const file of [manifest, join(project, 'package-lock.json')]) {
			writeFileSync(
				file,
				readFileSync(file, 'utf8').replaceAll(
					`file:${relative(template, packages)}/`,
					`file:${relative(project, packages)}/`
				)
			);
		}
		console.log(
			`${name} ${config}: ${project} (port ${port}${site === 'site-with-host' ? `, production ${port + 50}` : ''})`
		);
		port += 1;
	}
}
