import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import type {
	McpExecutionMode,
	MonetaryAmount,
	PolicyDecisionStatus,
} from "./policy-gate";
import type { SecretRedactor } from "./secret-redactor";

export type AuditOutcome =
	| "succeeded"
	| "blocked"
	| "dry_run"
	| "approved_by_human"
	| "declined_by_human"
	| "failed";

/** A policy decision, `read_only` for tools that never mutate, or `blocked_path` for a path the proxy refused. */
export type AuditPolicyStatus =
	| PolicyDecisionStatus
	| "read_only"
	| "blocked_path";

export interface AuditLogInput {
	readonly toolName: string;
	readonly mode: McpExecutionMode;
	readonly policyStatus: AuditPolicyStatus;
	readonly outcome: AuditOutcome;
	readonly summary: string;
	readonly httpMethod?: string;
	readonly path?: string;
	readonly monetaryImpacts?: readonly MonetaryAmount[];
	readonly operatorNote?: string;
}

export interface AuditLogEntry {
	readonly sequence: number;
	readonly timestampIso: string;
	readonly toolName: string;
	readonly mode: McpExecutionMode;
	readonly policyStatus: AuditPolicyStatus;
	readonly outcome: AuditOutcome;
	readonly summary: string;
	readonly httpMethod: string | null;
	readonly path: string | null;
	readonly monetaryImpacts: readonly MonetaryAmount[];
	readonly operatorNote: string | null;
	readonly previousHash: string;
	readonly entryHash: string;
}

export interface AuditChainVerification {
	readonly intact: boolean;
	/** How many entries were checked and found linked before any break. */
	readonly verifiedCount: number;
	readonly brokenAtSequence?: number;
	/** The 1-based line of the file where the chain breaks. */
	readonly brokenAtLine?: number;
	readonly reason?: string;
}

export interface AuditLogOptions {
	readonly redactor: SecretRedactor;
	readonly filePath?: string;
	readonly maxInMemoryEntries?: number;
}

interface ChainAnchor {
	readonly sequence: number;
	readonly previousHash: string;
}

export const AUDIT_GENESIS_HASH = "0".repeat(64);
const DEFAULT_MAX_IN_MEMORY_ENTRIES = 500;

type UnhashedEntry = Omit<AuditLogEntry, "entryHash">;

const AUDIT_ENTRY_SCHEMA = z.object({
	sequence: z.number(),
	timestampIso: z.string(),
	toolName: z.string(),
	mode: z.enum(["read-only", "dev", "operate"]),
	policyStatus: z.enum([
		"allowed",
		"dry_run_only",
		"blocked_read_only",
		"blocked_mismatch",
		"blocked_budget",
		"approval_required",
		"read_only",
		"blocked_path",
	]),
	outcome: z.enum([
		"succeeded",
		"blocked",
		"dry_run",
		"approved_by_human",
		"declined_by_human",
		"failed",
	]),
	summary: z.string(),
	httpMethod: z.string().nullable(),
	path: z.string().nullable(),
	monetaryImpacts: z.array(
		z.object({
			amountMinorUnits: z.number(),
			currency: z.string(),
		}),
	),
	operatorNote: z.string().nullable(),
	previousHash: z.string(),
	entryHash: z.string(),
});

/** The hash covers every field except `entryHash`, in a fixed field order. */
export const computeAuditEntryHash = (entry: UnhashedEntry): string =>
	createHash("sha256")
		.update(
			JSON.stringify([
				entry.sequence,
				entry.timestampIso,
				entry.toolName,
				entry.mode,
				entry.policyStatus,
				entry.outcome,
				entry.summary,
				entry.httpMethod,
				entry.path,
				entry.monetaryImpacts.map((impact) => [
					impact.amountMinorUnits,
					impact.currency,
				]),
				entry.operatorNote,
				entry.previousHash,
			]),
		)
		.digest("hex");

/** Reads one stored line back into an entry, or `null` if it is not one. */
export const parseAuditEntry = (line: string): AuditLogEntry | null => {
	try {
		const result = AUDIT_ENTRY_SCHEMA.safeParse(JSON.parse(line));
		return result.success ? result.data : null;
	} catch {
		return null;
	}
};

/**
 * Checks that entries form one chain: sequences rise by one from the first
 * entry's sequence, each entry names the hash of the one before it, and each
 * stored hash matches its contents.
 */
export const verifyAuditChain = (
	entries: ReadonlyArray<AuditLogEntry | null>,
	start: ChainAnchor,
): AuditChainVerification => {
	let expectedSequence = start.sequence;
	let expectedPreviousHash = start.previousHash;
	let verifiedCount = 0;
	for (let index = 0; index < entries.length; index += 1) {
		const entry = entries[index];
		const line = index + 1;
		if (entry === null || entry === undefined) {
			return {
				intact: false,
				verifiedCount,
				brokenAtLine: line,
				reason: "The line is not a valid audit entry.",
			};
		}
		if (entry.sequence !== expectedSequence) {
			return {
				intact: false,
				verifiedCount,
				brokenAtSequence: entry.sequence,
				brokenAtLine: line,
				reason: `Expected sequence ${expectedSequence}.`,
			};
		}
		if (entry.previousHash !== expectedPreviousHash) {
			return {
				intact: false,
				verifiedCount,
				brokenAtSequence: entry.sequence,
				brokenAtLine: line,
				reason: "The entry does not link to the hash of the entry before it.",
			};
		}
		const { entryHash, ...unhashed } = entry;
		if (computeAuditEntryHash(unhashed) !== entryHash) {
			return {
				intact: false,
				verifiedCount,
				brokenAtSequence: entry.sequence,
				brokenAtLine: line,
				reason: "The entry hash does not match its contents.",
			};
		}
		verifiedCount += 1;
		expectedSequence += 1;
		expectedPreviousHash = entryHash;
	}
	return { intact: true, verifiedCount };
};

const readLines = (filePath: string): string[] =>
	readFileSync(filePath, "utf8")
		.split("\n")
		.filter((line) => line.trim() !== "");

export class AuditLog {
	private readonly redactor: SecretRedactor;
	private readonly filePath: string | undefined;
	private readonly maxInMemoryEntries: number;
	private readonly entries: AuditLogEntry[] = [];
	private sequenceCounter = 0;
	private latestHash = AUDIT_GENESIS_HASH;
	private firstInMemory: ChainAnchor = {
		sequence: 1,
		previousHash: AUDIT_GENESIS_HASH,
	};

	public constructor(options: AuditLogOptions) {
		this.redactor = options.redactor;
		this.filePath = options.filePath?.trim() || undefined;
		this.maxInMemoryEntries = Math.max(
			1,
			options.maxInMemoryEntries ?? DEFAULT_MAX_IN_MEMORY_ENTRIES,
		);
		this.resumeFromFile();
	}

	/**
	 * Continues the chain stored in the file, so a restart appends the next
	 * sequence after the last stored entry instead of starting a new chain.
	 */
	private resumeFromFile(): void {
		if (this.filePath === undefined || !existsSync(this.filePath)) {
			return;
		}
		const lines = readLines(this.filePath);
		const parsed = lines.map(parseAuditEntry);
		const lastEntry = parsed.findLast((entry) => entry !== null);
		if (lastEntry === undefined || lastEntry === null) {
			return;
		}
		this.sequenceCounter = lastEntry.sequence;
		this.latestHash = lastEntry.entryHash;
		const recent = parsed.slice(-this.maxInMemoryEntries);
		const firstRecent = recent[0];
		if (
			recent.every((entry) => entry !== null) &&
			firstRecent !== null &&
			firstRecent !== undefined
		) {
			for (const entry of recent) {
				if (entry !== null) {
					this.entries.push(entry);
				}
			}
			this.firstInMemory = {
				sequence: firstRecent.sequence,
				previousHash: firstRecent.previousHash,
			};
		} else {
			this.firstInMemory = {
				sequence: this.sequenceCounter + 1,
				previousHash: this.latestHash,
			};
		}
	}

	public record(input: AuditLogInput): AuditLogEntry {
		const unhashed: UnhashedEntry = {
			sequence: this.sequenceCounter + 1,
			timestampIso: new Date().toISOString(),
			toolName: input.toolName,
			mode: input.mode,
			policyStatus: input.policyStatus,
			outcome: input.outcome,
			summary: this.redactor.redactText(input.summary),
			httpMethod:
				input.httpMethod === undefined ? null : input.httpMethod.toUpperCase(),
			path:
				input.path === undefined ? null : this.redactor.redactText(input.path),
			monetaryImpacts: (input.monetaryImpacts ?? []).map((impact) => ({
				amountMinorUnits: impact.amountMinorUnits,
				currency: impact.currency.toUpperCase(),
			})),
			operatorNote:
				input.operatorNote === undefined || input.operatorNote.trim() === ""
					? null
					: this.redactor.redactText(input.operatorNote),
			previousHash: this.latestHash,
		};

		const entry: AuditLogEntry = {
			...unhashed,
			entryHash: computeAuditEntryHash(unhashed),
		};

		if (this.filePath !== undefined) {
			mkdirSync(dirname(this.filePath), { recursive: true });
			appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, {
				mode: 0o600,
			});
		}

		this.sequenceCounter = entry.sequence;
		this.latestHash = entry.entryHash;
		this.entries.push(entry);
		if (this.entries.length > this.maxInMemoryEntries) {
			const evicted = this.entries.shift();
			if (evicted !== undefined) {
				this.firstInMemory = {
					sequence: evicted.sequence + 1,
					previousHash: evicted.entryHash,
				};
			}
		}

		return entry;
	}

	public listEntries(options?: {
		readonly limit?: number;
		readonly toolName?: string;
		readonly policyStatus?: string;
	}): readonly AuditLogEntry[] {
		const filtered = this.entries.filter(
			(entry) =>
				(options?.toolName === undefined ||
					entry.toolName === options.toolName) &&
				(options?.policyStatus === undefined ||
					entry.policyStatus === options.policyStatus),
		);
		const limit = Math.max(1, Math.min(options?.limit ?? 50, 200));
		return filtered.slice(-limit);
	}

	/** Checks the entries held in memory. */
	public verifyIntegrity(): AuditChainVerification {
		return verifyAuditChain(this.entries, this.firstInMemory);
	}

	/** Checks the whole file from the genesis entry, or `null` without a file. */
	public verifyFile(): AuditChainVerification | null {
		if (this.filePath === undefined) {
			return null;
		}
		if (!existsSync(this.filePath)) {
			return { intact: true, verifiedCount: 0 };
		}
		return verifyAuditChain(readLines(this.filePath).map(parseAuditEntry), {
			sequence: 1,
			previousHash: AUDIT_GENESIS_HASH,
		});
	}
}
