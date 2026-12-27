import { UserError, type ITriggerFunctions } from 'n8n-workflow';
import { EVENTS } from './events';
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

function invalid(name: string, requirement: string): UserError {
	const field = properties.find((property) => property.name === name)?.displayName;
	return new UserError(`Invalid "${field}" setting: ${requirement}`);
}

function asText(value: unknown, name: string): string {
	if (typeof value !== 'string') throw invalid(name, 'it must be text');
	return value;
}

/** Un nom ne correspondrait à aucun événement, et un nombre a déjà perdu des chiffres d'un ID. */
function asId(value: unknown, name: string): string {
	const id = typeof value === 'string' ? value.trim() : '';
	if (!/^\d+$/.test(id)) throw invalid(name, 'it must be a Discord ID, given as text');
	return id;
}

/** Une expression peut donner les salons en texte, séparés par des virgules. */
function asChannelIds(value: unknown): string[] {
	const ids = typeof value === 'string' ? value.split(',') : value;
	// Ni texte ni liste : `asId` le refuse.
	return (Array.isArray(ids) ? ids : [ids]).map((id) => asId(id, 'channelIds'));
}

/** Rend '' pour tous les serveurs. */
function asGuildId(value: unknown): string {
	// L'éditeur réécrit de lui-même le défaut '' quand le serveur choisi sort de la liste.
	if (value === '') throw new UserError('Choose a server, or "All Servers"');
	return value === 'all' ? '' : asId(value, 'guildId');
}

/** Chaque valeur a un repli : n8n ne transmet pas un champ masqué. */
export function readSettings(this: ITriggerFunctions): TriggerSettings {
	const read = (name: string, fallback: unknown): unknown => this.getNodeParameter(name, fallback);
	/** `undefined` ou le texte 'false' ouvriraient le trigger sans rien dire. */
	const flag = (name: string, fallback: boolean): boolean => {
		const value = read(name, fallback);
		if (typeof value !== 'boolean') throw invalid(name, 'it must be true or false');
		return value;
	};
	const event = read('event', 'messageCreated');
	// Propriété propre : 'toString' n'est pas un événement.
	if (typeof event !== 'string' || !Object.hasOwn(EVENTS, event)) {
		throw new UserError('Unknown event: choose one from the list');
	}
	const readContent = flag('readContent', true);
	return {
		event: event as EventName,
		guildId: asGuildId(read('guildId', '')),
		channelIds: asChannelIds(read('channelIds', [])),
		includeThreads: flag('includeThreads', true),
		ignoreBots: flag('ignoreBots', true),
		includeSystem: flag('includeSystem', false),
		readContent,
		// Un motif resté enregistré ne filtre pas un contenu qui n'est pas lu.
		pattern: readContent ? parsePattern(asText(read('pattern', ''), 'pattern')) : undefined,
		emoji: asText(read('emoji', ''), 'emoji'),
	};
}
