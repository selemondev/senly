import { createHash, randomUUID } from "node:crypto";

import { cellCost, elapsedSince, encodeCell } from "./cells";
import {
	QUERY_BYTES_MAX,
	QUERY_ROWS_MAX,
	QUERY_RUN_TIMEOUT_MS,
	QUERY_STATEMENTS_MAX,
	QUERY_TIMEOUT_MS_DEFAULT,
	QUERY_TIMEOUT_MS_MAX,
} from "./contract";
import type {
	CellValue,
	DatabaseDialect,
	ExplainNode,
	QueryRequest,
	QueryResult,
	StatementKind,
	StatementLocation,
	StatementResult,
	WritePreview,
	WritePreviewStatement,
} from "./contract";
import { opsFor } from "./dialects";
import type { DialectOps } from "./dialects";
import { StudioDatabaseError, toDatabaseError } from "./errors";
import { inheritedTransaction } from "./executor";
import type { SqlExecutor, SqlStatement, SqlStatementResult } from "./executor";
import { ExplainNotAPlanError, parseExplainJson } from "./explain";
import { scannerFor } from "./sql-scan";
import type {
	DmlInfo,
	SplitStatement,
	SqlScanner,
	StatementClass,
} from "./sql-scan";

export type { DmlInfo, SplitStatement, StatementClass } from "./sql-scan";

export const splitStatements = (
	sql: string,
	dialect: DatabaseDialect = "postgres",
): SplitStatement[] => scannerFor(dialect).splitStatements(sql);

export const classifyStatement = (
	sql: string,
	dialect: DatabaseDialect = "postgres",
): StatementClass => scannerFor(dialect).classifyStatement(sql);

export const leadingKeyword = (
	sql: string,
	dialect: DatabaseDialect = "postgres",
): string => scannerFor(dialect).leadingKeyword(sql);

export const dmlInfo = (
	sql: string,
	dialect: DatabaseDialect = "postgres",
): DmlInfo | null => scannerFor(dialect).dmlInfo(sql);

type ByteLedger = {
	take(cost: number): boolean;
};

const byteLedger = (budget: number): ByteLedger => {
	let left = budget;
	return {
		take: (cost) => {
			if (cost > left) return false;
			left -= cost;
			return true;
		},
	};
};

const columnsOf = (result: SqlStatementResult): string[] =>
	result.fields.map((field) => field.name);

const TYPE_NAMES: Record<number, string> = {
	1082: "date",
	1114: "timestamp",
	1184: "timestamptz",
};

const columnTypesOf = (result: SqlStatementResult): (string | null)[] =>
	result.fields.map((field, index) => {
		if (field.dataTypeID !== undefined) {
			const named = TYPE_NAMES[field.dataTypeID];
			if (named !== undefined) return named;
		}
		let seen = false;
		for (const row of result.rows) {
			const value = row[index];
			if (value === null || value === undefined) continue;
			if (!(value instanceof Date)) return null;
			seen = true;
		}
		return seen ? "timestamp" : null;
	});

const encodeRow = (row: readonly unknown[]): CellValue[] =>
	row.map((value) => encodeCell(value));

const locate = (split: SplitStatement, index: number): StatementLocation => ({
	index,
	startLine: split.startLine,
	endLine: split.endLine,
});

type EncodedPage = {
	rows: CellValue[][];
	truncatedBy: "rows" | "bytes" | undefined;
};

const encodePage = (
	rows: readonly (readonly unknown[])[],
	ledger: ByteLedger,
	limit: number,
): EncodedPage => {
	const capped = rows.length > limit;
	const last = capped ? limit : rows.length;
	const kept: CellValue[][] = [];
	for (let index = 0; index < last; index += 1) {
		const row = rows[index];
		if (row === undefined) break;
		let cost = 2;
		for (const value of row) cost += cellCost(value) + 1;
		if (!ledger.take(cost)) return { rows: kept, truncatedBy: "bytes" };
		kept.push(encodeRow(row));
	}
	return { rows: kept, truncatedBy: capped ? "rows" : undefined };
};

const rowsResult = async (input: {
	statement: SqlStatement;
	ops: DialectOps;
	split: SplitStatement;
	index: number;
	rowLimit: number;
	ledger: ByteLedger;
	started: number;
}): Promise<StatementResult> => {
	const page = await input.ops.readRows(input.statement, {
		sql: input.split.sql,
		rowLimit: input.rowLimit,
	});
	const columns = columnsOf(page);
	const encoded = encodePage(page.rows, input.ledger, input.rowLimit);
	return {
		...locate(input.split, input.index),
		sql: input.split.sql,
		kind: "rows",
		columns,
		columnTypes: columnTypesOf(page),
		rows: encoded.rows,
		rowCount: encoded.rows.length,
		truncated: encoded.truncatedBy !== undefined,
		truncatedBy: encoded.truncatedBy,
		tookMs: elapsedSince(input.started),
	};
};

const explainResult = async (input: {
	statement: SqlStatement;
	split: SplitStatement;
	index: number;
	ledger: ByteLedger;
	started: number;
}): Promise<StatementResult> => {
	const result = await input.statement(input.split.sql, []);
	const columns = columnsOf(result);
	const payload =
		result.rows.length === 1 && columns.length > 0
			? result.rows[0]?.[0]
			: undefined;
	const at = locate(input.split, input.index);
	if (payload !== undefined && !input.ledger.take(cellCost(payload))) {
		throw new StudioDatabaseError(
			"query_failed",
			`the plan does not fit what is left of the run's ${QUERY_BYTES_MAX} byte budget.`,
			at,
		);
	}
	let nodes: ExplainNode[];
	try {
		nodes = parseExplainJson(payload);
	} catch (cause) {
		if (!(cause instanceof ExplainNotAPlanError)) throw cause;
		const encoded = encodePage(result.rows, input.ledger, result.rows.length);
		return {
			...at,
			sql: input.split.sql,
			kind: "rows",
			columns,
			columnTypes: columnTypesOf(result),
			rows: encoded.rows,
			rowCount: encoded.rows.length,
			truncated: encoded.truncatedBy !== undefined,
			truncatedBy: encoded.truncatedBy,
			tookMs: elapsedSince(input.started),
		};
	}
	return {
		...at,
		sql: input.split.sql,
		kind: "explain",
		columns: ["plan"],
		columnTypes: [null],
		rows: [[nodes]],
		rowCount: 1,
		truncated: false,
		tookMs: elapsedSince(input.started),
	};
};

const runStatement = async (input: {
	statement: SqlStatement;
	ops: DialectOps;
	split: SplitStatement;
	index: number;
	kind: StatementKind;
	rowLimit: number;
	ledger: ByteLedger;
}): Promise<StatementResult> => {
	const started = performance.now();
	if (input.kind === "empty") {
		return {
			...locate(input.split, input.index),
			sql: input.split.sql,
			kind: "empty",
			columns: [],
			columnTypes: [],
			rows: [],
			rowCount: 0,
			truncated: false,
			tookMs: elapsedSince(started),
		};
	}
	if (input.kind === "explain") {
		return explainResult({
			statement: input.statement,
			split: input.split,
			index: input.index,
			ledger: input.ledger,
			started,
		});
	}
	return rowsResult({
		statement: input.statement,
		ops: input.ops,
		split: input.split,
		index: input.index,
		rowLimit: input.rowLimit,
		ledger: input.ledger,
		started,
	});
};

const cancelBackend = async (
	executor: SqlExecutor,
	ops: DialectOps,
	pid: number | null,
	live: () => boolean,
): Promise<void> => {
	if (pid === null) return;
	await executor
		.session(async (statement) => {
			if (!live()) return;
			await ops.cancel(statement, pid);
		})
		.catch(() => undefined);
};

const asRunError = (
	cause: unknown,
	at: StatementLocation,
	total: number,
	signal: AbortSignal,
	expired: number | null,
): StudioDatabaseError => {
	if (signal.aborted) {
		return new StudioDatabaseError(
			"cancelled",
			`the run was cancelled during statement ${at.index + 1} of ${total}.`,
			at,
		);
	}
	const mapped = toDatabaseError(cause);
	if (mapped.code === "timeout" && expired !== null) {
		return new StudioDatabaseError(
			"timeout",
			`the run passed its ${expired} ms budget during statement ${at.index + 1} of ${total}; a console run holds one of the app's connections, so it is bounded whatever its statements ask for.`,
			at,
		);
	}
	return new StudioDatabaseError(
		mapped.code,
		`statement ${at.index + 1} of ${total} failed: ${mapped.message}`,
		at,
	);
};

const REFUSAL_POLICY =
	"the console runs reads and confirmed writes; everything else — DDL, transaction control, locking reads, SELECT … INTO — belongs outside it.";

const refusal = (scanner: SqlScanner, sql: string, index: number): string => {
	const head = scanner.leadingKeyword(sql);
	const explains = head === "EXPLAIN";
	const keyword = explains ? scanner.explainedKeyword(sql) : head;
	const quotable =
		/^[A-Z]+$/.test(keyword) &&
		!scanner.readKeywords.has(keyword) &&
		keyword !== "WITH" &&
		keyword !== "EXPLAIN";
	if (!quotable) {
		const subject = explains
			? "explains a statement the console cannot run"
			: "is not a read the console can run";
		return `statement ${index + 1} ${subject}; ${REFUSAL_POLICY}`;
	}
	const verb = explains ? "explains" : "starts with";
	return `statement ${index + 1} ${verb} \`${keyword}\`; ${REFUSAL_POLICY}`;
};

export const CONFIRMATION_TTL_MS = 300_000;

export const CONFIRMATIONS_MAX = 256;

export type ConfirmationEntry = {
	sql: string;
	schemaHash: string;
	expiresAt: number;
};

export type ConfirmationMap = Map<string, ConfirmationEntry>;

export const createConfirmation = (
	map: ConfirmationMap,
	documentSql: string,
	previewStatements: WritePreviewStatement[],
	schemaHash: string,
): WritePreview => {
	const token = randomUUID().replaceAll("-", "");
	const now = Date.now();
	for (const [issued, entry] of map) {
		if (entry.expiresAt <= now) map.delete(issued);
	}
	for (const oldest of map.keys()) {
		if (map.size < CONFIRMATIONS_MAX) break;
		map.delete(oldest);
	}
	map.set(token, {
		sql: createHash("sha256").update(documentSql).digest("hex"),
		schemaHash,
		expiresAt: now + CONFIRMATION_TTL_MS,
	});
	return {
		statements: previewStatements,
		token,
		expiresAt: now + CONFIRMATION_TTL_MS,
	};
};

export const takeConfirmation = (
	map: ConfirmationMap,
	token: string,
	documentSql: string,
	schemaHash: string,
): "ok" | "expired" | "drift" | "mismatch" => {
	const entry = map.get(token);
	if (entry === undefined) return "mismatch";
	map.delete(token);
	if (Date.now() >= entry.expiresAt) return "expired";
	if (entry.sql !== createHash("sha256").update(documentSql).digest("hex")) {
		return "mismatch";
	}
	if (entry.schemaHash !== schemaHash) return "drift";
	return "ok";
};

const servedSchemaHash = (
	provider: (() => string) | undefined,
): string | null => {
	if (provider === undefined) return "";
	try {
		return provider();
	} catch {
		return null;
	}
};

const fallbackConfirmations: ConfirmationMap = new Map();

export const runQuery = async (input: {
	executor: SqlExecutor;
	request: QueryRequest;
	signal: AbortSignal;
	onUncancellable?: () => void;
	runTimeoutMs?: number | undefined;
	schemaHashProvider?: () => string;
	confirmations?: ConfirmationMap;
	readOnly?: boolean;
}): Promise<QueryResult> => {
	const dialect = input.executor.dialect;
	const scanner = scannerFor(dialect);
	const ops = opsFor(dialect);
	const statements = scanner.splitStatements(input.request.sql);
	if (statements.length > QUERY_STATEMENTS_MAX) {
		throw new StudioDatabaseError(
			"too_many_statements",
			`this run holds ${statements.length} statements; the console runs at most ${QUERY_STATEMENTS_MAX} at a time.`,
		);
	}

	const classes = statements.map((split) =>
		scanner.classifyStatement(split.sql),
	);
	const writes = statements.flatMap((split, index) => {
		if (classes[index] !== "write") return [];
		const info = scanner.dmlInfo(split.sql);
		return info === null ? [] : [{ split, index, info }];
	});
	const refused = classes.indexOf("write");
	if (refused !== -1) {
		const writeCount = classes.filter((kind) => kind === "write").length;
		const [firstWrite] = writes;
		if (firstWrite === undefined || writes.length !== writeCount) {
			const offender = statements.findIndex(
				(split, index) =>
					classes[index] === "write" && scanner.dmlInfo(split.sql) === null,
			);
			const split = statements[offender];
			throw new StudioDatabaseError(
				"write_statement",
				refusal(scanner, split?.sql ?? "", offender),
				split === undefined ? null : locate(split, offender),
			);
		}
		if (input.readOnly === true) {
			throw new StudioDatabaseError(
				"read_only_connector",
				"this connector serves reads only: its console cannot run a write document, and no confirmation changes that.",
				locate(firstWrite.split, firstWrite.index),
			);
		}
		const schemaHash = servedSchemaHash(input.schemaHashProvider);
		const firstAt = locate(firstWrite.split, firstWrite.index);
		if (schemaHash === null) {
			throw new StudioDatabaseError(
				"schema_drift",
				"this lane has not served a schema to confirm a write against; load the schema, then run the document again.",
				firstAt,
			);
		}
		const confirmations = input.confirmations ?? fallbackConfirmations;
		const previewStatements: WritePreviewStatement[] = writes.map(
			({ split, index, info }) => ({
				index,
				kind: info.kind,
				tables: info.tables,
				sql: split.sql,
			}),
		);
		const requireConfirmation = (): StudioDatabaseError =>
			new StudioDatabaseError(
				"confirmation_required",
				"this document writes; confirm it to run it.",
				firstAt,
				createConfirmation(
					confirmations,
					input.request.sql,
					previewStatements,
					schemaHash,
				),
			);

		const token = input.request.confirmationToken;
		if (token === undefined) throw requireConfirmation();
		const verdict = takeConfirmation(
			confirmations,
			token,
			input.request.sql,
			schemaHash,
		);
		if (verdict === "expired") {
			throw new StudioDatabaseError(
				"confirmation_expired",
				"this write confirmation is past its five minutes; run the document again to preview it afresh.",
				firstAt,
			);
		}
		if (verdict === "drift") {
			throw new StudioDatabaseError(
				"schema_drift",
				"the schema changed since this write was previewed; reload the schema, then run the document again.",
				firstAt,
			);
		}
		if (verdict === "mismatch") {
			throw requireConfirmation();
		}
	}

	const budget = Math.max(
		1,
		Math.floor(
			Math.min(
				input.request.timeoutMs ?? QUERY_TIMEOUT_MS_DEFAULT,
				QUERY_TIMEOUT_MS_MAX,
			),
		),
	);
	const rowLimit = Math.min(
		Math.max(Math.floor(input.request.rowLimit ?? QUERY_ROWS_MAX), 1),
		QUERY_ROWS_MAX,
	);
	const runBudget = Math.max(
		1,
		Math.floor(
			Math.min(
				input.runTimeoutMs ?? QUERY_RUN_TIMEOUT_MS,
				QUERY_RUN_TIMEOUT_MS,
			),
		),
	);
	const ledger = byteLedger(QUERY_BYTES_MAX);
	const startedAll = performance.now();
	const deadline = startedAll + runBudget;
	const total = statements.length;
	const results: StatementResult[] = [];

	const cancelledBefore = (at: StatementLocation): StudioDatabaseError =>
		new StudioDatabaseError(
			"cancelled",
			`the run was cancelled before statement ${at.index + 1} of ${total}.`,
			at,
		);

	const budgetSpent = (at: StatementLocation): StudioDatabaseError =>
		new StudioDatabaseError(
			"timeout",
			`the run passed its ${runBudget} ms budget before statement ${at.index + 1} of ${total}; a console run holds one of the app's connections, so it is bounded whatever its statements ask for.`,
			at,
		);

	const writeInfo = new Map(writes.map(({ index, info }) => [index, info]));

	const runReads = async (
		pending: Array<{ split: SplitStatement; index: number }>,
	): Promise<void> => {
		if (pending.length === 0) return;
		const own = await input.executor.session(async (statement) => {
			const { own: isOwn, pid } = await ops.probe(statement);
			if (!isOwn) return false;

			try {
				let timeout = Math.min(budget, runBudget);
				await ops.beginRead(statement, { timeoutMs: timeout, rowLimit });

				let live = true;
				const onAbort = (): void => {
					void cancelBackend(input.executor, ops, pid, () => live);
				};
				input.signal.addEventListener("abort", onAbort, { once: true });

				try {
					for (const { split, index } of pending) {
						const at = locate(split, index);
						if (input.signal.aborted) throw cancelledBefore(at);
						const left = Math.floor(deadline - performance.now());
						const kind = classes[index] ?? "empty";
						if (left <= 0) throw budgetSpent(at);
						if (kind !== "empty" && Math.min(budget, left) !== timeout) {
							timeout = Math.min(budget, left);
							await ops.setReadTimeout(statement, timeout);
						}
						try {
							results.push(
								await runStatement({
									statement,
									ops,
									split,
									index,
									kind,
									rowLimit,
									ledger,
								}),
							);
						} catch (cause) {
							throw asRunError(
								cause,
								at,
								total,
								input.signal,
								performance.now() >= deadline ? runBudget : null,
							);
						}
					}
				} finally {
					live = false;
					input.signal.removeEventListener("abort", onAbort);
				}

				const last = pending[pending.length - 1];
				if (last !== undefined && input.signal.aborted) {
					throw new StudioDatabaseError(
						"cancelled",
						`the run was cancelled after statement ${last.index + 1} of ${total}, before it committed.`,
						locate(last.split, last.index),
					);
				}
				if (last !== undefined && last.index === total - 1) {
					input.onUncancellable?.();
				}
				await statement("commit", []);
				return true;
			} catch (cause) {
				await statement("rollback", []).catch(() => undefined);
				throw cause;
			} finally {
				await ops.endRead(statement);
			}
		});
		if (!own) throw inheritedTransaction();
	};

	const runWrite = async (
		split: SplitStatement,
		index: number,
		info: DmlInfo,
	): Promise<void> => {
		const at = locate(split, index);
		if (input.signal.aborted) throw cancelledBefore(at);
		const left = Math.floor(deadline - performance.now());
		if (left <= 0) throw budgetSpent(at);
		const timeout = Math.min(budget, left);

		const own = await input.executor.session(async (statement) => {
			const { own: isOwn, pid } = await ops.probe(statement);
			if (!isOwn) return false;

			let live = true;
			const onAbort = (): void => {
				void cancelBackend(input.executor, ops, pid, () => live);
			};
			input.signal.addEventListener("abort", onAbort, { once: true });
			const timer = ops.serverWriteTimeout
				? null
				: setTimeout(onAbort, timeout);
			try {
				try {
					await ops.beginWrite(statement, timeout);
					const started = performance.now();
					const result = await statement(split.sql, []);
					live = false;
					if (timer !== null) clearTimeout(timer);
					input.signal.removeEventListener("abort", onAbort);
					const tag = result.affectedCount;
					const applied = typeof tag === "number" ? tag : 0;
					const columns = columnsOf(result);
					const encoded = encodePage(result.rows, ledger, rowLimit);
					results.push({
						...at,
						sql: split.sql,
						kind: "write",
						write: { kind: info.kind, tables: info.tables, applied },
						columns,
						columnTypes: columnTypesOf(result),
						rows: encoded.rows,
						rowCount: encoded.rows.length,
						truncated: encoded.truncatedBy !== undefined,
						truncatedBy: encoded.truncatedBy,
						tookMs: elapsedSince(started),
					});
				} catch (cause) {
					throw asRunError(
						cause,
						at,
						total,
						input.signal,
						performance.now() >= deadline ? runBudget : null,
					);
				}
				if (index === total - 1) input.onUncancellable?.();
			} finally {
				live = false;
				if (timer !== null) clearTimeout(timer);
				await ops.endWrite(statement);
				input.signal.removeEventListener("abort", onAbort);
			}
			return true;
		});
		if (!own) throw inheritedTransaction();
	};

	let pending: Array<{ split: SplitStatement; index: number }> = [];
	try {
		for (const [index, split] of statements.entries()) {
			if (classes[index] !== "write") {
				pending.push({ split, index });
				continue;
			}
			await runReads(pending);
			pending = [];
			const info = writeInfo.get(index);
			if (info === undefined) {
				throw new StudioDatabaseError(
					"write_statement",
					refusal(scanner, split.sql, index),
					locate(split, index),
				);
			}
			await runWrite(split, index, info);
		}
		await runReads(pending);
	} catch (cause) {
		if (cause instanceof StudioDatabaseError && results.length > 0) {
			throw new StudioDatabaseError(
				cause.code,
				cause.message,
				cause.statement,
				cause.preview ?? undefined,
				[...results],
			);
		}
		throw cause;
	}

	return { statements: results, totalMs: elapsedSince(startedAll) };
};
