import type { IDataObject } from 'n8n-workflow';
import { parseEmoji } from '../shared/emoji';
import type { EventName, TriggerSettings } from './settings';

export interface EventDefinition {
	name: string;
	description: string;
	/** Discord name, e.g. `MESSAGE_CREATE`. */
	dispatch: string;
	dedupeKey(data: IDataObject): string | undefined;
	accepts(data: IDataObject, settings: TriggerSettings, botUserId: string): boolean;
	output?(data: IDataObject): IDataObject;
}

/** Message, reply, slash command and context menu: any other type is a system message. */
const ORDINARY_MESSAGE_TYPES: readonly unknown[] = [0, 19, 20, 23];

/** Also false for a missing author: it could be a bot. */
const isHuman = (user: unknown) => Boolean(user) && !(user as IDataObject).bot;

/** The same emoji arrives with or without this selector, depending on the device. */
const withoutSelector = (text: string) => text.replaceAll('\uFE0F', '');

function matchesEmoji(filter: string, emoji: unknown): boolean {
	const wanted = withoutSelector(parseEmoji(filter));
	if (wanted === '') return true;
	const { id, name } = (emoji ?? {}) as { id?: string | null; name?: string | null };
	const sameName = (text: string) => Boolean(name) && text === withoutSelector(name as string);
	// In `name:id`, only the ID matters: a server emoji can be renamed.
	const [, wantedId] = /^\w+:(\d+)$/.exec(wanted) ?? [];
	if (wantedId) return wantedId === id;
	const [, wantedName] = /^:(\w+):$/.exec(wanted) ?? [];
	if (wantedName) return sameName(wantedName);
	return wanted === id || sameName(wanted);
}

/** The bot's reactions would retrigger the workflows that add or remove some. */
const isWantedReaction = (data: IDataObject, { emoji }: TriggerSettings, botUserId: string) =>
	Boolean(data.user_id) && data.user_id !== botUserId && matchesEmoji(emoji, data.emoji);

export const EVENTS: Record<EventName, EventDefinition> = {
	messageCreated: {
		name: 'Message Created',
		description: 'When a message is posted in a channel or thread',
		dispatch: 'MESSAGE_CREATE',
		dedupeKey: ({ id }) => id as string | undefined,
		// The bot's messages would endlessly retrigger a workflow that replies in the same channel.
		accepts: (data, { ignoreBots, includeSystem, pattern }, botUserId) =>
			(data.author as IDataObject | undefined)?.id !== botUserId &&
			(!ignoreBots || (isHuman(data.author) && !data.webhook_id)) &&
			(includeSystem || ORDINARY_MESSAGE_TYPES.includes(data.type)) &&
			(!pattern || (typeof data.content === 'string' && pattern.test(data.content))),
	},
	reactionAdded: {
		name: 'Reaction Added',
		description: 'When someone adds a reaction to a message',
		dispatch: 'MESSAGE_REACTION_ADD',
		dedupeKey: () => undefined,
		accepts: (data, settings, botUserId) =>
			isWantedReaction(data, settings, botUserId) &&
			(!settings.ignoreBots || isHuman((data.member as IDataObject | undefined)?.user)),
	},
	reactionRemoved: {
		name: 'Reaction Removed',
		description: 'When a reaction is removed from a message',
		dispatch: 'MESSAGE_REACTION_REMOVE',
		dedupeKey: () => undefined,
		// Discord does not say whether the author is a bot: `ignoreBots` cannot apply.
		accepts: isWantedReaction,
	},
	threadCreated: {
		name: 'Thread Created',
		description: 'When a new thread or forum post is created',
		dispatch: 'THREAD_CREATE',
		// Same `id` when the bot joins the thread: if recorded, the creation would be discarded.
		dedupeKey: (data) => (data.newly_created === true ? (data.id as string) : undefined),
		// Without `newly_created`, the bot has only just joined an existing thread.
		// A thread opened by the bot would endlessly retrigger a workflow that opens one.
		accepts: (data, { channelIds }, botUserId) =>
			data.newly_created === true &&
			data.owner_id !== botUserId &&
			(channelIds.length === 0 || channelIds.includes(data.parent_id as string)),
	},
};
