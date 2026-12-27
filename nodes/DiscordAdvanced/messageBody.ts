import {
	NodeOperationError,
	UserError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeProperties,
} from 'n8n-workflow';

export type BodyKind = 'create' | 'edit';

export function messageFields(
	resource: string,
	operations: string[],
	kind: BodyKind,
): INodeProperties[] {
	const show = { resource: [resource], operation: operations };
	const embeds: INodeProperties = {
		displayName: 'Embeds',
		name: 'embeds',
		type: 'json',
		default: '',
		placeholder: '[{ "title": "Hello" }]',
		displayOptions: { show: kind === 'edit' ? { ...show, embedsMode: ['replace'] } : show },
		description: 'One embed object or a list of embed objects, as described by the Discord API',
	};
	const embedsMode: INodeProperties = {
		displayName: 'Embeds Mode',
		name: 'embedsMode',
		type: 'options',
		noDataExpression: true,
		options: [
			{ name: 'Keep', value: 'keep' },
			{ name: 'Remove', value: 'remove' },
			{ name: 'Replace', value: 'replace' },
		],
		default: 'keep',
		displayOptions: { show },
	};
	return [
		{
			displayName: 'Text',
			name: 'content',
			type: 'string',
			typeOptions: { rows: 4 },
			default: '',
			displayOptions: { show },
		},
		...(kind === 'edit' ? [embedsMode, embeds] : [embeds]),
		{
			displayName: 'Allowed Mentions',
			name: 'allowedMentions',
			type: 'multiOptions',
			options: [
				{ name: 'Everyone and Here', value: 'everyone' },
				{ name: 'Roles', value: 'roles' },
				{ name: 'Users', value: 'users' },
			],
			default: ['users'],
			displayOptions: { show },
			description: 'Which mentions written in the message are allowed to notify',
		},
	];
}

/** Texte venu d'une expression : jamais de « [object Object] » envoyé à Discord. */
export const toText = (value: unknown, label: string): string => {
	if (value === undefined || value === null) return '';
	if (typeof value === 'object') {
		throw new UserError(`${label} must be text, not an object or a list`);
	}
	const text = String(value);
	return text.trim() ? text : '';
};

export function readText(this: IExecuteFunctions, i: number, name: string, label: string): string {
	return toText(this.getNodeParameter(name, i, ''), label);
}

function parseEmbeds(this: IExecuteFunctions, raw: unknown): IDataObject[] {
	let value = raw;
	if (typeof raw === 'string') {
		try {
			value = JSON.parse(raw);
		} catch {
			throw new NodeOperationError(this.getNode(), 'Embeds must be valid JSON');
		}
	}
	const list: unknown[] = Array.isArray(value) ? value : [value];
	if (!list.every((item) => typeof item === 'object' && item !== null && !Array.isArray(item))) {
		throw new UserError('Embeds must be an object or a list of objects');
	}
	return list as IDataObject[];
}

const isBlank = (value: unknown) =>
	value === undefined || value === null || (typeof value === 'string' && !value.trim());

/** Les embeds à envoyer ; `undefined` : ne pas toucher au champ. */
function readEmbeds(this: IExecuteFunctions, i: number, kind: BodyKind): IDataObject[] | undefined {
	if (kind === 'edit') {
		const mode = this.getNodeParameter('embedsMode', i, 'keep');
		if (mode === 'keep') return undefined;
		if (mode === 'remove') return [];
		const raw = this.getNodeParameter('embeds', i, '');
		if (isBlank(raw)) throw new UserError('Embeds must be valid JSON');
		const list = parseEmbeds.call(this, raw);
		// Une expression vide vaut `[]` : ne pas retirer les embeds sans le dire.
		if (!list.length) {
			throw new UserError('Embeds is empty: choose "Remove" to remove the embeds');
		}
		return list;
	}
	const raw = this.getNodeParameter('embeds', i, '');
	const list = isBlank(raw) ? [] : parseEmbeds.call(this, raw);
	return list.length ? list : undefined;
}

export function readMessageBody(this: IExecuteFunctions, i: number, kind: BodyKind): IDataObject {
	const body: IDataObject = {};
	const content = readText.call(this, i, 'content', 'Text');
	if (content) body.content = content;
	const embeds = readEmbeds.call(this, i, kind);
	if (embeds) body.embeds = embeds;
	if (!Object.keys(body).length) {
		throw new UserError(
			kind === 'edit'
				? 'Choose at least one field to update'
				: 'The message is empty: add some text or an embed',
		);
	}
	const parse = this.getNodeParameter('allowedMentions', i, ['users']) ?? [];
	if (!Array.isArray(parse)) throw new UserError('Allowed Mentions must be a list');
	return { ...body, allowed_mentions: { parse } };
}
