import { createHash } from "node:crypto";

import type { CallbackQueue } from "../callbacks";

export type C2BResponseType = "Completed" | "Cancelled";

export interface C2BRegistration {
	readonly shortCode: string;
	readonly responseType: C2BResponseType;
	readonly validationUrl: string;
	readonly confirmationUrl: string;
	readonly registeredAtIso: string;
}

export interface WalletAccount {
	readonly accountId: string;
	readonly kind: "customer" | "shortcode";
	readonly currency: "KES";
	balanceMinorUnits: number;
}

export type DarajaLedgerKind = "c2b" | "b2c" | "reversal";

export interface DarajaLedgerTransaction {
	readonly receiptNumber: string;
	readonly conversationId: string;
	readonly originatorConversationId: string;
	readonly kind: DarajaLedgerKind;
	readonly fromAccount: string;
	readonly toAccount: string;
	readonly amountMinorUnits: number;
	readonly currency: "KES";
	readonly billRefNumber?: string;
	readonly status: "completed" | "reversed" | "failed";
	readonly createdAtIso: string;
}

export interface C2BValidationPayload {
	readonly TransactionType: string;
	readonly TransID: string;
	readonly TransTime: string;
	readonly TransAmount: string;
	readonly BusinessShortCode: string;
	readonly BillRefNumber: string;
	readonly InvoiceNumber: string;
	readonly OrgAccountBalance: string;
	readonly ThirdPartyTransID: string;
	readonly MSISDN: string;
	readonly FirstName: string;
}

export interface DarajaEcosystemOptions {
	readonly now: () => Date;
	readonly callbacks: CallbackQueue;
	readonly deliverValidation?: (
		url: string,
		payload: C2BValidationPayload,
	) => Promise<{ readonly ok: boolean; readonly accepted: boolean }>;
	readonly defaultShortCode: string;
}

export interface DarajaEcosystemReply {
	readonly status: number;
	readonly body: object;
	readonly reason: string | null;
}

export interface DarajaEcosystem {
	readonly registerC2BUrls: (
		payload: Record<string, unknown>,
	) => DarajaEcosystemReply;
	readonly simulateC2B: (
		payload: Record<string, unknown>,
	) => Promise<DarajaEcosystemReply>;
	readonly initiateB2C: (
		payload: Record<string, unknown>,
	) => DarajaEcosystemReply;
	readonly requestReversal: (
		payload: Record<string, unknown>,
	) => DarajaEcosystemReply;
	readonly queryTransactionStatus: (
		payload: Record<string, unknown>,
	) => DarajaEcosystemReply;
	readonly queryAccountBalance: (
		payload: Record<string, unknown>,
	) => DarajaEcosystemReply;
	readonly fundWallet: (
		accountId: string,
		amountMinorUnits: number,
		kind?: "customer" | "shortcode",
	) => WalletAccount;
	readonly listWallets: () => readonly WalletAccount[];
	readonly listLedger: () => readonly DarajaLedgerTransaction[];
	readonly listC2BRegistrations: () => readonly C2BRegistration[];
	readonly reset: () => void;
}

const DEFAULT_CUSTOMER_BALANCE_MINOR_UNITS = 5_000_000; // KES 50,000.00
const DEFAULT_SHORTCODE_BALANCE_MINOR_UNITS = 50_000_000; // KES 500,000.00

const formatShillingsFromMinor = (minorUnits: number): string =>
	(minorUnits / 100).toFixed(2);

const parseWholeShillingAmountToMinor = (raw: unknown): number | null => {
	const numeric = typeof raw === "number" ? raw : Number(raw);
	if (!Number.isFinite(numeric) || !Number.isInteger(numeric) || numeric < 1) {
		return null;
	}
	return numeric * 100;
};

export const createDarajaEcosystem = (
	options: DarajaEcosystemOptions,
): DarajaEcosystem => {
	const { now, callbacks, defaultShortCode } = options;
	const deliverValidation =
		options.deliverValidation ??
		(async (url: string, payload: C2BValidationPayload) => {
			try {
				const response = await fetch(url, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(payload),
				});
				if (!response.ok) {
					return { ok: false, accepted: false };
				}
				// SAFETY: Daraja ValidationURL endpoints answer a JSON object with an optional ResultCode.
				const json = (await response.json()) as {
					ResultCode?: number | string;
				};
				const accepted =
					json.ResultCode === undefined ||
					json.ResultCode === 0 ||
					String(json.ResultCode).trim() === "0";
				return { ok: true, accepted };
			} catch {
				return { ok: false, accepted: false };
			}
		});

	const c2bRegistrations = new Map<string, C2BRegistration>();
	const wallets = new Map<string, WalletAccount>();
	const transactionsByReceipt = new Map<string, DarajaLedgerTransaction>();
	const ledger: DarajaLedgerTransaction[] = [];
	let sequenceCounter = 0;

	const ensureWallet = (
		accountId: string,
		kind: "customer" | "shortcode",
	): WalletAccount => {
		const normalized = accountId.trim();
		const existing = wallets.get(normalized);
		if (existing !== undefined) {
			return existing;
		}
		const created: WalletAccount = {
			accountId: normalized,
			kind,
			currency: "KES",
			balanceMinorUnits:
				kind === "shortcode"
					? DEFAULT_SHORTCODE_BALANCE_MINOR_UNITS
					: DEFAULT_CUSTOMER_BALANCE_MINOR_UNITS,
		};
		wallets.set(normalized, created);
		return created;
	};

	const nextIds = (prefix: string) => {
		sequenceCounter += 1;
		const digest = createHash("sha256")
			.update(`${prefix}-${sequenceCounter}-${now().getTime()}`)
			.digest("hex")
			.toUpperCase();
		return {
			receiptNumber: `SBX${digest.slice(0, 7)}`,
			conversationId: `AG_${now().getTime()}_${sequenceCounter}`,
			originatorConversationId: `ORIG_${prefix}_${sequenceCounter}`,
		};
	};

	const seedDefaults = (): void => {
		c2bRegistrations.clear();
		wallets.clear();
		transactionsByReceipt.clear();
		ledger.length = 0;
		sequenceCounter = 0;
		ensureWallet(defaultShortCode, "shortcode");
	};

	seedDefaults();

	const registerC2BUrls = (
		payload: Record<string, unknown>,
	): DarajaEcosystemReply => {
		const shortCode = String(payload.ShortCode ?? "").trim();
		const validationUrl = String(payload.ValidationURL ?? "").trim();
		const confirmationUrl = String(payload.ConfirmationURL ?? "").trim();
		const responseType =
			payload.ResponseType === "Cancelled" ? "Cancelled" : "Completed";

		if (shortCode === "" || validationUrl === "" || confirmationUrl === "") {
			return {
				status: 400,
				body: {
					errorCode: "400.002.02",
					errorMessage:
						"Bad Request - ShortCode, ValidationURL, and ConfirmationURL are required",
				},
				reason: "Missing C2B registration fields.",
			};
		}

		const ids = nextIds("c2breg");
		ensureWallet(shortCode, "shortcode");
		c2bRegistrations.set(shortCode, {
			shortCode,
			responseType,
			validationUrl,
			confirmationUrl,
			registeredAtIso: now().toISOString(),
		});

		return {
			status: 200,
			body: {
				OriginatorCoversationID: ids.originatorConversationId,
				ResponseCode: "0",
				ResponseDescription: "Success",
			},
			reason: null,
		};
	};

	const simulateC2B = async (
		payload: Record<string, unknown>,
	): Promise<DarajaEcosystemReply> => {
		const shortCode = String(payload.ShortCode ?? defaultShortCode).trim();
		const msisdn = String(payload.Msisdn ?? "").trim();
		const commandId = String(
			payload.CommandID ?? "CustomerPayBillOnline",
		).trim();
		const billRefNumber = String(payload.BillRefNumber ?? "").trim();
		const amountMinorUnits = parseWholeShillingAmountToMinor(payload.Amount);

		if (msisdn === "" || amountMinorUnits === null) {
			return {
				status: 400,
				body: {
					errorCode: "400.002.02",
					errorMessage: "Bad Request - Invalid Msisdn or Amount",
				},
				reason: "Invalid C2B simulation parameters.",
			};
		}

		const customerWallet = ensureWallet(msisdn, "customer");
		const merchantWallet = ensureWallet(shortCode, "shortcode");
		const ids = nextIds("c2b");

		if (customerWallet.balanceMinorUnits < amountMinorUnits) {
			return {
				status: 400,
				body: {
					errorCode: "500.001.1001",
					errorMessage: "Insufficient balance in customer wallet",
				},
				reason: "Customer wallet balance is lower than requested amount.",
			};
		}

		const registration = c2bRegistrations.get(shortCode);
		const transTime = now()
			.toISOString()
			.replace(/[-:T.Z]/g, "")
			.slice(0, 14);

		const c2bPayload = {
			TransactionType:
				commandId === "CustomerBuyGoodsOnline" ? "Buy Goods" : "Pay Bill",
			TransID: ids.receiptNumber,
			TransTime: transTime,
			TransAmount: formatShillingsFromMinor(amountMinorUnits),
			BusinessShortCode: shortCode,
			BillRefNumber: billRefNumber,
			InvoiceNumber: "",
			OrgAccountBalance: formatShillingsFromMinor(
				merchantWallet.balanceMinorUnits + amountMinorUnits,
			),
			ThirdPartyTransID: "",
			MSISDN: msisdn,
			FirstName: "Sandbox",
		};

		if (registration !== undefined) {
			const validation = await deliverValidation(
				registration.validationUrl,
				c2bPayload,
			);
			const rejectedByMerchant = validation.ok && !validation.accepted;
			const rejectedOnError =
				!validation.ok && registration.responseType === "Cancelled";
			if (rejectedByMerchant || rejectedOnError) {
				return {
					status: 200,
					body: {
						OriginatorConversationID: ids.originatorConversationId,
						ConversationID: ids.conversationId,
						ResponseCode: "1",
						ResponseDescription: "C2B transaction rejected at validation URL.",
					},
					reason: "Validation URL rejected the C2B transaction.",
				};
			}
		}

		customerWallet.balanceMinorUnits -= amountMinorUnits;
		merchantWallet.balanceMinorUnits += amountMinorUnits;

		const record: DarajaLedgerTransaction = {
			receiptNumber: ids.receiptNumber,
			conversationId: ids.conversationId,
			originatorConversationId: ids.originatorConversationId,
			kind: "c2b",
			fromAccount: msisdn,
			toAccount: shortCode,
			amountMinorUnits,
			currency: "KES",
			...(billRefNumber !== "" ? { billRefNumber } : {}),
			status: "completed",
			createdAtIso: now().toISOString(),
		};
		transactionsByReceipt.set(record.receiptNumber, record);
		ledger.push(record);

		if (registration !== undefined) {
			callbacks.send(
				ids.receiptNumber,
				registration.confirmationUrl,
				c2bPayload,
			);
		}

		return {
			status: 200,
			body: {
				OriginatorConversationID: ids.originatorConversationId,
				ConversationID: ids.conversationId,
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
				TransID: ids.receiptNumber,
			},
			reason: null,
		};
	};

	const initiateB2C = (
		payload: Record<string, unknown>,
	): DarajaEcosystemReply => {
		const shortCode = String(payload.PartyA ?? defaultShortCode).trim();
		const recipientPhone = String(payload.PartyB ?? "").trim();
		const resultUrl = String(payload.ResultURL ?? "").trim();
		const amountMinorUnits = parseWholeShillingAmountToMinor(payload.Amount);

		if (
			recipientPhone === "" ||
			resultUrl === "" ||
			amountMinorUnits === null
		) {
			return {
				status: 400,
				body: {
					errorCode: "400.002.02",
					errorMessage: "Bad Request - Invalid PartyB, Amount, or ResultURL",
				},
				reason: "Invalid B2C disbursement parameters.",
			};
		}

		const merchantWallet = ensureWallet(shortCode, "shortcode");
		const recipientWallet = ensureWallet(recipientPhone, "customer");
		const ids = nextIds("b2c");

		if (merchantWallet.balanceMinorUnits < amountMinorUnits) {
			callbacks.send(ids.conversationId, resultUrl, {
				Result: {
					ResultType: 0,
					ResultCode: 1,
					ResultDesc: "The balance is insufficient for the transaction.",
					OriginatorConversationID: ids.originatorConversationId,
					ConversationID: ids.conversationId,
					TransactionID: ids.receiptNumber,
				},
			});
			return {
				status: 200,
				body: {
					ConversationID: ids.conversationId,
					OriginatorConversationID: ids.originatorConversationId,
					ResponseCode: "0",
					ResponseDescription: "Accept the service request successfully.",
				},
				reason: null,
			};
		}

		merchantWallet.balanceMinorUnits -= amountMinorUnits;
		recipientWallet.balanceMinorUnits += amountMinorUnits;

		const record: DarajaLedgerTransaction = {
			receiptNumber: ids.receiptNumber,
			conversationId: ids.conversationId,
			originatorConversationId: ids.originatorConversationId,
			kind: "b2c",
			fromAccount: shortCode,
			toAccount: recipientPhone,
			amountMinorUnits,
			currency: "KES",
			status: "completed",
			createdAtIso: now().toISOString(),
		};
		transactionsByReceipt.set(record.receiptNumber, record);
		ledger.push(record);

		callbacks.send(ids.conversationId, resultUrl, {
			Result: {
				ResultType: 0,
				ResultCode: 0,
				ResultDesc: "The service request is processed successfully.",
				OriginatorConversationID: ids.originatorConversationId,
				ConversationID: ids.conversationId,
				TransactionID: ids.receiptNumber,
				ResultParameters: {
					ResultParameter: [
						{
							Key: "TransactionAmount",
							Value: amountMinorUnits / 100,
						},
						{
							Key: "TransactionReceipt",
							Value: ids.receiptNumber,
						},
						{
							Key: "B2CUtilityAccountAvailableFunds",
							Value: merchantWallet.balanceMinorUnits / 100,
						},
						{
							Key: "ReceiverPartyPublicName",
							Value: `${recipientPhone} - Sandbox Customer`,
						},
					],
				},
			},
		});

		return {
			status: 200,
			body: {
				ConversationID: ids.conversationId,
				OriginatorConversationID: ids.originatorConversationId,
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			},
			reason: null,
		};
	};

	const requestReversal = (
		payload: Record<string, unknown>,
	): DarajaEcosystemReply => {
		const transactionId = String(payload.TransactionID ?? "").trim();
		const resultUrl = String(payload.ResultURL ?? "").trim();
		const amountMinorUnits = parseWholeShillingAmountToMinor(payload.Amount);

		if (transactionId === "" || resultUrl === "") {
			return {
				status: 400,
				body: {
					errorCode: "400.002.02",
					errorMessage:
						"Bad Request - TransactionID and ResultURL are required",
				},
				reason: "Missing reversal fields.",
			};
		}

		const ids = nextIds("rev");
		const original = transactionsByReceipt.get(transactionId);

		if (original === undefined || original.status === "reversed") {
			callbacks.send(ids.conversationId, resultUrl, {
				Result: {
					ResultType: 0,
					ResultCode: 21,
					ResultDesc:
						original === undefined
							? "The original transaction could not be found."
							: "The transaction has already been reversed.",
					OriginatorConversationID: ids.originatorConversationId,
					ConversationID: ids.conversationId,
					TransactionID: ids.receiptNumber,
				},
			});
			return {
				status: 200,
				body: {
					OriginatorConversationID: ids.originatorConversationId,
					ConversationID: ids.conversationId,
					ResponseCode: "0",
					ResponseDescription: "Accept the service request successfully.",
				},
				reason: null,
			};
		}

		const reversalAmount = amountMinorUnits ?? original.amountMinorUnits;
		const senderWallet = ensureWallet(original.toAccount, "shortcode");
		const receiverWallet = ensureWallet(original.fromAccount, "customer");

		if (senderWallet.balanceMinorUnits < reversalAmount) {
			callbacks.send(ids.conversationId, resultUrl, {
				Result: {
					ResultType: 0,
					ResultCode: 1,
					ResultDesc: "Insufficient balance to reverse transaction.",
					OriginatorConversationID: ids.originatorConversationId,
					ConversationID: ids.conversationId,
					TransactionID: ids.receiptNumber,
				},
			});
		} else {
			senderWallet.balanceMinorUnits -= reversalAmount;
			receiverWallet.balanceMinorUnits += reversalAmount;
			(original as { status: "completed" | "reversed" | "failed" }).status =
				"reversed";

			const revRecord: DarajaLedgerTransaction = {
				receiptNumber: ids.receiptNumber,
				conversationId: ids.conversationId,
				originatorConversationId: ids.originatorConversationId,
				kind: "reversal",
				fromAccount: original.toAccount,
				toAccount: original.fromAccount,
				amountMinorUnits: reversalAmount,
				currency: "KES",
				status: "completed",
				createdAtIso: now().toISOString(),
			};
			transactionsByReceipt.set(revRecord.receiptNumber, revRecord);
			ledger.push(revRecord);

			callbacks.send(ids.conversationId, resultUrl, {
				Result: {
					ResultType: 0,
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					OriginatorConversationID: ids.originatorConversationId,
					ConversationID: ids.conversationId,
					TransactionID: ids.receiptNumber,
					ResultParameters: {
						ResultParameter: [
							{ Key: "OriginalTransactionID", Value: original.receiptNumber },
							{ Key: "Amount", Value: reversalAmount / 100 },
						],
					},
				},
			});
		}

		return {
			status: 200,
			body: {
				OriginatorConversationID: ids.originatorConversationId,
				ConversationID: ids.conversationId,
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			},
			reason: null,
		};
	};

	const queryTransactionStatus = (
		payload: Record<string, unknown>,
	): DarajaEcosystemReply => {
		const transactionId = String(payload.TransactionID ?? "").trim();
		const resultUrl = String(payload.ResultURL ?? "").trim();

		if (transactionId === "" || resultUrl === "") {
			return {
				status: 400,
				body: {
					errorCode: "400.002.02",
					errorMessage:
						"Bad Request - TransactionID and ResultURL are required",
				},
				reason: "Missing transaction status query fields.",
			};
		}

		const ids = nextIds("txstatus");
		const found =
			transactionsByReceipt.get(transactionId) ??
			ledger.find((entry) => entry.conversationId === transactionId);

		if (found === undefined) {
			callbacks.send(ids.conversationId, resultUrl, {
				Result: {
					ResultType: 0,
					ResultCode: 1,
					ResultDesc: "The transaction was not found.",
					OriginatorConversationID: ids.originatorConversationId,
					ConversationID: ids.conversationId,
					TransactionID: transactionId,
				},
			});
		} else {
			callbacks.send(ids.conversationId, resultUrl, {
				Result: {
					ResultType: 0,
					ResultCode: 0,
					ResultDesc: "The service request is processed successfully.",
					OriginatorConversationID: ids.originatorConversationId,
					ConversationID: ids.conversationId,
					TransactionID: found.receiptNumber,
					ResultParameters: {
						ResultParameter: [
							{ Key: "ReceiptNo", Value: found.receiptNumber },
							{ Key: "Amount", Value: found.amountMinorUnits / 100 },
							{ Key: "TransactionStatus", Value: found.status },
							{ Key: "FinalisedTime", Value: found.createdAtIso },
						],
					},
				},
			});
		}

		return {
			status: 200,
			body: {
				OriginatorConversationID: ids.originatorConversationId,
				ConversationID: ids.conversationId,
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			},
			reason: null,
		};
	};

	const queryAccountBalance = (
		payload: Record<string, unknown>,
	): DarajaEcosystemReply => {
		const partyA = String(payload.PartyA ?? defaultShortCode).trim();
		const resultUrl = String(payload.ResultURL ?? "").trim();

		if (resultUrl === "") {
			return {
				status: 400,
				body: {
					errorCode: "400.002.02",
					errorMessage: "Bad Request - ResultURL is required",
				},
				reason: "Missing ResultURL on account balance query.",
			};
		}

		const wallet = ensureWallet(partyA, "shortcode");
		const ids = nextIds("bal");
		const formattedBalance = formatShillingsFromMinor(wallet.balanceMinorUnits);

		callbacks.send(ids.conversationId, resultUrl, {
			Result: {
				ResultType: 0,
				ResultCode: 0,
				ResultDesc: "The service request is processed successfully.",
				OriginatorConversationID: ids.originatorConversationId,
				ConversationID: ids.conversationId,
				TransactionID: ids.receiptNumber,
				ResultParameters: {
					ResultParameter: [
						{
							Key: "AccountBalance",
							Value: `Working Account|KES|${formattedBalance}|${formattedBalance}|0.00|0.00&Utility Account|KES|${formattedBalance}|${formattedBalance}|0.00|0.00`,
						},
						{
							Key: "BOCompletedTime",
							Value: now().toISOString(),
						},
					],
				},
			},
		});

		return {
			status: 200,
			body: {
				OriginatorConversationID: ids.originatorConversationId,
				ConversationID: ids.conversationId,
				ResponseCode: "0",
				ResponseDescription: "Accept the service request successfully.",
			},
			reason: null,
		};
	};

	const fundWallet = (
		accountId: string,
		amountMinorUnits: number,
		kind: "customer" | "shortcode" = "customer",
	): WalletAccount => {
		if (!Number.isInteger(amountMinorUnits) || amountMinorUnits < 0) {
			throw new Error("amountMinorUnits must be a non-negative integer.");
		}
		const wallet = ensureWallet(accountId, kind);
		wallet.balanceMinorUnits = amountMinorUnits;
		return { ...wallet };
	};

	return {
		registerC2BUrls,
		simulateC2B,
		initiateB2C,
		requestReversal,
		queryTransactionStatus,
		queryAccountBalance,
		fundWallet,
		listWallets: () =>
			Array.from(wallets.values(), (wallet) => ({ ...wallet })),
		listLedger: () => [...ledger],
		listC2BRegistrations: () => Array.from(c2bRegistrations.values()),
		reset: seedDefaults,
	};
};
