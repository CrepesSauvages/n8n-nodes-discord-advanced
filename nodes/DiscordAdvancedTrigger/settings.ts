import { UserError, type ITriggerFunctions } from 'n8n-workflow';
import { properties } from './properties';

export type EventName = 'messageCreated' | 'reactionAdded' | 'reactionRemoved' | 'threadCreated';

/** Un texte ou une liste vide, ou un motif absent, ne filtre rien. */
export interface TriggerSettings {
	event: EventName;
	guildId: string;
	channelIds: string[];
	includeThreads: boolean;
	ignoreBots: boolean;
	includeSystem: boolean;
	readContent: boolean;
	pattern?: RegExp;
	emoji: string;
}

/** Rend undefined si la syntaxe est invalide. */
function compile(source: string, flags: string): RegExp | undefined {
	try {
		return new RegExp(source, flags);
	} catch {
		return undefined;
	}
}

/** Accepte `motif` et `/motif/options`, cette seconde forme avec ou sans espaces autour. */
export function parsePattern(input: string): RegExp | undefined {
	if (input === '') return undefined;
	const [, source = input, flags = ''] = /^\/(.+)\/([dgimsuvy]*)$/s.exec(input.trim()) ?? [];
	// `g` et `y` retiendraient une position d'un message à l'autre.
	const pattern = compile(source, flags.replace(/[gy]/g, ''));
	if (!pattern) throw new UserError('Invalid message pattern');
	return pattern;
}

/** Un nombre a déjà perdu des chiffres d'un ID Discord. */
function invalid(name: string): UserError {
	const field = properties.find((property) => property.name === name)?.displayName;
	return new UserError(
		`Invalid "${field}" setting: it must be text, not a number or an empty value`,
	);
}

function asText(value: unknown, name: string): string {
	if (typeof value !== 'string') throw invalid(name);
	return value;
}

/** Vide, il ouvrirait le trigger à tous les serveurs ou salons. */
function asId(value: unknown, name: string): string {
	const id = asText(value, name).trim();
	if (id === '') throw invalid(name);
	return id;
}

/** Chaque valeur a un repli : n8n ne transmet pas un champ masqué. */
export function readSettings(this: ITriggerFunctions): TriggerSettings {
	const read = <T>(name: string, fallback: T) => this.getNodeParameter(name, fallback) as T;
	const guildId = read<unknown>('guildId', '');
	const channels = read<unknown>('channelIds', []);
	const readContent = read('readContent', true);
	return {
		event: read<EventName>('event', 'messageCreated'),
		guildId: guildId === '' ? '' : asId(guildId, 'guildId'),
		// Une expression peut donner les salons en texte, séparés par des virgules.
		channelIds: (Array.isArray(channels)
			? channels
			: asText(channels, 'channelIds').split(',')
		).map((id) => asId(id, 'channelIds')),
		includeThreads: read('includeThreads', true),
		ignoreBots: read('ignoreBots', true),
		includeSystem: read('includeSystem', false),
		readContent,
		// Un motif resté enregistré ne filtre pas un contenu qui n'est pas lu.
		pattern: readContent ? parsePattern(asText(read('pattern', ''), 'pattern')) : undefined,
		emoji: asText(read('emoji', ''), 'emoji'),
	};
}
