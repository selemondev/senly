// Adapted from Workbench (github.com/pontusab/workbench), MIT © 2026 Pontus Abrahamsson.

/** One `field:value` token; the lane matches it against a payload field of that name at any depth. */
type SearchField = { field: string; value: string };

type ParsedSearch = {
	fields: SearchField[];
	/** Everything that is not a field token, whitespace collapsed. */
	text: string;
};

// A field name is a word, optionally dotted; a value is quoted or runs to the next whitespace.
const TOKEN = /(?<![^\s])([A-Za-z_][\w.]*):(?:"([^"]*)"|([^\s"]\S*))/g;

export const parseSearchQuery = (input: string): ParsedSearch => {
	const fields: SearchField[] = [];
	const text = input.replace(
		TOKEN,
		(_match, field: string, quoted?: string, bare?: string) => {
			fields.push({ field, value: quoted ?? bare ?? "" });
			return " ";
		},
	);
	return { fields, text: text.trim().replace(/\s+/g, " ") };
};

/** Quotes a value that holds whitespace or would read back differently; a `"` cannot be quoted, so it is dropped there. */
export const formatSearchField = ({ field, value }: SearchField): string => {
	if (value !== "" && !/\s/.test(value) && !value.startsWith('"')) {
		return `${field}:${value}`;
	}
	return `${field}:"${value.replaceAll('"', "")}"`;
};

export const formatSearchQuery = ({ fields, text }: ParsedSearch): string =>
	[...fields.map(formatSearchField), text.trim().replace(/\s+/g, " ")]
		.filter((part) => part !== "")
		.join(" ");

/** The query without the field token at `index`, keeping every other token and the free text. */
export const withoutSearchField = (input: string, index: number): string => {
	const parsed = parseSearchQuery(input);
	return formatSearchQuery({
		fields: parsed.fields.filter((_, at) => at !== index),
		text: parsed.text,
	});
};
