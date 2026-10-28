import { defineConfig } from 'vite';
import { scrubreelRangePlugin } from 'scrubreel/vite';

export default defineConfig({
	optimizeDeps: { exclude: ['scrubreel'] },
	plugins: [scrubreelRangePlugin()]
});
