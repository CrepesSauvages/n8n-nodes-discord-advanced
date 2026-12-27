import type {
	ILoadOptionsFunctions,
	INodeListSearchResult,
	INodePropertyOptions,
} from 'n8n-workflow';
import { route } from './http';
import { discordApi } from './nodeApi';

/** Text, voice, announcement, stage, forum, media: all of them accept messages or threads. */
const LISTENABLE_TYPES: readonly number[] = [0, 2, 5, 13, 15, 16];

interface Named {
	id: string;
	name: string;
}

async function guildChannels(
	this: ILoadOptionsFunctions,
	guildId: string,
	types: readonly number[],
): Promise<Named[]> {
	const channels = (await discordApi.call(this, {
		method: 'GET',
		path: route`/guilds/${guildId}/channels`,
	})) as Array<Named & { type: number }>;
	return channels.filter(({ type }) => types.includes(type));
}

export async function getGuilds(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	// shortcut: first page only (200 servers), paginate if a bot exceeds that.
	const guilds = (await discordApi.call(this, {
		method: 'GET',
		path: '/users/@me/guilds',
	})) as Named[];
	return guilds.map(({ id, name }) => ({ name, value: id }));
}

export async function getChannels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const guildId = this.getCurrentNodeParameter('guildId');
	if (typeof guildId !== 'string' || guildId === '' || guildId === 'all') return [];
	const channels = await guildChannels.call(this, guildId, LISTENABLE_TYPES);
	return channels
		.sort((a, b) => a.name.localeCompare(b.name))
		.map(({ id, name }) => ({ name: `#${name}`, value: id }));
}

/** Searches every server for the channels of the requested types. */
const channelSearch = (types: readonly number[]) =>
	async function (this: ILoadOptionsFunctions, filter = ''): Promise<INodeListSearchResult> {
		// shortcut: 25 servers in the list, beyond that enter the ID; paginate if a bot has more
		const guilds = (await getGuilds.call(this)).slice(0, 25);
		const perGuild = await Promise.all(
			guilds.map(async (guild) => {
				const channels = await guildChannels.call(this, String(guild.value), types);
				return channels.map(({ id, name }) => ({ name: `#${name} (${guild.name})`, value: id }));
			}),
		);
		const needle = filter.toLowerCase();
		const results = perGuild
			.flat()
			.filter(({ name }) => name.toLowerCase().includes(needle))
			.sort((a, b) => a.name.localeCompare(b.name));
		return { results };
	};

/** The channels a message can be sent to directly. */
export const searchChannels = channelSearch([0, 2, 5, 13]);

/** The channels a thread can be opened in. */
export const searchThreadParents = channelSearch([0, 5]);

/** Forum and media channels: a post there is a thread. */
export const searchForums = channelSearch([15, 16]);
