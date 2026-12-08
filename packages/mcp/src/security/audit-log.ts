import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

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

export interface AuditLogInput {
	readonly toolName: string;
	readonly mode: McpExecutionMode;
	readonly policyStatus: PolicyDecisionStatus | "read_only";
	readonly outcome: AuditOutcome;
	readonly summary: string;
	readonly httpMethod?: string;
	readonly path?: string;
	readonly monetaryImpact?: MonetaryAmount;
	readonly operatorNote?: string;
}

export interface AuditLogEntry extends AuditLogInput {
	readonly sequence: number;
	readonly timestampIso: string;
	readonly previousHash: string;
	readonly entryHash: string;
}

export interface AuditChainVerification {
	readonly intact: boolean;
	readonly verifiedCount: number;
	readonly brokenAtSequence?: number;
}

export interface AuditLogOptions {
	readonly redactor: SecretRedactor;
	readonly filePath?: string;
	readonly maxInMemoryEntries?: number;
}

const GENESIS_HASH = "0".repeat(64);
const DEFAULT_MAX_IN_MEMORY_ENTRIES = 500;

const computeEntryHash = (
	entryWithoutHash: Omit<AuditLogEntry, "entryHash">,
): string =>
	createHash("sha256").update(JSON.stringify(entryWithoutHash)).digest("hex");

export class AuditLog {
	private readonly redactor: SecretRedactor;
	private readonly filePath: string | undefined;
	private readonly maxInMemoryEntries: number;
	private readonly entries: AuditLogEntry[] = [];
	private sequenceCounter = 0;
	private latestHash = GENESIS_HASH;

	public constructor(options: AuditLogOptions) {
		this.redactor = options.redactor;
		this.filePath = options.filePath?.trim() || undefined;
		this.maxInMemoryEntries =
			options.maxInMemoryEntries ?? DEFAULT_MAX_IN_MEMORY_ENTRIES;
	}

	public record(input: AuditLogInput): AuditLogEntry {
		this.sequenceCounter += 1;

		const sanitizedWithoutHash: Omit<AuditLogEntry, "entryHash"> = {
			sequence: this.sequenceCounter,
			timestampIso: new Date().toISOString(),
			toolName: input.toolName,
			mode: input.mode,
			policyStatus: input.policyStatus,
			outcome: input.outcome,
			summary: this.redactor.redactText(input.summary),
			...(input.httpMethod !== undefined
				? { httpMethod: input.httpMethod.toUpperCase() }
				: {}),
			...(input.path !== undefined
				? { path: this.redactor.redactText(input.path) }
				: {}),
			...(input.monetaryImpact !== undefined
				? {
						monetaryImpact: {
							amountMinorUnits: input.monetaryImpact.amountMinorUnits,
							currency: input.monetaryImpact.currency.toUpperCase(),
						},
					}
				: {}),
			...(input.operatorNote !== undefined && input.operatorNote.trim() !== ""
				? { operatorNote: this.redactor.redactText(input.operatorNote) }
				: {}),
			previousHash: this.latestHash,
		};

		const entryHash = computeEntryHash(sanitizedWithoutHash);
		const entry: AuditLogEntry = {
			...sanitizedWithoutHash,
			entryHash,
		};

		this.latestHash = entryHash;
		this.entries.push(entry);
		if (this.entries.length > this.maxInMemoryEntries) {
			this.entries.shift();
		}

		if (this.filePath !== undefined) {
			mkdirSync(dirname(this.filePath), { recursive: true });
			appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, {
				mode: 0o600,
			});
		}

		return entry;
	}

	public listEntries(options?: {
		readonly limit?: number;
		readonly toolName?: string;
		readonly policyStatus?: string;
	}): readonly AuditLogEntry[] {
		const filtered = this.entries.filter((entry) => {
			if (
				options?.toolName !== undefined &&
				entry.toolName !== options.toolName
			) {
				return false;
			}
			if (
				options?.policyStatus !== undefined &&
				entry.policyStatus !== options.policyStatus
			) {
				return false;
			}
			return true;
		});

		const limit = Math.max(1, Math.min(options?.limit ?? 50, 200));
		return filtered.slice(-limit);
	}

	public verifyIntegrity(): AuditChainVerification {
		let expectedPreviousHash =
			this.entries[0]?.previousHash ?? GENESIS_HASH;

		for (const entry of this.entries) {
			if (entry.previousHash !== expectedPreviousHash) {
				return {
					intact: false,
					verifiedCount: entry.sequence - 1,
					brokenAtSequence: entry.sequence,
				};
			}

			const { entryHash, ...entryWithoutHash } = entry;
			const recomputedHash = computeEntryHash(entryWithoutHash);
			if (recomputedHash !== entryHash) {
				return {
					intact: false,
					verifiedCount: entry.sequence - 1,
					brokenAtSequence: entry.sequence,
				};
			}

			expectedPreviousHash = entryHash;
		}

		return {
			intact: true,
			verifiedCount: this.entries.length,
		};
	}
}
