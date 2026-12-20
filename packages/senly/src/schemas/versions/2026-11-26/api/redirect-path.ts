import * as z from "zod";

export const redirectPathSchema = z
	.string()
	.min(1)
	.regex(
		// oxlint-disable-next-line no-control-regex
		/^\/(?:[^/\\\x00-\x1f\x7f-\x9f][^\\\x00-\x1f\x7f-\x9f]*)?$/,
		"Expected an app-relative path starting with '/'",
	);
