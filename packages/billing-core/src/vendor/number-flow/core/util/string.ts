export const html = String.raw
export const css = String.raw

const HTML_ESCAPES: Record<string, string> = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;'
}

export const escapeHTML = (value: string | number) =>
	String(value).replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]!)
