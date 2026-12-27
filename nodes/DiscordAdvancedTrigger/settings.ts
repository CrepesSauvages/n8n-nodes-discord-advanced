import { UserError, type ITriggerFunctions } from 'n8n-workflow';
import { EVENTS } from './events';
import { properties } from './properties';

export type EventName = 'messageCreated' | 'reactionAdded' | 'reactionRemoved' | 'threadCreated';

/** An empty text or list, or a missing pattern, filters nothing. */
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

/** Returns undefined if the syntax is invalid. */
function compile(source: string, flags: string): RegExp | undefined {
	try {
		return new RegExp(source, flags);
	} catch {
		return undefined;
	}
}

/** Accepts `pattern` and `/pattern/flags`, the latter with or without surrounding spaces. */
export function parsePattern(input: string): RegExp | undefined {
	if (input === '') return undefined;
	const [, source = input, flags = ''] = /^\/(.+)\/([dgimsuvy]*)$/s.exec(input.trim()) ?? [];
	// `g` and `y` would keep a position from one message to the next.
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

/** A name would match no event, and a number has already lost some digits of an ID. */
function asId(value: unknown, name: string): string {
	const id = typeof value === 'string' ? value.trim() : '';
	if (!/^\d+$/.test(id)) throw invalid(name, 'it must be a Discord ID, given as text');
	return id;
}

/** An expression can give the channels as text, separated by commas. */
function asChannelIds(value: unknown): string[] {
	const ids = typeof value === 'string' ? value.split(',') : value;
	// Neither text nor list: `asId` rejects it.
	return (Array.isArray(ids) ? ids : [ids]).map((id) => asId(id, 'channelIds'));
}

/** Returns '' for all servers. */
function asGuildId(value: unknown): string {
	// The editor rewrites the default '' on its own when the chosen server leaves the list.
	if (value === '') throw new UserError('Choose a server, or "All Servers"');
	return value === 'all' ? '' : asId(value, 'guildId');
}

/** Every value has a fallback: n8n does not pass a hidden field. */
export function readSettings(this: ITriggerFunctions): TriggerSettings {
	const read = (name: string, fallback: unknown): unknown => this.getNodeParameter(name, fallback);
	/** `undefined` or the string 'false' would open up the trigger silently. */
	const flag = (name: string, fallback: boolean): boolean => {
		const value = read(name, fallback);
		if (typeof value !== 'boolean') throw invalid(name, 'it must be true or false');
		return value;
	};
	const event = read('event', 'messageCreated');
	// Own property: 'toString' is not an event.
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
		// A leftover saved pattern does not filter message content that is not read.
		pattern: readContent ? parsePattern(asText(read('pattern', ''), 'pattern')) : undefined,
		emoji: asText(read('emoji', ''), 'emoji'),
	};
}
