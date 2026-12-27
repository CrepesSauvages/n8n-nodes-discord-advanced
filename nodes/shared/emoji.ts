/** Accepts the form copied from Discord: `<:name:id>` or `<a:name:id>` becomes `name:id`. */
export function parseEmoji(input: string): string {
	return input.trim().replace(/^<a?:(\w+:\d+)>$/, '$1');
}
