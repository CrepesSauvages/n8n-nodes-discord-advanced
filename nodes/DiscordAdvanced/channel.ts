import type { IDisplayOptions, IExecuteFunctions, INodeProperties } from 'n8n-workflow';

export const channelField = (
	displayName: string,
	searchListMethod: string,
	displayOptions: IDisplayOptions,
): INodeProperties => ({
	displayName,
	name: 'channelId',
	type: 'resourceLocator',
	default: { mode: 'list', value: '' },
	required: true,
	displayOptions,
	modes: [
		{
			displayName: 'From List',
			name: 'list',
			type: 'list',
			typeOptions: { searchListMethod, searchable: true },
		},
		{ displayName: 'By ID', name: 'id', type: 'string', placeholder: '1234567890123456789' },
	],
});

/** `extractValue`: without it n8n returns the resourceLocator object. */
export function readChannelId(this: IExecuteFunctions, i: number): unknown {
	return this.getNodeParameter('channelId', i, '', { extractValue: true });
}
