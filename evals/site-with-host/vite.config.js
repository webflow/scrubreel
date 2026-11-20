import { defineConfig } from 'vite';
import { scrubreelRangePlugin } from '@webflow/scrubreel/vite';

export default defineConfig({
	optimizeDeps: { exclude: ['@webflow/scrubreel'] },
	plugins: [scrubreelRangePlugin()]
});
