// Cut a release, in two steps with a pull request between them, since `main`
// takes nothing else:
//
//   node scripts/release.mjs prepare x.y.z
//   node scripts/release.mjs publish
//
// `prepare` runs the checks, then commits the version, the guide's
// library-version and the changelog's heading to a new branch, release-x.y.z,
// for a pull request. `publish`, once that is merged, runs the checks on
// `main`, publishes it to npm and tags the commit. Both start from a clean
// `main` that is GitHub's, and leave the push to you, printed at the end.
//
// npm only publishes with two-factor auth or a granular token that bypasses
// it. It asks for the one-time code itself, once the checks are done: a code
// given ahead of them has expired by then. Anything after `publish` goes to
// `npm publish`: with `--dry-run`, nothing is published or tagged.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

// This library's own: the guide, and the checks, which are CI's.
const GUIDE = 'skills/scrubreel/SKILL.md';
const CHECKS = ['build', 'check', 'lint', 'check:pkg', 'test'];

const stop = (message, code = 1) => {
	console.error(message);
	process.exit(code);
};
const read = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'pipe', encoding: 'utf8' }).trim();
const run = (cmd, ...args) => {
	try {
		execFileSync(cmd, args, { stdio: 'inherit' });
	} catch {
		stop(`\nstopped at: ${cmd} ${args.join(' ')}`);
	}
};
const verify = () => CHECKS.forEach((script) => run('pnpm', ...script.split(' ')));

/** The commit to release from: a clean `main` that is GitHub's. */
function cleanMain() {
	if (read('git', 'status', '--porcelain')) stop('working tree is not clean');
	if (read('git', 'branch', '--show-current') !== 'main') stop('release from main');
	run('git', 'fetch', '--quiet', 'origin', 'main');
	const count = (range) => Number(read('git', 'rev-list', '--count', range));
	if (count('origin/main..HEAD')) stop('main has commits of its own: they need a pull request');
	if (count('HEAD..origin/main')) stop("main is behind GitHub's: run `git pull --ff-only` first");
	return read('git', 'rev-parse', 'HEAD');
}

/** Whether npm has the version. */
function published(name, version) {
	try {
		return read('npm', 'view', `${name}@${version}`, 'version') === version;
	} catch (error) {
		if (error.stderr.includes('E404')) return false;
		return stop(`npm could not say whether it has ${name}@${version}:\n${error.stderr}`);
	}
}

/** How a prepared changelog starts: the version's heading, with nothing unreleased over it. */
const heading = (version) => `## [Unreleased]\n\n## [${version}] - `;

function prepare(version) {
	const commit = cleanMain();
	const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
	const branch = `release-${version}`;
	if (published(pkg.name, version)) stop(`npm has ${pkg.name}@${version} already`);
	if (read('git', 'branch', '--list', branch)) stop(`there is a branch ${branch} already`);

	// Whatever can stop it comes before anything is written, so a red check
	// leaves nothing to undo.
	const guide = readFileSync(GUIDE, 'utf8');
	const libraryVersion = /^([ \t]*library-version: )(['"]?)[^'"\n]*\2[ \t]*$/m;
	if (!libraryVersion.test(guide)) stop(`${GUIDE} has no library-version`);
	const changelog = readFileSync('CHANGELOG.md', 'utf8');
	if (!changelog.includes('## [Unreleased]'))
		stop('CHANGELOG.md needs an "## [Unreleased]" section');
	verify();

	run('git', 'switch', '--create', branch, commit);
	pkg.version = version;
	writeFileSync('package.json', JSON.stringify(pkg, null, '\t') + '\n');
	// The guide names the version it was written for, and its test holds it to
	// package.json's, so the two move together.
	writeFileSync(GUIDE, guide.replace(libraryVersion, `$1'${version}'`));
	const date = new Date().toISOString().slice(0, 10);
	writeFileSync('CHANGELOG.md', changelog.replace('## [Unreleased]', heading(version) + date));
	const files = ['package.json', 'CHANGELOG.md', GUIDE];
	run('git', 'commit', '-m', `chore: release v${version}`, '--', ...files);

	console.log(
		`\n${pkg.name}@${version} is prepared on ${branch}. Open its pull request with:\n` +
			`  git push -u origin ${branch}\n` +
			`  gh pr create --base main --fill\n` +
			`Once that is merged, publish it with:\n` +
			`  git switch main && git pull --ff-only\n` +
			`  node scripts/release.mjs publish`
	);
}

function publish(flags) {
	const commit = cleanMain();
	const { name, version } = JSON.parse(readFileSync('package.json', 'utf8'));
	const tag = `v${version}`;
	const dryRun = flags.includes('--dry-run');
	if (published(name, version)) stop(`npm has ${name}@${version} already: prepare the next one`);
	if (!readFileSync('CHANGELOG.md', 'utf8').includes(heading(version)))
		stop(
			`${version} is not prepared: CHANGELOG.md needs its heading, with nothing unreleased over it`
		);
	if (read('git', 'tag', '--list', tag)) stop(`there is a tag ${tag} already`);
	if (!dryRun) {
		try {
			read('npm', 'whoami');
		} catch {
			stop('not logged in to npm: run `npm login` first');
		}
	}
	verify();
	// The checks take a while, and a version can't be published twice: look again.
	if (cleanMain() !== commit) stop('main moved while the checks ran: run it again');

	run('npm', 'publish', ...flags);
	if (dryRun) return console.log(`\ndry run: ${name}@${version} is not published or tagged`);
	run('git', 'tag', '-a', tag, '-m', tag, commit);
	console.log(
		`\n${name}@${version} published and tagged. Push the tag with:\n  git push origin ${tag}`
	);
}

const [step, ...rest] = process.argv.slice(2);
if (step === 'prepare' && rest.length === 1 && /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(rest[0]))
	prepare(rest[0]);
else if (step === 'publish' && (rest[0] ?? '-').startsWith('-')) publish(rest);
else
	stop(
		'usage: node scripts/release.mjs prepare <x.y.z>\n' +
			'       node scripts/release.mjs publish [npm publish flags]',
		2
	);
