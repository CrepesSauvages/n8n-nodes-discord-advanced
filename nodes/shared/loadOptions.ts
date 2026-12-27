import type { ILoadOptionsFunctions, INodePropertyOptions } from 'n8n-workflow';
import { route } from './http';
import { discordApi } from './nodeApi';

/** Texte, vocal, annonces, scène, forum, médias : tous acceptent des messages ou des fils. */
const LISTENABLE_TYPES: readonly number[] = [0, 2, 5, 13, 15, 16];

interface Named {
	id: string;
	name: string;
}

export async function getGuilds(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	// shortcut: première page seulement (200 serveurs), paginer si un bot en dépasse autant.
	const guilds = (await discordApi.call(this, {
		method: 'GET',
		path: '/users/@me/guilds',
	})) as Named[];
	return guilds.map(({ id, name }) => ({ name, value: id }));
}

export async function getChannels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const guildId = this.getCurrentNodeParameter('guildId');
	if (typeof guildId !== 'string' || guildId === '' || guildId === 'all') return [];
	const channels = (await discordApi.call(this, {
		method: 'GET',
		path: route`/guilds/${guildId}/channels`,
	})) as Array<Named & { type: number }>;
	return channels
		.filter(({ type }) => LISTENABLE_TYPES.includes(type))
		.sort((a, b) => a.name.localeCompare(b.name))
		.map(({ id, name }) => ({ name: `#${name}`, value: id }));
}
