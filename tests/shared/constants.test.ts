import { version } from '../../package.json';
import { FATAL_CLOSE_CODES, Intent, USER_AGENT } from '../../nodes/shared/constants';

it('should announce the repository and the version in the User-Agent', () => {
	expect(USER_AGENT).toBe(
		`DiscordBot (https://github.com/CrepesSauvages/n8n-nodes-discord-advanced, ${version})`,
	);
});
it('should match the values used by Discord', () => {
	expect(Intent).toEqual({
		GUILDS: 1,
		GUILD_MESSAGES: 512,
		GUILD_MESSAGE_REACTIONS: 1024,
		MESSAGE_CONTENT: 32768,
	});
	expect(FATAL_CLOSE_CODES).toEqual([4004, 4010, 4011, 4012, 4013, 4014]);
});
