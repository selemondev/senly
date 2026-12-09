import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname, join } from "node:path";

export const JOURNAL_MAX_BYTES = 8 * 1024 * 1024;

export type RpcLane =
	| "handshake"
	| "domain"
	| "database"
	| "reference"
	| "system"
	| "jobs";

export type RpcJournalEntry = {
	at: string;
	lane: RpcLane;
	op: string;
	actor: string;
	outcome: "ok" | "error";
	status: number;
	method: string;
	path: string;
	writeCount?: number;
	applied?: number;
	streamMs?: number;
	events?: number;
};

export type RpcJournal = {
	record(entry: RpcJournalEntry): void;
	flush(): Promise<void>;
};

export const journalPath = (root: string): string =>
	join(root, ".senly", "studio", "rpc-audit.jsonl");

export const createRpcJournal = (options: {
	root: string;
	maxBytes?: number;
	onError?: (cause: unknown) => void;
}): RpcJournal => {
	const path = journalPath(options.root);
	const maxBytes = options.maxBytes ?? JOURNAL_MAX_BYTES;
	const report =
		options.onError ??
		((cause: unknown) => {
			console.warn(
				`studio rpc journal: ${cause instanceof Error ? cause.message : String(cause)}`,
			);
		});

	let bytes: number | null = null;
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
				.catch((cause: unknown) => {
					bytes = null;
					if (reported) return;
					reported = true;
					report(cause);
				});
		},
		flush: () => chain,
	};
};
