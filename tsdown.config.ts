import { defineConfig } from 'tsdown';

const browser = {
	format: 'esm' as const,
	platform: 'browser' as const,
	// Native #private fields: the decoder and source use them throughout.
	target: 'es2022',
	// Minified and without maps: the .d.ts files carry the docs, and a page ships less.
	minify: true,
	sourcemap: false,
	// The build script clears dist once; clean:true on parallel configs races.
	clean: false
};

export default defineConfig([
	{
		...browser,
		entry: {
			index: 'src/index.ts',
			format: 'src/format.ts',
			plan: 'src/plan.ts',
			testing: 'src/testing.ts',
			scroll: 'src/scroll.ts',
			a11y: 'src/a11y.ts',
			cues: 'src/cues.ts',
			webgl: 'src/webgl.ts',
			element: 'src/element.ts',
			react: 'src/react.ts',
			svelte: 'src/svelte.ts',
			vue: 'src/vue.ts'
		},
		external: ['react', 'vue'],
		dts: { tsconfig: 'tsconfig.json' }
	},
	{
		...browser,
		// Its own config, so its own module graph: one self-contained file by
		// construction. The decoder code is duplicated in the main-thread chunk on
		// purpose: the fallback loads it there, and only when it is needed.
		entry: { worker: 'src/worker.ts' },
		dts: false,
		outputOptions: { inlineDynamicImports: true }
	},
	{
		// The inlineable parse-time handoff: one minified IIFE, no exports, no
		// sourcemap, since it is pasted into HTML.
		format: 'iife',
		platform: 'browser',
		target: 'es2020',
		minify: true,
		sourcemap: false,
		clean: false,
		entry: { handoff: 'src/handoff-entry.ts' },
		// tsdown names an IIFE `.iife.js`; the build script renames it to handoff.js.
		dts: false,
		outputOptions: { inlineDynamicImports: true }
	},
	{
		format: 'esm',
		platform: 'node',
		target: 'node22',
		minify: true,
		sourcemap: false,
		clean: false,
		// package.json says "type": "module", so plain .js is ESM; keep one extension across dist.
		fixedExtension: false,
		entry: {
			vite: 'src/vite.ts',
			encoder: 'src/encoder/index.ts',
			cli: 'src/encoder/cli.ts'
		},
		dts: { tsconfig: 'tsconfig.node.json' },
		external: ['mp4box', 'ffmpeg-static', 'ffprobe-static', 'vite']
	}
]);
