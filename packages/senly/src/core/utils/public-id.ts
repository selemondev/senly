/**
 * Refactor notes:
 * - Collapsed repeated prefixed-ID regex/message construction into tiny helpers.
 * - Kept validation behavior and error messages unchanged.
 */
import * as z from "zod";

const prefixedIdMessage = (prefix: string) =>
	`Expected a Senly ID with prefix '${prefix}_'`;
const prefixedIdRegex = (pattern: string) => new RegExp(pattern, "i");

export const publicIdSchema = (prefix: string) =>
	z
		.string()
		.regex(
			prefixedIdRegex(
				`^${prefix}_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`,
			),
			prefixedIdMessage(prefix),
		);

export const prefixedIdSchema = (prefix: string) =>
	z
		.string()
		.regex(prefixedIdRegex(`^${prefix}_.+$`), prefixedIdMessage(prefix));
