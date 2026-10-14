import * as z from "zod";

export const SHARE_SQL_MAX_CHARS = 1_500;

export const consoleSearchSchema = z.object({
	sql: z.string().min(1).max(SHARE_SQL_MAX_CHARS).optional().catch(undefined),
});

export type ConsoleSearch = z.infer<typeof consoleSearchSchema>;

export const shareableSearch = (sql: string): ConsoleSearch =>
	sql.trim() === "" || sql.length > SHARE_SQL_MAX_CHARS
		? { sql: undefined }
		: { sql };
