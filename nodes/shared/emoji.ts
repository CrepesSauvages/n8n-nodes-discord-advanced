/** Accepte la forme copiée depuis Discord : `<:nom:id>` ou `<a:nom:id>` devient `nom:id`. */
export function parseEmoji(input: string): string {
	return input.trim().replace(/^<a?:(\w+:\d+)>$/, '$1');
}
