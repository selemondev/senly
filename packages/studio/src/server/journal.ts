import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

// Newline-delimited json so the audit trail reads in order with `tail` and `grep`.
// The journal is evidence, not a dependency: every failure keeps serving the request.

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
	/** Pathname only, because a query string can carry a token. */
	path: string;
	/** Write statements a confirmed console run carried; absent, not zero, when there were none. */
	writeCount?: number;
	/** Writes already kept when a confirmed run died mid-document; never set beside `writeCount`. */
	applied?: number;
	/** Milliseconds a system stream stayed open; set only on stream lines. */
	streamMs?: number;
	/** Frames a system stream delivered; counts only, never frame text. */
	events?: number;
};

export type RpcJournal = {
	/** Fire-and-forget: never throws, never rejects, never blocks a response. */
	record(entry: RpcJournalEntry): void;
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

	// Stat once, then track in memory, so the size check costs no stat per request.
	let bytes: number | null = null;
	// One chain serializes appends, so concurrent requests cannot interleave halves of a line.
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
			// Rotate by rename, so the previous generation keeps every byte under `.1`.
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
					// A read-only checkout or full disk must not crash the connector or spam the log: report once, keep trying.
					bytes = null;
					if (reported) return;
					reported = true;
					report(error);
				});
		},
		flush: () => chain,
	};
};
