import type { IDataObject } from 'n8n-workflow';
import { parseEmoji } from '../shared/emoji';
import type { EventName, TriggerSettings } from './settings';

export interface EventDefinition {
	name: string;
	description: string;
	/** Nom Discord, ex. `MESSAGE_CREATE`. */
	dispatch: string;
	dedupeKey(data: IDataObject): string | undefined;
	accepts(data: IDataObject, settings: TriggerSettings, botUserId: string): boolean;
	output?(data: IDataObject): IDataObject;
}

/** Message, réponse, slash command et menu contextuel : tout autre type est un message système. */
const ORDINARY_MESSAGE_TYPES: readonly unknown[] = [0, 19, 20, 23];

/** Faux aussi pour un auteur absent : ce pourrait être un bot. */
const isHuman = (user: unknown) => Boolean(user) && !(user as IDataObject).bot;

/** Un même emoji arrive avec ou sans ce sélecteur, selon l'appareil. */
const withoutSelector = (text: string) => text.replaceAll('\uFE0F', '');

function matchesEmoji(filter: string, emoji: unknown): boolean {
	const wanted = withoutSelector(parseEmoji(filter));
	if (wanted === '') return true;
	const { id, name } = (emoji ?? {}) as { id?: string | null; name?: string | null };
	const sameName = (text: string) => Boolean(name) && text === withoutSelector(name as string);
	// Dans `nom:id`, seul l'ID compte : un emoji de serveur peut être renommé.
	const [, wantedId] = /^\w+:(\d+)$/.exec(wanted) ?? [];
	if (wantedId) return wantedId === id;
	const [, wantedName] = /^:(\w+):$/.exec(wanted) ?? [];
	if (wantedName) return sameName(wantedName);
	return wanted === id || sameName(wanted);
}

/** Les réactions du bot relanceraient les workflows qui en ajoutent ou en retirent. */
const isWantedReaction = (data: IDataObject, { emoji }: TriggerSettings, botUserId: string) =>
	Boolean(data.user_id) && data.user_id !== botUserId && matchesEmoji(emoji, data.emoji);

export const EVENTS: Record<EventName, EventDefinition> = {
	messageCreated: {
		name: 'Message Created',
		description: 'When a message is posted in a channel or thread',
		dispatch: 'MESSAGE_CREATE',
		dedupeKey: ({ id }) => id as string | undefined,
		// Les messages du bot relanceraient sans fin un workflow qui répond dans le même salon.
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
		// Discord ne dit pas si l'auteur est un bot : `ignoreBots` ne peut pas s'appliquer.
		accepts: isWantedReaction,
	},
	threadCreated: {
		name: 'Thread Created',
		description: 'When a new thread or forum post is created',
		dispatch: 'THREAD_CREATE',
		// Même `id` quand le bot rejoint le fil : retenu, il ferait écarter la création.
		dedupeKey: (data) => (data.newly_created === true ? (data.id as string) : undefined),
		// Sans `newly_created`, le bot vient seulement de rejoindre un fil existant.
		// Un fil du bot relancerait sans fin un workflow qui en ouvre un.
		accepts: (data, { channelIds }, botUserId) =>
			data.newly_created === true &&
			data.owner_id !== botUserId &&
			(channelIds.length === 0 || channelIds.includes(data.parent_id as string)),
	},
};
