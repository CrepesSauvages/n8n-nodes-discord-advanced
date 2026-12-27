import { version } from '../../package.json';

export const API_BASE = 'https://discord.com/api/v10';

export const USER_AGENT = `DiscordBot (https://github.com/CrepesSauvages/n8n-nodes-discord-advanced, ${version})`;

export const Intent = {
	GUILDS: 1 << 0,
	GUILD_MESSAGES: 1 << 9,
	GUILD_MESSAGE_REACTIONS: 1 << 10,
	MESSAGE_CONTENT: 1 << 15,
} as const;

export const ContentFlag = {
	GATEWAY_MESSAGE_CONTENT: 1 << 18,
	GATEWAY_MESSAGE_CONTENT_LIMITED: 1 << 19,
} as const;

export const MessageFlag = {
	EPHEMERAL: 1 << 6,
	LOADING: 1 << 7,
} as const;

/** Codes de fermeture du Gateway après lesquels se reconnecter ne sert à rien. */
export const FATAL_CLOSE_CODES: readonly number[] = [4004, 4010, 4011, 4012, 4013, 4014];
