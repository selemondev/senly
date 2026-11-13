export const LIKE_ESCAPE_CHARACTER = "!";

export const likeLiteral = (value: unknown): string =>
	String(value).replaceAll(/[!%_]/g, "!$&");
