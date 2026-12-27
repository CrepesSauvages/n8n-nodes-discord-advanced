import type { HubApi } from '../../nodes/DiscordAdvancedTrigger/gateway/hubApi';
import { ParentChannels } from '../../nodes/DiscordAdvancedTrigger/parents';
import { fakeHubApi } from '../helpers/contexts';

const getChannel = vi.fn<HubApi['getChannel']>();
const api = fakeHubApi({ getChannel });
let parents: ParentChannels;

beforeEach(() => {
	getChannel.mockReset().mockImplementation(async (id) => ({ id, type: 11, parent_id: 'c' }));
	parents = new ParentChannels();
});

describe('ParentChannels', () => {
	it.each([10, 11, 12])('should return the parent of a thread of type %i', async (type) => {
		getChannel.mockResolvedValue({ id: 'thread', type, parent_id: 'c' });
		await expect(parents.parentOf('thread', api)).resolves.toBe('c');
	});

	it.each([0, 5, 13, 15])(
		'should not mistake a category for a parent channel (type %i)',
		async (type) => {
			getChannel.mockResolvedValue({ id: 'c', type, parent_id: 'cat' });
			await expect(parents.parentOf('c', api)).resolves.toBeUndefined();
		},
	);

	it('should return undefined for a thread without a parent', async () => {
		getChannel.mockResolvedValue({ id: 'thread', type: 11, parent_id: null });
		await expect(parents.parentOf('thread', api)).resolves.toBeUndefined();
	});

	it.each([11, 0])('should look up a channel of type %i only once', async (type) => {
		getChannel.mockResolvedValue({ id: 'x', type, parent_id: 'c' });
		const first = await parents.parentOf('x', api);
		await expect(parents.parentOf('x', api)).resolves.toBe(first);
		expect(getChannel.mock.calls).toEqual([['x']]);
	});

	it('should share a lookup in progress', async () => {
		const both = Promise.all([parents.parentOf('thread', api), parents.parentOf('thread', api)]);
		await expect(both).resolves.toEqual(['c', 'c']);
		expect(getChannel).toHaveBeenCalledTimes(1);
	});

	it('should forget the oldest beyond 5000 channels', async () => {
		for (let i = 0; i < 5000; i++) await parents.parentOf(`${i}`, api);
		await parents.parentOf('0', api);
		expect(getChannel).toHaveBeenCalledTimes(5000);

		await parents.parentOf('5000', api);
		await parents.parentOf('1', api);
		expect(getChannel).toHaveBeenCalledTimes(5001);
		await parents.parentOf('0', api);
		expect(getChannel).toHaveBeenCalledTimes(5002);
	});

	it('should not keep a failure in memory', async () => {
		getChannel.mockRejectedValueOnce(new Error('outage'));
		await expect(parents.parentOf('thread', api)).rejects.toThrow('outage');
		await expect(parents.parentOf('thread', api)).resolves.toBe('c');
	});
});
