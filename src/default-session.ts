import { fail } from './log';
import { ReelSession, type SessionOptions } from './session';

let defaultSession: ReelSession | null = null;
let pendingOptions: SessionOptions | null = null;

/**
 * Set the options the default session is created with. Call it first, before `session()` and
 * before any `ReelPool`, `Scrubreel` or adapter is made: one already holding the default session
 * is left with a disposed one. Once the session has been used, the call throws until `shutdown()`.
 */
export function configure(options: SessionOptions): void {
	if (defaultSession) {
		if (defaultSession.used) {
			throw fail('E3');
		}
		defaultSession.dispose();
		defaultSession = null;
	}
	pendingOptions = options;
}

/**
 * The default `ReelSession`, created on first use. The root functions, `ReelPool`, `Scrubreel` and
 * the framework adapters use it unless given another. Do not `dispose()` it: `shutdown()` does,
 * and lets the next use make a new one.
 */
export function session(): ReelSession {
	return (defaultSession ??= new ReelSession(pendingOptions ?? {}));
}

/** Which decode mode the default session settled on. */
export function decodeMode(): 'undecided' | 'worker' | 'main' {
	return defaultSession?.mode ?? 'undecided';
}

/**
 * Tear the default session down: worker terminated, reels disposed, cache dropped. The next use
 * creates a new one, from the options last given to `configure`.
 */
export function shutdown(): void {
	defaultSession?.dispose();
	defaultSession = null;
}
