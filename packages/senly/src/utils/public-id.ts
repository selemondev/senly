import * as z from "zod";

const prefixedIdMessage = (prefix: string) =>
	`Expected a Senly ID with prefix '${prefix}_'`;

/** The prefix stays case-sensitive: `stripPrefix` strips only the lowercase prefixes in `PREFIXES`. */
export const publicIdPattern = (prefix: string) =>
	`^${prefix}_[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`;

export const publicIdSchema = (prefix: string) =>
	z
		.string()
		.regex(new RegExp(publicIdPattern(prefix)), prefixedIdMessage(prefix));

export const prefixedIdSchema = (prefix: string) =>
	z
		.string()
		.regex(new RegExp(`^${prefix}_.+$`, "i"), prefixedIdMessage(prefix));
