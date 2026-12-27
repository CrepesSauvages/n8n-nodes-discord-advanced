import { thread } from '../../../nodes/DiscordAdvanced/resources/thread';
import { channel, fakeExecute } from '../../helpers/contexts';

const API = 'https://discord.com/api/v10';
const ok = (body: unknown = { id: '9' }) => ({ statusCode: 200, body });

async function run(operation: string, params: Record<string, unknown>, body?: unknown) {
	const { context, calls } = fakeExecute({
		items: [{ channelId: channel('c'), ...params }],
		responses: [ok(body)],
	});
	const result = await thread.operations[operation].call(context, 0);
	return { result, calls };
}

const rejected = async (operation: string, params: Record<string, unknown>) => {
	const { context, calls } = fakeExecute({ items: [{ channelId: channel('c'), ...params }] });
	const error = (await thread.operations[operation].call(context, 0).catch((e) => e)) as Error;
	expect(calls).toHaveLength(0);
	return error.message;
};

describe('thread.create', () => {
	it('should open a thread under a message, without a type', async () => {
		const { result, calls } = await run('create', { name: 'HOME-42', messageId: 'm' });
		expect(result).toEqual({ id: '9' });
		expect(calls[0]).toMatchObject({
			method: 'POST',
			url: `${API}/channels/c/messages/m/threads`,
		});
		expect(calls[0].body).toEqual({ name: 'HOME-42' });
	});

	it('should send the chosen duration as a number', async () => {
		const { calls } = await run('create', { name: 'n', messageId: 'm', autoArchive: '1440' });
		expect(calls[0].body).toEqual({ name: 'n', auto_archive_duration: 1440 });
	});

	it.each([
		[undefined, 11],
		['public', 11],
		['private', 12],
	])('should open a standalone thread (%s → type %i)', async (threadType, type) => {
		const params = threadType ? { threadType } : {};
		const { calls } = await run('create', { name: 'n', startFrom: 'channel', ...params });
		expect(calls[0]).toMatchObject({ method: 'POST', url: `${API}/channels/c/threads` });
		expect(calls[0].body).toEqual({ name: 'n', type });
	});

	it.each(['Private', null, undefined, 12])(
		'should not open a thread with type "%s"',
		async (threadType) => {
			expect(await rejected('create', { name: 'n', startFrom: 'channel', threadType })).toBe(
				'Thread Type must be public or private',
			);
		},
	);

	it.each(['', undefined])(
		'should never open a standalone thread with message ID "%s"',
		async (messageId) => {
			expect(await rejected('create', { name: 'n', startFrom: 'message', messageId })).toBe(
				'Invalid ID: it cannot be empty, "." or ".."',
			);
		},
	);

	it.each(['', ' ', undefined])('should ask for a name ("%s")', async (name) => {
		expect(await rejected('create', { name, messageId: 'm' })).toBe('Enter a thread name');
	});

	it('should reject an unknown duration', async () => {
		expect(await rejected('create', { name: 'n', messageId: 'm', autoArchive: 30 })).toBe(
			'Auto-Archive After must be 60, 1440, 4320 or 10080',
		);
	});
});

describe('thread.createForumPost', () => {
	it('should create a post with its mentions inside "message"', async () => {
		const { calls } = await run('createForumPost', {
			name: 'n',
			content: 'x',
			appliedTags: '1, 2,',
			autoArchive: 60,
		});
		expect(calls[0]).toMatchObject({ method: 'POST', url: `${API}/channels/c/threads` });
		expect(calls[0].body).toEqual({
			name: 'n',
			auto_archive_duration: 60,
			applied_tags: ['1', '2'],
			message: { content: 'x', allowed_mentions: { parse: ['users'] } },
		});
	});

	it.each([
		[['1', '2'], ['1', '2']],
		[7, ['7']],
	])('should accept the tags %o', async (appliedTags, expected) => {
		const { calls } = await run('createForumPost', { name: 'n', content: 'x', appliedTags });
		expect(calls[0].body).toMatchObject({ applied_tags: expected });
	});

	it.each(['', ' , ', [], undefined])('should not send tags for %o', async (tags) => {
		const { calls } = await run('createForumPost', {
			name: 'n',
			content: 'x',
			appliedTags: tags,
		});
		expect(calls[0].body).not.toHaveProperty('applied_tags');
	});

	it('should reject a rounded tag', async () => {
		const appliedTags = [Number('1234567890123456789')];
		expect(await rejected('createForumPost', { name: 'n', content: 'x', appliedTags })).toBe(
			'Invalid ID: pass it as text, not as a number',
		);
	});

	it('should reject a post without a message', async () => {
		expect(await rejected('createForumPost', { name: 'n' })).toBe(
			'The message is empty: add some text or an embed',
		);
	});
});

describe('thread.update', () => {
	const update = async (updateFields: Record<string, unknown>) => {
		const { calls } = await run('update', { threadId: 'thread', updateFields });
		expect(calls[0]).toMatchObject({ method: 'PATCH', url: `${API}/channels/thread` });
		return calls[0].body;
	};

	it('should archive without touching the name', async () => {
		expect(await update({ archived: true })).toEqual({ archived: true });
	});

	it('should lock and archive together', async () => {
		expect(await update({ archived: true, locked: true })).toEqual({
			archived: true,
			locked: true,
		});
	});

	it('should send false values, the name and the duration', async () => {
		const fields = { name: 'n', archived: false, locked: false, autoArchive: '10080' };
		expect(await update(fields)).toEqual({
			name: 'n',
			archived: false,
			locked: false,
			auto_archive_duration: 10080,
		});
	});

	it.each([{}, { updateFields: {} }])('should reject an empty edit (%o)', async (p) => {
		expect(await rejected('update', { threadId: 'thread', ...p })).toBe(
			'Choose at least one field to update',
		);
	});

	it.each([null, 'abc'])('should reject fields equal to %o', async (updateFields) => {
		expect(await rejected('update', { threadId: 'thread', updateFields })).toBe(
			'Update Fields must be an object',
		);
	});

	it.each([
		['name', '', 'Enter a thread name'],
		['name', undefined, 'Enter a thread name'],
		['name', {}, 'Name must be text, not an object or a list'],
		['archived', undefined, 'Archived must be true or false'],
		['archived', 'true', 'Archived must be true or false'],
		['locked', null, 'Locked must be true or false'],
		['autoArchive', '', 'Auto-Archive After must be 60, 1440, 4320 or 10080'],
		['autoArchive', undefined, 'Auto-Archive After must be 60, 1440, 4320 or 10080'],
	])('should reject field %s set to %o', async (field, value, error) => {
		const updateFields = { locked: true, [field]: value };
		expect(await rejected('update', { threadId: 'thread', updateFields })).toBe(error);
	});
});

describe('thread.listActive', () => {
	const threads = [
		{ id: '1', parent_id: 'a' },
		{ id: '2', parent_id: 'b' },
	];
	const list = (params: Record<string, unknown>, found = threads) =>
		run('listActive', { guildId: 'g', ...params }, { threads: found, members: [] });

	it.each([{}, { parentChannelId: '' }])('should list all threads (%o)', async (params) => {
		const { result, calls } = await list(params);
		expect(calls[0]).toMatchObject({ method: 'GET', url: `${API}/guilds/g/threads/active` });
		expect(result).toEqual(threads);
	});

	it('should filter on the parent channel', async () => {
		expect((await list({ parentChannelId: 'b' })).result).toEqual([threads[1]]);
	});

	it('should return no item when there is no thread', async () => {
		expect((await list({}, [])).result).toEqual([]);
	});

	it.each([undefined, null, 5])('should reject a channel equal to %o', async (parentChannelId) => {
		expect(await rejected('listActive', { guildId: 'g', parentChannelId })).toBe(
			'Channel must be text: leave it empty to list the threads of every channel',
		);
	});
});
