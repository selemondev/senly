import * as z from "zod";

export const publicIdPattern = (prefix: string) =>
	`^${prefix}_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`;

export const publicIdSchema = (prefix: string) =>
	z
		.string()
		.regex(
			new RegExp(publicIdPattern(prefix)),
			`Expected a Senly ID like ${prefix}_<uuid>.`,
		)
		.toLowerCase();

export const prefixedIdSchema = (prefix: string) =>
	z
		.string()
		.regex(
			new RegExp(`^${prefix}_.+$`, "i"),
			`Expected a Senly ID that starts with ${prefix}_.`,
		);
