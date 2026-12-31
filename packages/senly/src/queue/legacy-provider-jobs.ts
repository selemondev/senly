import type { Currency } from "@senly/shared";

import {
	confirmationSchema,
	legacyQueue,
} from "@/core/schema-registry/versions/2026-11-26/payment-queue";
import { openSecret } from "@/core/security/secret-box";

export type LegacyProviderJobRole =
	| "confirmation_verify"
	| "receipt_verify"
	| "prompt_charge_check";

export interface UnsealedConfirmation {
	transactionId: string;
	transactionTime: string;
	recordedAtSeconds: number;
	amount: number;
	receiverAccountId: string;
	paymentReference: string;
	payerPhoneNumber: string | null;
	payerFirstName: string | null;
	payerMiddleName: string | null;
	payerLastName: string | null;
}

export interface LegacyProviderQueueSpec {
	readonly providerId: string;
	readonly configuredProviderId?: string;
	readonly networkId: string;
	readonly assetId: string;
	readonly currency: Currency;
	readonly jobRoles: Readonly<Record<string, LegacyProviderJobRole>>;
	readonly redisScanPatterns: readonly string[];
	readonly mapRedisKey: (key: string) => string | null;
	readonly unsealConfirmation: (
		rawPayloadJson: string,
		instanceSecret: string,
		fallbackNowMs: number,
		logger?: {
			warn: (
				message: string,
				fields?: { transactionId?: string; error?: { message: string } },
			) => void;
		},
	) => UnsealedConfirmation | null;
}

const mapLegacyKey = (key: string): string | null => {
	const start = key.indexOf(legacyQueue.keyPrefix);
	if (start === -1) return null;
	const bare = key.slice(start);
	if (!legacyQueue.copiedPrefixes.some((prefix) => bare.startsWith(prefix)))
		return null;
	return key.slice(0, start) + "provider:" + bare;
};

const parseLegacyDigitsTimestamp = (timestamp: string): number | null => {
	if (!/^\d{14}$/.test(timestamp)) return null;
	const year = Number(timestamp.slice(0, 4));
	const month = Number(timestamp.slice(4, 6)) - 1;
	const day = Number(timestamp.slice(6, 8));
	const hour = Number(timestamp.slice(8, 10));
	const minute = Number(timestamp.slice(10, 12));
	const second = Number(timestamp.slice(12, 14));
	const ms = Date.UTC(year, month, day, hour - 3, minute, second);
	return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
};

const toLegacyRecordedSeconds = (
	timestamp: string,
	fallbackNowMs: number,
): number => {
	const digits = parseLegacyDigitsTimestamp(timestamp);
	if (digits !== null) return digits;
	const iso = Date.parse(timestamp);
	if (Number.isFinite(iso)) return Math.floor(iso / 1000);
	return Math.floor(fallbackNowMs / 1000);
};

const nonEmptyOrNull = (value: string | undefined): string | null =>
	value && value !== "" ? value : null;

const previousQueue: LegacyProviderQueueSpec = {
	...legacyQueue,
	mapRedisKey: mapLegacyKey,
	unsealConfirmation: (
		rawPayloadJson,
		instanceSecret,
		fallbackNowMs,
		logger,
	) => {
		let decoded: ReturnType<typeof JSON.parse>;
		try {
			decoded = JSON.parse(rawPayloadJson);
		} catch {
			return null;
		}
		const parsed = confirmationSchema.safeParse(decoded);
		if (!parsed.success) return null;
		const payload = parsed.data;
		const conf = payload.confirmation;
		if (conf) {
			let payerPhone = nonEmptyOrNull(conf.MSISDN);
			if (conf.msisdn_sealed && conf.msisdn_sealed !== "") {
				try {
					payerPhone = openSecret(conf.msisdn_sealed, instanceSecret);
				} catch {
					logger?.warn(
						"A sealed legacy confirmation could not be opened. The original job remains queued for review.",
					);
					return null;
				}
			}
			const transactionId =
				nonEmptyOrNull(payload.transaction_id) ?? nonEmptyOrNull(conf.TransID);
			if (!transactionId) return null;
			const amount = conf.TransAmount;
			if (amount === undefined) return null;
			const transactionTime = conf.TransTime ?? "";
			return {
				transactionId,
				transactionTime,
				recordedAtSeconds: toLegacyRecordedSeconds(
					transactionTime,
					fallbackNowMs,
				),
				amount,
				receiverAccountId: conf.account ?? "",
				paymentReference: nonEmptyOrNull(conf.BillRefNumber) ?? transactionId,
				payerPhoneNumber: payerPhone,
				payerFirstName: nonEmptyOrNull(conf.FirstName),
				payerMiddleName: nonEmptyOrNull(conf.MiddleName),
				payerLastName: nonEmptyOrNull(conf.LastName),
			};
		}

		const transactionId = nonEmptyOrNull(payload.transaction_id);
		if (!transactionId) return null;
		const amount = payload.amount;
		if (amount === undefined) return null;
		const transactionTime = payload.transaction_time ?? "";
		return {
			transactionId,
			transactionTime,
			recordedAtSeconds: toLegacyRecordedSeconds(
				transactionTime,
				fallbackNowMs,
			),
			amount,
			receiverAccountId: payload.account ?? "",
			paymentReference:
				nonEmptyOrNull(payload.bill_ref_number) ?? transactionId,
			payerPhoneNumber: null,
			payerFirstName: null,
			payerMiddleName: null,
			payerLastName: null,
		};
	},
};

export const LEGACY_PROVIDER_QUEUE_SPECS: readonly LegacyProviderQueueSpec[] = [
	previousQueue,
];

export const ALL_LEGACY_PROVIDER_JOB_TYPES: readonly string[] =
	LEGACY_PROVIDER_QUEUE_SPECS.flatMap((spec) => Object.keys(spec.jobRoles));
