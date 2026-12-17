type SearchField = { field: string; value: string };

type ParsedSearch = {
	fields: SearchField[];
	text: string;
};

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

export const withoutSearchField = (input: string, index: number): string => {
	const parsed = parseSearchQuery(input);
	return formatSearchQuery({
		fields: parsed.fields.filter((_, at) => at !== index),
		text: parsed.text,
	});
};
