import { PROVIDER_ID_PATTERN } from "@senly/shared";
import * as z from "zod";

export const providerIdSchema = z
	.string()
	.regex(
		PROVIDER_ID_PATTERN,
		"Provider ID must be 2 to 32 uppercase letters, digits or underscores, and must start with a letter",
	);

export const providerIdOpenApi = {
	type: "string" as const,
	pattern: PROVIDER_ID_PATTERN.source,
	minLength: 2,
	maxLength: 32,
	description:
		"ID of a registered payment provider. DARAJA is built in. A plugin can register other IDs.",
};
