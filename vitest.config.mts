import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	resolve: {
		// n8n charge le build CommonJS ; celui en ESM inonde la sortie d'avertissements de sourcemap.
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
