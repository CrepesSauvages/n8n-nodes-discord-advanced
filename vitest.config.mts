import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	resolve: {
		// n8n loads the CommonJS build; the ESM one floods the output with sourcemap warnings.
		alias: [
			{
				find: /^n8n-workflow$/,
				replacement: resolve('node_modules/n8n-workflow/dist/cjs/index.js'),
			},
		],
	},
	test: {
		globals: true,
		include: ['tests/**/*.test.ts'],
	},
});
