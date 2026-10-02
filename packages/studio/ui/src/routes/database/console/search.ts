import * as z from "zod";

/**
 * `?sql=` is a seed set only by Copy link, so typing never pushes history entries.
 * 1500 chars stays under the ~2000 that browsers and chat tools keep without truncating.
 */
export const SHARE_SQL_MAX_CHARS = 1_500;

export const consoleSearchSchema = z.object({
	// Falls back to the local draft, so a broken link never hits an error boundary.
	sql: z.string().min(1).max(SHARE_SQL_MAX_CHARS).optional().catch(undefined),
});

export type ConsoleSearch = z.infer<typeof consoleSearchSchema>;

export const shareableSearch = (sql: string): ConsoleSearch =>
	sql.trim() === "" || sql.length > SHARE_SQL_MAX_CHARS
		? { sql: undefined }
		: { sql };
