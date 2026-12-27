import { UserError } from 'n8n-workflow';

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
