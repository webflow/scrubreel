// Cut a release: verify, bump (the guide's library-version too), changelog,
// publish to npm, then commit and tag.
// npm only publishes with two-factor auth or a granular token that bypasses
// it; anything after the version goes to `pnpm publish`, so a one-time code is
// `--otp=123456`. The push is left to you, and printed at the end.
//
//   node scripts/release.mjs 0.1.1 [--otp=123456]
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version ?? '')) {
	console.error('usage: node scripts/release.mjs <x.y.z> [pnpm publish flags]');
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

// Logged in, before anything is written.
try {
	sh('npm', ['whoami'], { capture: true });
} catch {
	console.error('not logged in to npm: run `npm login` first');
	process.exit(1);
}

// The guide names the version it was written for, and test/docs holds it to
// package.json's version, so the two move together.
const SKILL = 'skills/scrubreel/SKILL.md';
const skill = readFileSync(SKILL, 'utf8');
const libraryVersion = /^([ \t]*library-version: )(['"]?)[^'"\n]*\2[ \t]*$/m;
if (!libraryVersion.test(skill)) {
	console.error(`${SKILL} has no library-version`);
	process.exit(1);
}
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
pkg.version = version;
writeFileSync('package.json', JSON.stringify(pkg, null, '\t') + '\n');
writeFileSync(SKILL, skill.replace(libraryVersion, `$1'${version}'`));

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

// Publish before the commit and the tag, so a publish that fails leaves
// nothing behind but the bump, which one checkout undoes. The tree is dirty
// here on purpose, hence no git checks: the same checks ran above.
try {
	sh('pnpm', ['publish', '--no-git-checks', ...process.argv.slice(3)]);
} catch {
	console.error(
		`\npublish failed; nothing is committed or tagged. Undo the bump with:\n  git checkout package.json CHANGELOG.md ${SKILL}`
	);
	process.exit(1);
}

sh('git', ['add', 'package.json', 'CHANGELOG.md', SKILL]);
sh('git', ['commit', '-m', `chore: release v${version}`]);
sh('git', ['tag', '-a', `v${version}`, '-m', `v${version}`]);

console.log(
	`\n${pkg.name}@${version} published and tagged. Push with:\n  git push origin main v${version}`
);
