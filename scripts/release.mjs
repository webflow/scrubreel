// Cut a release: bump (package.json, the guide's library-version, and the
// install tag in the README and the prompts), changelog, verify, then a tag whose commit carries
// dist/; main stays dist-free. Consumers install the tag as a git dependency.
//
//   node scripts/release.mjs 0.1.0
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version ?? '')) {
	console.error('usage: node scripts/release.mjs <x.y.z>');
	process.exit(2);
}
const sh = (cmd, args, opts = {}) =>
	execFileSync(cmd, args, { stdio: opts.capture ? 'pipe' : 'inherit', encoding: 'utf8' });

if (sh('git', ['status', '--porcelain'], { capture: true }).trim()) {
	console.error('working tree is not clean');
	process.exit(1);
}
if (sh('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { capture: true }).trim() !== 'main') {
	console.error('release from main');
	process.exit(1);
}

// The guide names the version it was written for, and the README the tag to
// install. test/docs holds both to package.json's version, so they move with
// it. Both are checked before anything is written.
const SKILL = 'skills/scrubreel/SKILL.md';
const skill = readFileSync(SKILL, 'utf8');
const libraryVersion = /^([ \t]*library-version: )(['"]?)[^'"\n]*\2[ \t]*$/m;
if (!libraryVersion.test(skill)) {
	console.error(`${SKILL} has no library-version`);
	process.exit(1);
}
const readme = readFileSync('README.md', 'utf8');
const install = /\bscrubreel@github:webflow\/wf-scrubreel#v[^\s`]+/g;
if (!readme.match(install)) {
	console.error('README.md has no scrubreel@github:webflow/wf-scrubreel#v<version> to install');
	process.exit(1);
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
pkg.version = version;
writeFileSync('package.json', JSON.stringify(pkg, null, '\t') + '\n');
writeFileSync(SKILL, skill.replace(libraryVersion, `$1'${version}'`));
writeFileSync(
	'README.md',
	readme.replace(install, `scrubreel@github:webflow/wf-scrubreel#v${version}`)
);
// The prompts that install name the tag too, and the runs carry them word for word.
const PROMPTS = 'skills/scrubreel/assets/prompts.json';
const EVALS = 'evals/evals.json';
for (const file of [PROMPTS, EVALS]) {
	writeFileSync(
		file,
		readFileSync(file, 'utf8').replace(install, `scrubreel@github:webflow/wf-scrubreel#v${version}`)
	);
}

const date = new Date().toISOString().slice(0, 10);
const changelog = readFileSync('CHANGELOG.md', 'utf8');
if (!changelog.includes('## [Unreleased]')) {
	console.error('CHANGELOG.md needs an "## [Unreleased]" section');
	process.exit(1);
}
writeFileSync(
	'CHANGELOG.md',
	changelog.replace('## [Unreleased]', `## [Unreleased]\n\n## [${version}] - ${date}`)
);

sh('pnpm', ['build']);
sh('pnpm', ['check']);
sh('pnpm', ['check:pkg']);
sh('pnpm', ['test']);

sh('git', ['add', 'package.json', 'CHANGELOG.md', SKILL, 'README.md', PROMPTS, EVALS]);
sh('git', ['commit', '-m', `chore: release v${version}`]);
const releaseCommit = sh('git', ['rev-parse', 'HEAD'], { capture: true }).trim();

// The tag: main's release commit plus one detached commit adding dist/.
sh('git', ['checkout', '--detach']);
sh('git', ['add', '-f', 'dist']);
sh('git', ['commit', '-m', `build: v${version} (dist)`]);
sh('git', ['tag', '-a', `v${version}`, '-m', `v${version}`]);
sh('git', ['checkout', 'main']);

console.log(
	`\nv${version} tagged at ${releaseCommit} + dist. Push with:\n  git push origin main v${version}`
);
