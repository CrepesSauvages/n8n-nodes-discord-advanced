import {
	UserError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeProperties,
	type INodePropertyOptions,
} from 'n8n-workflow';
import { idText, route } from '../../shared/http';
import { discordApi } from '../../shared/nodeApi';
import { channelField, readChannelId } from '../channel';
import { messageFields, readMessageBody, toText } from '../messageBody';
import type { Resource } from './types';

const showFor = (...operation: string[]) => ({
	show: { resource: ['thread'], operation },
});

const durations: INodePropertyOptions[] = [
	{ name: '1 Day', value: 1440 },
	{ name: '1 Hour', value: 60 },
	{ name: '1 Week', value: 10080 },
	{ name: '3 Days', value: 4320 },
];

const properties: INodeProperties[] = [
	channelField('Channel', 'searchThreadParents', showFor('create')),
	channelField('Forum Channel', 'searchForums', showFor('createForumPost')),
	{
		displayName: 'Start From',
		name: 'startFrom',
		type: 'options',
		noDataExpression: true,
		options: [
			{ name: 'Channel', value: 'channel' },
			{ name: 'Message', value: 'message' },
		],
		default: 'message',
		displayOptions: showFor('create'),
	},
	{
		displayName: 'Message ID',
		name: 'messageId',
		type: 'string',
		default: '',
		required: true,
		displayOptions: { show: { ...showFor('create').show, startFrom: ['message'] } },
	},
	{
		displayName: 'Thread Type',
		name: 'threadType',
		type: 'options',
		options: [
			{ name: 'Private', value: 'private' },
			{ name: 'Public', value: 'public' },
		],
		default: 'public',
		description:
			'Private threads only exist in text channels. In an announcement channel, start from a message instead.',
		displayOptions: { show: { ...showFor('create').show, startFrom: ['channel'] } },
	},
	{
		displayName: 'Name',
		name: 'name',
		type: 'string',
		default: '',
		required: true,
		displayOptions: showFor('create', 'createForumPost'),
	},
	...messageFields('thread', ['createForumPost'], 'create'),
	{
		displayName: 'Tag IDs',
		name: 'appliedTags',
		type: 'string',
		default: '',
		placeholder: '1234567890123456789, 9876543210987654321',
		displayOptions: showFor('createForumPost'),
		description: 'IDs of the forum tags to apply, separated by commas',
	},
	{
		displayName: 'Auto-Archive After',
		name: 'autoArchive',
		type: 'options',
		options: [...durations, { name: 'Discord Default', value: '' }],
		default: '',
		displayOptions: showFor('create', 'createForumPost'),
	},
	{
		displayName: 'Thread ID',
		name: 'threadId',
		type: 'string',
		default: '',
		required: true,
		displayOptions: showFor('update'),
	},
	{
		displayName: 'Update Fields',
		name: 'updateFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: showFor('update'),
		options: [
			{
				displayName: 'Archived',
				name: 'archived',
				type: 'boolean',
				default: false,
				description:
					'Whether the thread is archived. Send your last message before archiving: a message sent to an archived thread reopens it.',
			},
			{
				displayName: 'Auto-Archive After',
				name: 'autoArchive',
				type: 'options',
				options: durations,
				default: 1440,
			},
			{ displayName: 'Locked', name: 'locked', type: 'boolean', default: false },
			{ displayName: 'Name', name: 'name', type: 'string', default: '' },
		],
	},
	{
		displayName: 'Server Name or ID',
		name: 'guildId',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getGuilds' },
		required: true,
		default: '',
		displayOptions: showFor('listActive'),
		description:
			'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
	},
	{
		displayName: 'Channel Name or ID',
		name: 'parentChannelId',
		type: 'options',
		typeOptions: { loadOptionsMethod: 'getChannels', loadOptionsDependsOn: ['guildId'] },
		default: '',
		displayOptions: showFor('listActive'),
		description:
			'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
		hint: 'Leave empty to list the threads of every channel. Choose a server first.',
	},
];

const readName = (value: unknown): string => {
	const name = toText(value, 'Name');
	if (!name) throw new UserError('Enter a thread name');
	return name;
};

const readDuration = (value: unknown): number => {
	const minutes = Number(value);
	if (!durations.some((duration) => duration.value === minutes)) {
		throw new UserError('Auto-Archive After must be 60, 1440, 4320 or 10080');
	}
	return minutes;
};

/** The name and the duration, common to both kinds of creation. */
function readNewThread(this: IExecuteFunctions, i: number): IDataObject {
	const body: IDataObject = { name: readName(this.getNodeParameter('name', i, '')) };
	const duration = this.getNodeParameter('autoArchive', i, '') ?? '';
	if (duration !== '') body.auto_archive_duration = readDuration(duration);
	return body;
}

const readTags = (value: unknown): string[] => {
	if (typeof value === 'string') {
		const parts = value.split(',').filter((part) => part.trim());
		return parts.map(idText);
	}
	if (value === undefined || value === null) return [];
	return [value].flat().map(idText);
};

/** Only the added fields are sent; `JSON.stringify` would drop an `undefined` silently. */
const readUpdate = (fields: IDataObject): IDataObject => {
	const body: IDataObject = {};
	if ('name' in fields) body.name = readName(fields.name);
	for (const [field, label] of [
		['archived', 'Archived'],
		['locked', 'Locked'],
	]) {
		if (!(field in fields)) continue;
		if (typeof fields[field] !== 'boolean') throw new UserError(`${label} must be true or false`);
		body[field] = fields[field];
	}
	if ('autoArchive' in fields) body.auto_archive_duration = readDuration(fields.autoArchive);
	if (!Object.keys(body).length) throw new UserError('Choose at least one field to update');
	return body;
};

export const thread: Resource = {
	name: 'thread',
	properties,
	operations: {
		async create(this: IExecuteFunctions, i: number) {
			const body = readNewThread.call(this, i);
			const channelPath = route`/channels/${readChannelId.call(this, i)}`;
			let path: string;
			if (this.getNodeParameter('startFrom', i, 'message') === 'channel') {
				const threadType = this.getNodeParameter('threadType', i, 'public');
				// Falling back to "public" would show the whole channel a thread meant to be private.
				if (threadType !== 'public' && threadType !== 'private') {
					throw new UserError('Thread Type must be public or private');
				}
				// Without `type`, Discord opens a private thread.
				body.type = threadType === 'private' ? 12 : 11;
				path = `${channelPath}/threads`;
			} else {
				const messageId = this.getNodeParameter('messageId', i, '');
				path = channelPath + route`/messages/${messageId}/threads`;
			}
			return (await discordApi.call(this, { method: 'POST', path, body })) as IDataObject;
		},
		async createForumPost(this: IExecuteFunctions, i: number) {
			const body = readNewThread.call(this, i);
			const tags = readTags(this.getNodeParameter('appliedTags', i, ''));
			if (tags.length) body.applied_tags = tags;
			body.message = readMessageBody.call(this, i, 'create');
			const path = route`/channels/${readChannelId.call(this, i)}/threads`;
			return (await discordApi.call(this, { method: 'POST', path, body })) as IDataObject;
		},
		async update(this: IExecuteFunctions, i: number) {
			const fields = this.getNodeParameter('updateFields', i, {});
			// `in` on a string throws an error that copies the value.
			if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) {
				throw new UserError('Update Fields must be an object');
			}
			const body = readUpdate(fields as IDataObject);
			const path = route`/channels/${this.getNodeParameter('threadId', i, '')}`;
			return (await discordApi.call(this, { method: 'PATCH', path, body })) as IDataObject;
		},
		async listActive(this: IExecuteFunctions, i: number) {
			const parent = this.getNodeParameter('parentChannelId', i, '');
			// An empty expression must not widen the list to the whole server.
			if (typeof parent !== 'string') {
				throw new UserError(
					'Channel must be text: leave it empty to list the threads of every channel',
				);
			}
			const path = route`/guilds/${this.getNodeParameter('guildId', i, '')}/threads/active`;
			const { threads } = (await discordApi.call(this, { method: 'GET', path })) as {
				threads: IDataObject[];
			};
			return parent ? threads.filter(({ parent_id }) => parent_id === parent.trim()) : threads;
		},
	},
};
