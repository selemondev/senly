import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * The connector's append-only record of every rpc it answered: which lane,
 * which op, which actor, what came back. Newline-delimited json, because an
 * audit trail's whole job is to be readable in order with `tail` and `grep`,
 * and because `appendFile` is append-only by construction — no entry is ever
 * rewritten in place.
 *
 * The journal is evidence, not a dependency. Every failure mode here ends in
 * "keep serving the request".
 */

/** Rotate once past this; a checkout holds at most two generations. */
export const JOURNAL_MAX_BYTES = 8 * 1024 * 1024;

export type RpcLane =
	| "handshake"
	| "domain"
	| "database"
	| "reference"
	| "system";

export type RpcJournalEntry = {
	/** ISO 8601, stamped when the response finished. */
	at: string;
	lane: RpcLane;
	/** Dotted op name, e.g. `customers.create`; `unknown` for an unmatched path. */
	op: string;
	actor: string;
	outcome: "ok" | "error";
	status: number;
	method: string;
	/** `url.pathname` only — a query string can carry a token. */
	path: string;
	/**
	 * Write statements a confirmed console run carried. Absent rather than
	 * zero on a read, so the line a reader parsed before writes existed
	 * parses unchanged — a count is recorded only when there is one.
	 */
	writeCount?: number;
	/**
	 * Writes the instance had already kept when a confirmed run died
	 * mid-document — the delivered-error and abandoned paths. Never
	 * beside `writeCount`: a run that completed journals the whole
	 * count, and one that died journals how far it got.
	 */
	applied?: number;
	/**
	 * Milliseconds a system stream stayed open. Absent unless this line is a
	 * stream.
	 */
	streamMs?: number;
	/** Frames a system stream delivered — counts only, never frame text. */
	events?: number;
};

export type RpcJournal = {
	/** Fire-and-forget: never throws, never rejects, never blocks a response. */
	record(entry: RpcJournalEntry): void;
	/** Settle the pending appends. Called on connector shutdown and in tests. */
	flush(): Promise<void>;
};

export const journalPath = (root: string): string =>
	join(root, ".senly", "studio", "rpc-audit.jsonl");

export const createRpcJournal = (options: {
	root: string;
	maxBytes?: number;
	onError?: (error: unknown) => void;
}): RpcJournal => {
	const path = journalPath(options.root);
	const maxBytes = options.maxBytes ?? JOURNAL_MAX_BYTES;
	const report =
		options.onError ??
		((error: unknown) => {
			console.warn(
				`studio rpc journal: ${error instanceof Error ? error.message : String(error)}`,
			);
		});

	// Measured once from disk, then tracked in memory: the size check must not
	// cost a stat per request.
	let bytes: number | null = null;
	// Appends are serialized through one chain, so two concurrent requests
	// cannot interleave halves of a line.
	let chain: Promise<void> = Promise.resolve();
	let reported = false;

	const append = async (line: string): Promise<void> => {
		if (bytes === null) {
			await mkdir(dirname(path), { recursive: true });
			bytes = await stat(path).then(
				(info) => info.size,
				() => 0,
			);
		}
		const width = Buffer.byteLength(line);
		if (bytes > 0 && bytes + width > maxBytes) {
			// Rotation is a move, never a rewrite: the previous generation
			// keeps every byte it had, under `.1`.
			await rename(path, `${path}.1`);
			bytes = 0;
		}
		await appendFile(path, line);
		bytes += width;
	};

	return {
		record: (entry) => {
			const line = `${JSON.stringify(entry)}\n`;
			chain = chain
				.then(() => append(line))
				.catch((error: unknown) => {
					// A read-only checkout or a full disk must not take the
					// connector down with it, and one broken write must not
					// turn into a log-spam loop: report once per run, then
					// stay quiet and keep trying.
					bytes = null;
					if (reported) return;
					reported = true;
					report(error);
				});
		},
		flush: () => chain,
	};
};
