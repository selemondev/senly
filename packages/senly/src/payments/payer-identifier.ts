import { SenlyError } from "@senly/errors";

import { runWithTransaction } from "@/core/context";
import { realClock } from "@/core/context/clock";
import type { ModelMap } from "@/core/db/hooks";
import { getAdapterOperations } from "@/core/db/hooks";
import { stripPrefix } from "@/core/db/utils";
import type { ProviderPayer } from "@/core/payments/contract/network";
import { authorizationMatchKey } from "@/core/payments/match-keys";
import { MASK, maskPhoneNumber } from "@/core/payments/progress-events";
import {
	isRemovedX402Payer,
	removedX402Payer,
} from "@/core/payments/x402/payment-keys";
import type { DBAdapter } from "@/core/types/db/adapter";

export type PayerIdentifierType = ProviderPayer["type"];

export type PayerIdentifier = { type: PayerIdentifierType; value: string };

export interface ScrubOptions {
	replacement?: string;
	exactValues?: Iterable<string>;
}

export interface RemovePayerTarget {
	attemptIds?: readonly string[];
	receiptIds?: readonly string[];
	refundIds?: readonly string[];
	extraScrubValues?: readonly string[];
	exactScrubValues?: readonly string[];
	includeAlreadyRemoved?: boolean;
	instanceSecret?: string | undefined;
}

export interface RemovePayerResult {
	attempts: number;
	receipts: number;
	refunds: number;
}

const ADDRESS_HEAD = 6;
const ADDRESS_TAIL = 4;
const REMOVE_PAYER_CHUNK = 500;
const MIN_SUBSTRING_SCRUB_LENGTH = 4;
const HEX_PREFIX_RE = /^0x/i;

export const phonePayer = (value: string): PayerIdentifier => ({
	type: "phone",
	value,
});

export const phoneNumberOfPayer = (payer: {
	payer_type?: string | null;
	payer_identifier?: string | null;
}): string | null =>
	payer.payer_type === "phone" && payer.payer_identifier
		? payer.payer_identifier
		: null;

export const payerFits = (
	payer: PayerIdentifier,
	rule: ProviderPayer,
): boolean =>
	rule.type === "phone"
		? payer.type === "phone" &&
			rule.prefixes.some((prefix) => payer.value.startsWith(prefix))
		: payer.type === "address";

export const maskPayer = (payer: PayerIdentifier): string => {
	if (payer.type === "phone") return maskPhoneNumber(payer.value);
	return payer.value.length <= ADDRESS_HEAD + ADDRESS_TAIL
		? MASK
		: `${payer.value.slice(0, ADDRESS_HEAD)}${MASK}${payer.value.slice(-ADDRESS_TAIL)}`;
};

export const payerDisplayOf = (payer: {
	payer_type?: string | null;
	payer_identifier?: string | null;
}): { type: PayerIdentifierType; display: string } | null => {
	if (
		(payer.payer_type !== "phone" && payer.payer_type !== "address") ||
		!payer.payer_identifier
	) {
		return null;
	}
	return {
		type: payer.payer_type,
		display: maskPayer({
			type: payer.payer_type,
			value: payer.payer_identifier,
		}),
	};
};

const escapeRegExp = (value: string): string =>
	value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface CompiledScrubMatchers {
	patterns: RegExp[];
	exactValues: Set<string>;
}

const compileScrubMatchers = (
	values: Iterable<string>,
	exactInput?: Iterable<string>,
): CompiledScrubMatchers => {
	const substringSet = new Set<string>();
	const exactValues = new Set<string>();
	for (const entry of values) {
		const trimmed = entry.trim();
		if (trimmed.length === 0) continue;
		if (trimmed.length < MIN_SUBSTRING_SCRUB_LENGTH) {
			exactValues.add(trimmed);
		} else {
			substringSet.add(trimmed);
		}
	}
	if (exactInput) {
		for (const entry of exactInput) {
			const trimmed = entry.trim();
			if (trimmed.length > 0) exactValues.add(trimmed);
		}
	}
	const sorted = [...substringSet].sort((a, b) => b.length - a.length);
	const patterns = sorted.map(
		(entry) =>
			new RegExp(escapeRegExp(entry), HEX_PREFIX_RE.test(entry) ? "gi" : "g"),
	);
	return { patterns, exactValues };
};

const scrubStringWithMatchers = (
	text: string,
	matchers: CompiledScrubMatchers,
	replacement: string,
): string => {
	if (matchers.exactValues.has(text.trim())) {
		return replacement;
	}
	let next = text;
	for (const pattern of matchers.patterns) {
		next = next.replace(pattern, replacement);
	}
	return next;
};

interface ResolvedScrubOptions {
	replacement: string;
	exactValues?: Iterable<string>;
}

const resolveScrubOptions = (
	options: string | ScrubOptions | undefined,
): ResolvedScrubOptions => {
	if (options === undefined) return { replacement: MASK };
	if (Object.prototype.toString.call(options) === "[object String]") {
		return { replacement: String(options) };
	}
	// SAFETY: options is ScrubOptions once undefined and string are excluded.
	const resolved = options as ScrubOptions;
	return {
		replacement: resolved.replacement ?? MASK,
		exactValues: resolved.exactValues,
	};
};

export const scrubSensitiveText = (
	text: string,
	values: Iterable<string>,
	options?: string | ScrubOptions,
): string => {
	const { replacement, exactValues } = resolveScrubOptions(options);
	const matchers = compileScrubMatchers(values, exactValues);
	if (matchers.patterns.length === 0 && matchers.exactValues.size === 0) {
		return text;
	}
	return scrubStringWithMatchers(text, matchers, replacement);
};

const scrubJsonLeafTree = <T>(
	node: T,
	matchers: CompiledScrubMatchers,
	replacement: string,
): T => {
	const tag = Object.prototype.toString.call(node);
	if (tag === "[object String]") {
		const text = String(node);
		const scrubbed = scrubStringWithMatchers(text, matchers, replacement);
		// SAFETY: tag check confirms `node` is a string; returning `scrubbed` preserves T.
		return (scrubbed === text ? node : scrubbed) as T;
	}
	if (Array.isArray(node)) {
		let changed = false;
		const next = node.map((item) => {
			const scrubbed = scrubJsonLeafTree(item, matchers, replacement);
			if (scrubbed !== item) changed = true;
			return scrubbed;
		});
		// SAFETY: Array.isArray confirms `node` is an array; mapping leaves preserves T.
		return (changed ? next : node) as T;
	}
	if (tag === "[object Object]" && node !== null && node !== undefined) {
		let changed = false;
		const entries = Object.entries(node).map(([key, entryValue]) => {
			const scrubbed = scrubJsonLeafTree(entryValue, matchers, replacement);
			if (scrubbed !== entryValue) changed = true;
			return [key, scrubbed] as const;
		});
		// SAFETY: tag check confirms `node` is a plain object; preserving keys and scrubbing string leaves preserves T.
		return (changed ? Object.fromEntries(entries) : node) as T;
	}
	return node;
};

export const scrubSensitiveValues = <T>(
	value: T,
	values: Iterable<string>,
	options?: string | ScrubOptions,
): T => {
	if (value === null || value === undefined) return value;
	const { replacement, exactValues } = resolveScrubOptions(options);
	const matchers = compileScrubMatchers(values, exactValues);
	if (matchers.patterns.length === 0 && matchers.exactValues.size === 0) {
		return value;
	}
	return scrubJsonLeafTree(value, matchers, replacement);
};

const uniqueStripped = (ids: readonly string[] | undefined): string[] =>
	ids ? [...new Set(ids.map(stripPrefix))] : [];

/** Nulls stored payer identifiers and hashes and stamps `payer_removed_at`. */
export const removePayer = async (
	adapter: DBAdapter,
	target: RemovePayerTarget,
	now: Date = realClock.now(),
): Promise<RemovePayerResult> => {
	const attemptIds = uniqueStripped(target.attemptIds);
	const receiptIds = uniqueStripped(target.receiptIds);
	const refundIds = uniqueStripped(target.refundIds);
	const extraScrub = target.extraScrubValues ?? [];
	const exactScrub = target.exactScrubValues ?? [];
	const includeAlreadyRemoved = target.includeAlreadyRemoved === true;

	if (
		attemptIds.length === 0 &&
		receiptIds.length === 0 &&
		refundIds.length === 0
	) {
		return { attempts: 0, receipts: 0, refunds: 0 };
	}

	return runWithTransaction(adapter, async () => {
		const { findMany, update } = getAdapterOperations(adapter);
		let attempts = 0;
		let receipts = 0;
		let refunds = 0;

		for (let at = 0; at < attemptIds.length; at += REMOVE_PAYER_CHUNK) {
			const chunk = attemptIds.slice(at, at + REMOVE_PAYER_CHUNK);
			const where = includeAlreadyRemoved
				? [{ field: "id", value: chunk, operator: "in" as const }]
				: [
						{ field: "id", value: chunk, operator: "in" as const },
						{ field: "payer_removed_at", value: null },
					];
			const rows = await findMany("payment_attempts", where, {
				limit: chunk.length,
			});
			const x402Payments = await findMany(
				"x402_payments",
				[{ field: "attempt_id", value: chunk, operator: "in" }],
				{ limit: chunk.length },
			);
			for (const payment of x402Payments) {
				if (isRemovedX402Payer(payment.payer)) continue;
				if (!target.instanceSecret) {
					throw new SenlyError(
						"Removing an x402 payer needs the instance secret to hash it; pass instanceSecret to removePayer.",
					);
				}
				const removedPayer = removedX402Payer(
					target.instanceSecret,
					payment.payer,
				);
				await update("x402_payments", [{ field: "id", value: payment.id }], {
					payer: removedPayer,
					updated_at: now,
				});
				await update(
					"payment_attempt_match_keys",
					[
						{ field: "attempt_id", value: payment.attempt_id },
						{
							field: "match_key",
							value: authorizationMatchKey({
								assetId: payment.asset_id,
								payer: payment.payer,
								nonce: payment.nonce,
							}),
						},
					],
					{
						match_key: authorizationMatchKey({
							assetId: payment.asset_id,
							payer: removedPayer,
							nonce: payment.nonce,
						}),
						updated_at: now,
					},
				);
			}
			for (const row of rows) {
				const scrubValues = [
					...(row.payer_identifier ? [String(row.payer_identifier)] : []),
					...(row.claimed_payer ? [String(row.claimed_payer)] : []),
					...extraScrub,
				];
				const scrubOpts: ScrubOptions = { exactValues: exactScrub };
				const scrubbedRaw =
					row.raw !== null && row.raw !== undefined
						? scrubSensitiveValues(row.raw, scrubValues, scrubOpts)
						: row.raw;
				const scrubbedNextAction =
					row.next_action !== null && row.next_action !== undefined
						? scrubSensitiveValues(row.next_action, scrubValues, scrubOpts)
						: row.next_action;
				const scrubbedLastError =
					row.last_error !== null && row.last_error !== undefined
						? scrubSensitiveValues(row.last_error, scrubValues, scrubOpts)
						: row.last_error;

				const needsPayerClear =
					row.payer_removed_at === null ||
					row.payer_identifier !== null ||
					row.payer_hash !== null ||
					row.claimed_payer !== null;
				const needsJsonScrub =
					scrubbedRaw !== row.raw ||
					scrubbedNextAction !== row.next_action ||
					scrubbedLastError !== row.last_error;
				if (!needsPayerClear && !needsJsonScrub) continue;

				const patch: ModelMap["payment_attempts"]["update"] = {
					payer_identifier: null,
					payer_hash: null,
					claimed_payer: null,
					payer_removed_at: row.payer_removed_at ?? now,
				};
				if (scrubbedRaw !== row.raw) patch.raw = scrubbedRaw;
				if (scrubbedNextAction !== row.next_action) {
					patch.next_action = scrubbedNextAction;
				}
				if (scrubbedLastError !== row.last_error) {
					patch.last_error = scrubbedLastError;
				}
				const updateWhere = includeAlreadyRemoved
					? [{ field: "id", value: row.id }]
					: [
							{ field: "id", value: row.id },
							{ field: "payer_removed_at", value: null },
						];
				const updated = await update("payment_attempts", updateWhere, patch);
				if (updated) attempts += 1;
			}
		}

		for (let at = 0; at < receiptIds.length; at += REMOVE_PAYER_CHUNK) {
			const chunk = receiptIds.slice(at, at + REMOVE_PAYER_CHUNK);
			const where = includeAlreadyRemoved
				? [{ field: "id", value: chunk, operator: "in" as const }]
				: [
						{ field: "id", value: chunk, operator: "in" as const },
						{ field: "payer_removed_at", value: null },
					];
			const rows = await findMany("payment_receipts", where, {
				limit: chunk.length,
			});
			for (const row of rows) {
				const scrubValues: string[] = [...extraScrub];
				for (const candidate of [
					row.payer_identifier,
					row.payer_phone_number,
					row.normalized_payer_phone_number,
				]) {
					if (candidate && String(candidate).trim().length > 0) {
						scrubValues.push(String(candidate));
					}
				}
				const scrubOpts: ScrubOptions = { exactValues: exactScrub };
				const scrubbedRawPayload = scrubSensitiveValues(
					row.raw_payload,
					scrubValues,
					scrubOpts,
				);
				const scrubbedRaw =
					row.raw !== null && row.raw !== undefined
						? scrubSensitiveValues(row.raw, scrubValues, scrubOpts)
						: row.raw;
				const scrubbedStatusChanges =
					row.status_changes !== null && row.status_changes !== undefined
						? scrubSensitiveValues(row.status_changes, scrubValues, scrubOpts)
						: row.status_changes;

				const needsPayerClear =
					row.payer_removed_at === null ||
					row.payer_identifier !== null ||
					row.payer_hash !== null ||
					row.payer_phone_number !== "" ||
					row.normalized_payer_phone_number !== null ||
					row.payer_first_name !== null ||
					row.payer_middle_name !== null ||
					row.payer_last_name !== null;
				const needsJsonScrub =
					scrubbedRawPayload !== row.raw_payload ||
					scrubbedRaw !== row.raw ||
					scrubbedStatusChanges !== row.status_changes;
				if (!needsPayerClear && !needsJsonScrub) continue;

				const patch: ModelMap["payment_receipts"]["update"] = {
					payer_identifier: null,
					payer_hash: null,
					payer_phone_number: "",
					normalized_payer_phone_number: null,
					payer_first_name: null,
					payer_middle_name: null,
					payer_last_name: null,
					payer_removed_at: row.payer_removed_at ?? now,
				};
				if (scrubbedRawPayload !== row.raw_payload) {
					patch.raw_payload = scrubbedRawPayload;
				}
				if (scrubbedRaw !== row.raw) patch.raw = scrubbedRaw;
				if (scrubbedStatusChanges !== row.status_changes) {
					patch.status_changes = scrubbedStatusChanges;
				}
				const updateWhere = includeAlreadyRemoved
					? [{ field: "id", value: row.id }]
					: [
							{ field: "id", value: row.id },
							{ field: "payer_removed_at", value: null },
						];
				const updated = await update("payment_receipts", updateWhere, patch);
				if (updated) receipts += 1;
			}
		}

		for (let at = 0; at < refundIds.length; at += REMOVE_PAYER_CHUNK) {
			const chunk = refundIds.slice(at, at + REMOVE_PAYER_CHUNK);
			const where = includeAlreadyRemoved
				? [{ field: "id", value: chunk, operator: "in" as const }]
				: [
						{ field: "id", value: chunk, operator: "in" as const },
						{ field: "payer_removed_at", value: null },
					];
			const rows = await findMany("refunds", where, { limit: chunk.length });
			for (const row of rows) {
				if (row.payer_type === null) continue;
				if (
					row.payer_removed_at !== null &&
					row.payer_identifier === null &&
					row.payer_hash === null
				) {
					continue;
				}
				const updated = await update(
					"refunds",
					[{ field: "id", value: row.id }],
					{
						payer_identifier: null,
						payer_hash: null,
						payer_removed_at: row.payer_removed_at ?? now,
					},
				);
				if (updated) refunds += 1;
			}
		}

		return { attempts, receipts, refunds };
	});
};
