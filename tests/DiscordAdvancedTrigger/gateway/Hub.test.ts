import type { IDataObject } from 'n8n-workflow';
import {
	activate,
	connect,
	connection,
	fakeSubscriber,
	hub,
	onIdle,
	setupHub,
	wait,
} from '../../helpers/hub';

setupHub();

describe('Hub', () => {
	it('should share one connection between two workflows', async () => {
		const [a, b] = [fakeSubscriber('a'), fakeSubscriber('b')];
		await activate(a);
		await activate(b);
		connection.dispatch({ id: '1' });
		await wait(0);
		expect(connect).toHaveBeenCalledTimes(1);
		expect(connection.open).toHaveBeenCalledTimes(1);
		expect(a.deliver.mock.calls).toEqual([[{ id: '1' }]]);
		expect(b.deliver.mock.calls).toEqual([[{ id: '1' }]]);
	});

	it.each([
		{ needsContent: false, intents: 1537 },
		{ needsContent: true, intents: 34305 },
	])('should request intents $intents', async ({ needsContent, intents }) => {
		await activate(fakeSubscriber('a', { needsContent }));
		expect(connect.mock.calls[0][0]).toMatchObject({ token: 'T0KEN', intents });
		expect(connection.reidentify).not.toHaveBeenCalled();
	});

	it('should deliver only the requested event, and only if it passes the filter', async () => {
		const match = vi.fn(async (data: IDataObject, botUserId: string) =>
			data.id === '2' ? { ...data, botUserId } : undefined,
		);
		const a = fakeSubscriber('a', { match });
		await activate(a);
		connection.dispatch({ id: '1' });
		connection.dispatch({ id: '2' });
		connection.dispatch({ id: '3' }, 'THREAD_CREATE');
		await wait(0);
		expect(match).toHaveBeenCalledTimes(2);
		expect(a.deliver.mock.calls).toEqual([[{ id: '2', botUserId: 'bot' }]]);
	});

	it('should add message content afterwards, only once', async () => {
		const a = fakeSubscriber('a');
		await activate(a);
		await activate(fakeSubscriber('b', { needsContent: true }));
		const c = fakeSubscriber('c', { needsContent: true });
		await activate(c);
		connection.dispatch({ id: '1' });
		await wait(0);
		expect(connection.reidentify.mock.calls).toEqual([[34305]]);
		expect(connect).toHaveBeenCalledTimes(1);
		expect(a.deliver).toHaveBeenCalledTimes(1);
		expect(a.fail).not.toHaveBeenCalled();
		expect(c.api.getApplicationFlags).not.toHaveBeenCalled();
	});

	it('should add message content only once for two workflows activated together', async () => {
		await activate(fakeSubscriber('a'));
		const started = ['b', 'c'].map(
			async (key) => await hub.subscribe(fakeSubscriber(key, { needsContent: true })),
		);
		await wait(0);
		connection.becomeReady();
		await expect(Promise.all(started)).resolves.toHaveLength(2);
		expect(connection.reidentify.mock.calls).toEqual([[34305]]);
	});

	it('should keep message content when the last subscriber that reads it leaves', async () => {
		await activate(fakeSubscriber('a'));
		const leave = await activate(fakeSubscriber('b', { needsContent: true }));
		leave();
		await activate(fakeSubscriber('c'));
		expect(connection.reidentify.mock.calls).toEqual([[34305]]);
	});

	it('should wait for the session that has message content, not the previous one', async () => {
		await activate(fakeSubscriber('a'));
		let allow: (flags: number) => void = () => {};
		const api = fakeSubscriber('b').api;
		api.getApplicationFlags = async () => await new Promise((resolve) => (allow = resolve));
		const done = vi.fn();
		const started = hub.subscribe(fakeSubscriber('b', { needsContent: true, api })).then(done);
		await wait(0);
		connection.becomeReady(); // Resume of the old session during the check.
		await wait(0);
		expect(done).not.toHaveBeenCalled();
		allow(1 << 18);
		await wait(0);
		expect(connection.reidentify.mock.calls).toEqual([[34305]]);
		expect(done).not.toHaveBeenCalled();
		connection.becomeReady();
		await started;
		expect(done).toHaveBeenCalledTimes(1);
	});

	it('should close 30 s after the last subscriber leaves', async () => {
		const leaveA = await activate(fakeSubscriber('a'));
		const leaveB = await activate(fakeSubscriber('b'));
		leaveA();
		await wait(60_000);
		leaveB();
		await wait(29_999);
		expect(connection.close).not.toHaveBeenCalled();
		expect(onIdle).not.toHaveBeenCalled();
		await wait(1);
		expect(connection.close).toHaveBeenCalledTimes(1);
		expect(onIdle).toHaveBeenCalledTimes(1);
	});

	it('should keep the connection if a workflow comes back before 30 s', async () => {
		const leave = await activate(fakeSubscriber('a'));
		leave();
		await wait(29_999);
		await activate(fakeSubscriber('a'));
		await wait(60_000);
		expect(connection.close).not.toHaveBeenCalled();
		expect(onIdle).not.toHaveBeenCalled();
		expect(connect).toHaveBeenCalledTimes(1);
	});

	it('should always provide a logger and an API to the connection', async () => {
		const own = () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() });
		const a = fakeSubscriber('a', { logger: own() });
		const b = fakeSubscriber('b', { logger: own() });
		const leaveA = await activate(a);
		const leaveB = await activate(b);
		const { api, logger } = connection.options;
		leaveB();
		expect(api()).toBe(a.api);
		expect(logger()).toBe(a.logger);
		leaveA();
		await wait(29_999);
		expect(api()).toBe(a.api);
		expect(logger()).toBe(a.logger);
	});

	it('should replace a subscriber with the same key', async () => {
		const [old, current] = [fakeSubscriber('a'), fakeSubscriber('a')];
		const leaveOld = await activate(old);
		await activate(current);
		leaveOld(); // n8n may close the old one after having started the new one.
		connection.dispatch({ id: '1' });
		await wait(30_000);
		expect(old.deliver).not.toHaveBeenCalled();
		expect(current.deliver).toHaveBeenCalledTimes(1);
		expect(connection.close).not.toHaveBeenCalled();
	});

	it('should deliver nothing before trigger() ends, then deliver the next event', async () => {
		const a = fakeSubscriber('a');
		const started = hub.subscribe(a);
		await wait(0);
		connection.becomeReady();
		connection.dispatch({ id: '1' });
		await started;
		connection.dispatch({ id: '2' });
		await wait(0); // Runs the `setImmediate`.
		expect(a.deliver).not.toHaveBeenCalled();
		connection.dispatch({ id: '3' });
		await wait(0);
		expect(a.deliver.mock.calls).toEqual([[{ id: '3' }]]);
	});

	it('should dedupe', async () => {
		const [a, b] = [fakeSubscriber('a'), fakeSubscriber('b')];
		await activate(a);
		await activate(b);
		connection.dispatch({ id: '1' });
		connection.dispatch({ id: '1' });
		await wait(0);
		expect(a.deliver).toHaveBeenCalledTimes(1);
		expect(b.deliver).toHaveBeenCalledTimes(1);
	});

	it('should deliver every event that has no dedupe key', async () => {
		const a = fakeSubscriber('a', { dedupeKey: () => undefined });
		await activate(a);
		connection.dispatch({ id: '1' });
		connection.dispatch({ id: '1' });
		await wait(0);
		expect(a.deliver).toHaveBeenCalledTimes(2);
	});

	it('should bound the dedupe memory to 1000 keys', async () => {
		const a = fakeSubscriber('a');
		await activate(a);
		for (let id = 0; id <= 1000; id++) connection.dispatch({ id: String(id) });
		await wait(0);
		a.deliver.mockClear();
		connection.dispatch({ id: '1' });
		connection.dispatch({ id: '0' });
		await wait(0);
		expect(a.deliver.mock.calls).toEqual([[{ id: '0' }]]);
	});

	it('should not confuse a message with the thread opened under it', async () => {
		const message = fakeSubscriber('a');
		const thread = fakeSubscriber('b', { event: 'THREAD_CREATE' });
		await activate(message);
		await activate(thread);
		connection.dispatch({ id: 'x' }, 'MESSAGE_CREATE');
		connection.dispatch({ id: 'x' }, 'THREAD_CREATE');
		await wait(0);
		expect(message.deliver).toHaveBeenCalledTimes(1);
		expect(thread.deliver).toHaveBeenCalledTimes(1);
	});

	it('should remove a manual test after its first delivery', async () => {
		const test = fakeSubscriber('a', { manual: true });
		await activate(test);
		connection.dispatch({ id: '1' });
		connection.dispatch({ id: '2' });
		await wait(0);
		expect(test.deliver.mock.calls).toEqual([[{ id: '1' }]]);
		await wait(600_000);
		expect(test.fail).not.toHaveBeenCalled();
		expect(connection.close).toHaveBeenCalledTimes(1);
	});

	it('should stop a manual test left 10 min without an event', async () => {
		const test = fakeSubscriber('a', { manual: true });
		const published = fakeSubscriber('b');
		await activate(published);
		await activate(test);
		await wait(300_000);
		connection.becomeReady(); // A resume does not extend the test.
		await wait(299_999);
		expect(test.fail).not.toHaveBeenCalled();
		await wait(1);
		expect(test.fail).toHaveBeenCalledTimes(1);
		expect(test.fail.mock.calls[0][0].message).toContain('10 minutes');
		connection.dispatch({ id: '1' });
		await wait(0);
		expect(test.deliver).not.toHaveBeenCalled();
		expect(published.deliver).toHaveBeenCalledTimes(1);
		expect(published.fail).not.toHaveBeenCalled();
	});

	it('should never throw on leave, nor do anything on a second call', async () => {
		const a = fakeSubscriber('a');
		const leave = await activate(a);
		expect(leave()).toBeUndefined();
		await wait(20_000);
		expect(leave()).toBeUndefined();
		await wait(10_000);
		expect(connection.close).toHaveBeenCalledTimes(1);
		leave();
		await wait(30_000);
		expect(connection.close).toHaveBeenCalledTimes(1);
		expect(onIdle).toHaveBeenCalledTimes(1);
		expect(a.fail).not.toHaveBeenCalled();
		await activate(a);
		expect(connect).toHaveBeenCalledTimes(2);
	});

	it('should deliver nothing more after leave, even if the filter has not finished', async () => {
		let accept: (output: IDataObject) => void = () => {};
		const match = async () => await new Promise<IDataObject>((resolve) => (accept = resolve));
		const a = fakeSubscriber('a', { match });
		const leave = await activate(a);
		connection.dispatch({ id: '1' });
		leave();
		accept({ id: '1' });
		await wait(0);
		expect(a.deliver).not.toHaveBeenCalled();
	});
});
