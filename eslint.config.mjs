import { configWithoutCloudSupport } from '@n8n/node-cli/eslint';

export default [
	...configWithoutCloudSupport,
	{
		// Choix assumé : on réutilise le credential Discord de n8n pour ne pas ressaisir le token.
		// Le paquet renonce donc à la vérification par n8n.
		files: ['nodes/**/*.ts'],
		rules: { '@n8n/community-nodes/no-credential-reuse': 'off' },
	},
];
