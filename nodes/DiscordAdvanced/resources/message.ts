import {
	UserError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeProperties,
} from 'n8n-workflow';
import { parseEmoji } from '../../shared/emoji';
import { idText, route } from '../../shared/http';
import { discordApi } from '../../shared/nodeApi';
import { messageFields, readMessageBody, readText } from '../messageBody';
import type { Resource } from './types';

const showFor = (...operation: string[]) => ({
	show: { resource: ['message'], operation },
});

const properties: INodeProperties[] = [
	{
		displayName: 'Channel or Thread',
		name: 'channelId',
		type: 'resourceLocator',
		default: { mode: 'list', value: '' },
		required: true,
		displayOptions: showFor('send', 'edit', 'removeReaction'),
		modes: [
			{
				displayName: 'From List',
				name: 'list',
				type: 'list',
				typeOptions: { searchListMethod: 'searchChannels', searchable: true },
			},
			{ displayName: 'By ID', name: 'id', type: 'string', placeholder: '1234567890123456789' },
		],
	},
	{
		displayName: 'Message ID',
		name: 'messageId',
		type: 'string',
		default: '',
		required: true,
		displayOptions: showFor('edit', 'removeReaction'),
	},
	...messageFields('message', ['send'], 'create'),
	...messageFields('message', ['edit'], 'edit'),
	{
		displayName: 'Reply to Message ID',
		name: 'replyToMessageId',
		type: 'string',
		default: '',
		displayOptions: showFor('send'),
		description: 'Leave empty to send a message that is not a reply',
	},
	{
		displayName: 'Notify Author',
		name: 'notifyAuthor',
		type: 'boolean',
		default: true,
		displayOptions: showFor('send'),
		description: 'Whether a reply notifies the author of the message it answers',
	},
	{
		displayName: 'Emoji',
		name: 'emoji',
		type: 'string',
		default: '',
		required: true,
		placeholder: '👍 or <:name:ID>',
		displayOptions: showFor('removeReaction'),
	},
];

/** `extractValue` : sans lui n8n rend l'objet du resourceLocator. */
function channelPath(this: IExecuteFunctions, i: number): string {
	const channelId = this.getNodeParameter('channelId', i, '', { extractValue: true });
	return route`/channels/${channelId}/messages`;
}

const messagePath = (context: IExecuteFunctions, i: number) =>
	channelPath.call(context, i) + route`/${context.getNodeParameter('messageId', i, '')}`;

export const message: Resource = {
	name: 'message',
	properties,
	operations: {
		async send(this: IExecuteFunctions, i: number) {
			const body = readMessageBody.call(this, i, 'create');
			const reply = readText.call(this, i, 'replyToMessageId', 'Reply to Message ID');
			// La valeur brute : convertie en texte, un nombre arrondi passerait le contrôle.
			if (reply) {
				const messageId = idText(this.getNodeParameter('replyToMessageId', i));
				body.message_reference = { message_id: messageId };
			}
			body.allowed_mentions = {
				...(body.allowed_mentions as IDataObject),
				replied_user: this.getNodeParameter('notifyAuthor', i, true) === true,
			};
			const path = channelPath.call(this, i);
			return (await discordApi.call(this, { method: 'POST', path, body })) as IDataObject;
		},
		async edit(this: IExecuteFunctions, i: number) {
			const body = readMessageBody.call(this, i, 'edit');
			const path = messagePath(this, i);
			return (await discordApi.call(this, { method: 'PATCH', path, body })) as IDataObject;
		},
		async removeReaction(this: IExecuteFunctions, i: number) {
			const emoji = parseEmoji(readText.call(this, i, 'emoji', 'Emoji'));
			if (!emoji) throw new UserError('Enter the emoji to remove');
			const path = messagePath(this, i) + route`/reactions/${emoji}/@me`;
			return (await discordApi.call(this, { method: 'DELETE', path })) as IDataObject;
		},
	},
};
