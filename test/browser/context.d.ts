// What the browser project's global setup provides to its tests.
declare module 'vitest' {
	export interface ProvidedContext {
		scrubreelDemo: string | null;
		scrubreelAlphaDemo: string | null;
	}
}
export {};
