import * as z from "zod";

/**
 * The console's URL is a seed, not its state.
 *
 * The draft lives in localStorage — a `?sql=` that tracked every keystroke
 * would push a history entry per character and outgrow the address bar on
 * the first interesting query. `?sql=` appears only when the reader presses
 * Copy link, and the page strips it on arrival after adopting it, so a
 * reload shows what they have since typed rather than resurrecting the
 * link.
 *
 * 1500 characters sits inside the ~2000 every browser, chat client and issue
 * tracker handles without truncating. Past that, Copy link copies the SQL
 * itself and says so; a silently clipped query is worse than no link.
 */
export const SHARE_SQL_MAX_CHARS = 1_500;

export const consoleSearchSchema = z.object({
	// Self-healing like every other search schema here: a hand-edited or
	// truncated link lands on the console with the local draft, never on an
	// error boundary.
	sql: z.string().min(1).max(SHARE_SQL_MAX_CHARS).optional().catch(undefined),
});

export type ConsoleSearch = z.infer<typeof consoleSearchSchema>;

export const shareableSearch = (sql: string): ConsoleSearch =>
	sql.trim() === "" || sql.length > SHARE_SQL_MAX_CHARS
		? { sql: undefined }
		: { sql };
