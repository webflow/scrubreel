import { commandLine, runFfmpeg, type Tools } from './ffmpeg';

export interface Logger {
	info(message: string): void;
	warn(message: string): void;
}

export const silentLogger: Logger = { info: () => {}, warn: () => {} };

export const consoleLogger: Logger = {
	info: (message) => console.log(message),
	warn: (message) => console.warn(message)
};

/** Runs ffmpeg, or under `dryRun` only records what it would have run. */
export interface Runner {
	readonly tools: Tools;
	readonly dryRun: boolean;
	/** Every ffmpeg invocation, in order, as shell lines. */
	readonly commands: string[];
	/** Run ffmpeg with `-hide_banner -v error -y` ahead of `args`. Rejects with its stderr. */
	ffmpeg(args: string[]): Promise<void>;
}

export function createRunner(tools: Tools, dryRun = false): Runner {
	const commands: string[] = [];
	return {
		tools,
		dryRun,
		commands,
		async ffmpeg(args) {
			commands.push(commandLine(tools.ffmpeg, args));
			if (!dryRun) await runFfmpeg(tools.ffmpeg, args);
		}
	};
}
