import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';
import { scrubreelRangePlugin } from './src/vite.ts';

export default defineConfig({
	test: {
		projects: [
			{
				test: {
					name: 'unit',
					environment: 'node',
					include: ['src/**/*.test.ts']
				}
			},
			{
				test: {
					name: 'encoder',
					environment: 'node',
					include: ['test/encoder/**/*.test.ts'],
					testTimeout: 180_000
				}
			},
			{ test: { name: 'vite', environment: 'node', include: ['test/vite/**/*.test.ts'] } },
			{ test: { name: 'docs', environment: 'node', include: ['test/docs/**/*.test.ts'] } },
			{
				// The built package, in a real browser: `pnpm test:browser`.
				plugins: [scrubreelRangePlugin({ dirs: ['test/browser/.cache'], prefix: '/reels/' })],
				resolve: {
					// Exact matches: a bare `@webflow/scrubreel` prefix alias would swallow the sub-paths.
					alias: [
						{
							find: /^@webflow\/scrubreel\/element$/,
							replacement: new URL('./dist/element.js', import.meta.url).pathname
						},
						{
							find: /^@webflow\/scrubreel$/,
							replacement: new URL('./dist/index.js', import.meta.url).pathname
						}
					]
				},
				test: {
					name: 'browser',
					include: ['test/browser/**/*.test.ts'],
					globalSetup: ['test/browser/setup.ts'],
					browser: {
						enabled: true,
						headless: true,
						provider: playwright(),
						instances: [{ browser: 'chromium' }]
					}
				}
			}
		]
	}
});
