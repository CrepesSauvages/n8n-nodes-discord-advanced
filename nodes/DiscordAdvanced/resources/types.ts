import type { IDataObject, IExecuteFunctions, INodeProperties } from 'n8n-workflow';

export type Operation = (
	this: IExecuteFunctions,
	i: number,
) => Promise<IDataObject | IDataObject[]>;

export interface Resource {
	name: string;
	properties: INodeProperties[];
	operations: Record<string, Operation>;
}
