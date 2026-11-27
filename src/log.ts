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

/**
 * The error the library throws, or rejects a promise with, for each code under "Errors" in
 * `docs/messages.md`. `code` is that code, and `values` are the values that follow it in the
 * message, as text: for `E5`, the reel's codec string. A reel that fails in the decode worker
 * rejects with one too, with the same `code` and `values`.
 */
export class ReelError extends Error {
	readonly code: string;
	readonly values: readonly string[];

	constructor(code: string, values: readonly unknown[] = []) {
		super(message(code, ...values));
		this.name = 'ReelError';
		this.code = code;
		this.values = values.map((value) => (value == null ? '' : String(value)));
	}
}

export const fail = (code: string, ...values: unknown[]): ReelError => new ReelError(code, values);

/** @internal An error as it crosses the worker boundary. */
export interface WireError {
	message: string;
	code?: string;
	values?: string[];
}

/** @internal */
export function toWire(error: unknown): WireError {
	if (error instanceof ReelError) {
		return { message: error.message, code: error.code, values: [...error.values] };
	}
	return { message: error instanceof Error ? error.message : String(error) };
}

/** @internal */
export function fromWire(wire: WireError): Error {
	return wire.code ? new ReelError(wire.code, wire.values ?? []) : new Error(wire.message);
}
