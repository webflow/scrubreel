import { svelte } from '@sveltejs/vite-plugin-svelte';
import vue from '@vitejs/plugin-vue';
import { scrubreelHandoffPlugin, scrubreelRangePlugin } from '@webflow/scrubreel/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		// Correct suffix-Range answers for public/reels, plus two ways to pace the
		// bytes: a query parameter for the progressive feature, which wants a fresh
		// URL per run anyway, and a header for the persistent cache, where the URL
		// is the cache key and must not move.
		scrubreelRangePlugin({ throttleParam: 'throttle', throttleHeader: 'x-scrubreel-throttle' }),
		// The parse-time handoff: the first reel's download starts before the
		// module graph does. One page now, so it goes on that page.
		scrubreelHandoffPlugin({
			manifest: '/reels/manifest.json',
			reel: 'solar',
			include: (file) => /index\.html$/.test(file)
		}),
		vue(),
		svelte()
	],
	optimizeDeps: { exclude: ['@webflow/scrubreel'] },
	// Honor PORT so a harness that assigns one is obeyed exactly.
	server: { port: Number(process.env.PORT) || 5173, strictPort: Boolean(process.env.PORT) }
});
