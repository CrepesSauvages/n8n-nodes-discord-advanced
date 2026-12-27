import type { INodeProperties, INodePropertyOptions } from 'n8n-workflow';
import { EVENTS } from './events';

export const eventOptions: INodePropertyOptions[] = Object.entries(EVENTS).map(
	([value, { name, description }]) => ({ name, value, description }),
);

const showFor = (...event: string[]) => ({ show: { event } });

export const properties: INodeProperties[] = [
	{
		displayName: 'Event',
		name: 'event',
		type: 'options',
		noDataExpression: true,
		options: eventOptions,
		default: 'messageCreated',
	},
	{
		displayName: 'Server Name or ID',
		name: 'guildId',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getGuilds' },
		required: true,
		default: '',
		description:
			'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
	},
	{
		displayName: 'Channel Names or IDs',
		name: 'channelIds',
		type: 'multiOptions',
		typeOptions: { loadOptionsMethod: 'getChannels', loadOptionsDependsOn: ['guildId'] },
		default: [],
		description:
			'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
		hint: 'Leave empty to listen to every channel. Choose a server first.',
	},
	{
		displayName: 'Include Threads',
		name: 'includeThreads',
		type: 'boolean',
		default: true,
		displayOptions: showFor('messageCreated', 'reactionAdded', 'reactionRemoved'),
		description:
			'Whether to also listen to the threads of the chosen channels. Forum posts are threads: keep this on for a forum channel. Without a chosen channel, threads are always included.',
	},
	{
		displayName: 'Ignore Bots',
		name: 'ignoreBots',
		type: 'boolean',
		default: true,
		displayOptions: showFor('messageCreated', 'reactionAdded'),
		description:
			"Whether to ignore other bots and webhooks. This bot's own messages, reactions and threads are always ignored. If you turn this off, a workflow that answers through a webhook in the same channel triggers itself again.",
	},
	{
		displayName:
			"Discord does not say whether a removed reaction came from another bot, so only this bot's own reactions are ignored.",
		name: 'reactionRemovedNotice',
		type: 'notice',
		default: '',
		displayOptions: showFor('reactionRemoved'),
	},
	{
		displayName: 'Include System Messages',
		name: 'includeSystem',
		type: 'boolean',
		default: false,
		displayOptions: showFor('messageCreated'),
		description: 'Whether to also receive system messages, such as member joins and pins',
	},
	{
		displayName: 'Read Message Content',
		name: 'readContent',
		type: 'boolean',
		default: true,
		displayOptions: showFor('messageCreated'),
		description:
			'Whether to receive the text, attachments and embeds of messages. The Message Content intent must be enabled in the Discord Developer Portal (Bot > Privileged Gateway Intents).',
	},
	{
		displayName: 'Message Pattern',
		name: 'pattern',
		type: 'string',
		default: '',
		placeholder: '^!(idea|bug)',
		displayOptions: { show: { event: ['messageCreated'], readContent: [true] } },
		description:
			'Only messages whose text matches this regular expression start the workflow. Also accepts the /pattern/flags form.',
	},
	{
		displayName: 'Emoji',
		name: 'emoji',
		type: 'string',
		default: '',
		displayOptions: showFor('reactionAdded', 'reactionRemoved'),
		description:
			'The emoji itself, or the name or ID of a server emoji. Shortcodes such as :thumbsup: do not work for standard emojis, and a skin tone is a different emoji. Leave empty for any emoji.',
	},
];
