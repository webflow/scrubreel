/**
 * Where the library's warnings go. `null` silences it; the default is console warn/error only.
 * Each call passes a message code, which `docs/messages.md` and
 * https://skyline.webflow.io/scrubreel/messages explain, then the values that locate the problem: a URL, a
 * status, an `Error`.
 */
export interface ReelLogger {
	info?(code: string, ...values: unknown[]): void;
	warn?(code: string, ...values: unknown[]): void;
	error?(code: string, ...values: unknown[]): void;
}

const link = (code: string) =>
	`https://skyline.webflow.io/scrubreel/messages#${code.toLowerCase()}`;

export const consoleLogger: ReelLogger = {
	warn: (code, ...values) => console.warn(`[scrubreel] ${code}`, ...values, link(code)),
	error: (code, ...values) => console.error(`[scrubreel] ${code}`, ...values, link(code))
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
	['scrubreel', code, ...values, link(code)].join(' ');

export const fail = (code: string, ...values: unknown[]): Error =>
	new Error(message(code, ...values));
