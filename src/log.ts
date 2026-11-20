/**
 * Where the library's warnings go. `null` silences it; the default is console warn/error only.
 * Each call passes a message code, which `docs/messages.md` (shipped in the package) explains, then the
 * values that locate the problem: a URL, a status, an `Error`.
 */
export interface ReelLogger {
	info?(code: string, ...values: unknown[]): void;
	warn?(code: string, ...values: unknown[]): void;
	error?(code: string, ...values: unknown[]): void;
}

export const consoleLogger: ReelLogger = {
	warn: (code, ...values) => console.warn(`[scrubreel] ${code}`, ...values),
	error: (code, ...values) => console.error(`[scrubreel] ${code}`, ...values)
};

export function log(
	logger: ReelLogger | null | undefined,
	level: 'info' | 'warn' | 'error',
	code: string,
	...values: unknown[]
): void {
	logger?.[level]?.(code, ...values);
}

export const message = (code: string, ...values: unknown[]): string =>
	['scrubreel', code, ...values].join(' ');

export const fail = (code: string, ...values: unknown[]): Error =>
	new Error(message(code, ...values));
