import { setDefaultTimeout } from "bun:test";

import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
	vi,
} from "vitest";

import { ProviderRegistry } from "@/core/payments/provider-registry";
import { handleAttemptCheck } from "@/core/queue/workers/neutral-payment-jobs";
import { handlePaymentCallbackDurable } from "@/core/queue/workers/payments";
import type { PaymentCallbackJobData } from "@/core/types/queues.interface";
import { DEFAULT_VERSION } from "@/core/utils/version";
import {
	createTestDarajaAdapter,
	TEST_DARAJA_SETTINGS,
} from "@/test-support/daraja";
import { MIGRATED_ENGINES } from "@/test-support/migrated-database";
import { integrationUnavailableReason } from "@/test-support/mysql-harness";

import type { StkHarness } from "./stk-harness";
import { AMOUNT, startStkHarness } from "./stk-harness";

const PHONE = "+254708374149";
const BUSINESS_SHORT_CODE = "600321";
const TILL = "5123456";
const QUERY_RECEIPT = "TKTILLSQ01";

const tillRegistry = () => {
	const daraja = createTestDarajaAdapter(undefined, {
		...TEST_DARAJA_SETTINGS,
		stkTarget: { transactionType: "till", tillNumber: TILL },
		collect: {
			...TEST_DARAJA_SETTINGS.collect,
			businessShortCode: BUSINESS_SHORT_CODE,
		},
	});
	if (!daraja.collect) {
		throw new Error("the Daraja test adapter has no collect port");
	}
	return new ProviderRegistry().register({
		...daraja,
		collect: {
			...daraja.collect,
			query: async () => ({
				status: "succeeded",
				receipt: QUERY_RECEIPT,
				amount: BigInt(AMOUNT),
				payer: PHONE.slice(1),
				raw: {},
			}),
		},
	});
};

describe.skipIf(integrationUnavailableReason() !== null).each(MIGRATED_ENGINES)(
	"a till merchant's M-PESA rows carry the business short code on %s",
	(engine) => {
		setDefaultTimeout(60_000);
		let h: StkHarness;

		beforeAll(async () => {
			h = await startStkHarness(engine, "till-account", tillRegistry());
			vi.stubEnv("DARAJA_TRANSACTION_TYPE", "till");
			vi.stubEnv("DARAJA_TILL_NUMBER", TILL);
		}, 300_000);

		afterAll(async () => {
			await h?.teardown();
		}, 60_000);

		beforeEach(async () => {
			await h.reset();
		});

		const receiverOf = async (receipt: string) =>
			(
				await h.db.internal.findPaymentReceiptByProviderTransactionId(
					"DARAJA",
					"mpesa",
					receipt,
				)
			)?.account;

		test("an invoice prompt attempt and its verified callback receipt carry the business short code, not the till", async () => {
			const checkoutRequestId = "ws_CO_TILL_CALLBACK";
			const receipt = "TKTILLCB01";
			const { invoiceId, methodId } = await h.openInvoice(PHONE);
			await h.payOpenInvoice(invoiceId, methodId);
			h.pushPlans.push({ kind: "accept", checkoutRequestId });
			await h.runInitiations();
			const [intent] =
				await h.db.internal.findPaymentIntentsByInvoice(invoiceId);
			const [attempt] = await h.attemptsOf(intent!.id);
			expect(attempt?.account).toBe(BUSINESS_SHORT_CODE);

			const callback: PaymentCallbackJobData = {
				provider: "DARAJA",
				provider_account_id: BUSINESS_SHORT_CODE,
				payment_intent_id: intent!.id,
				provider_transaction_id: checkoutRequestId,
				provider_event_id: `EVT_${checkoutRequestId}`,
				provider_event_payload_hash: `hash_${checkoutRequestId}`,
				provider_receipt_number: receipt,
				amount: AMOUNT,
				result_code: 0,
				result_description: "Success",
			};
			for (const data of [callback, { ...callback, receipt_verified: true }]) {
				await handlePaymentCallbackDurable(
					data,
					h.context,
					h.db.internal,
					h.db.adapter,
					DEFAULT_VERSION,
				);
			}

			expect(await receiverOf(receipt)).toBe(BUSINESS_SHORT_CODE);
		});

		test("an API confirm attempt and its status-query receipt carry the business short code, not the till", async () => {
			const id = await h.createIntent(PHONE);
			await h.confirm(id);
			h.pushPlans.push({
				kind: "accept",
				checkoutRequestId: "ws_CO_TILL_QUERY",
			});
			await h.runInitiations();
			const [attempt] = await h.attemptsOf(id);
			expect(attempt?.account).toBe(BUSINESS_SHORT_CODE);

			await handleAttemptCheck(
				{ attempt_id: attempt!.id, network: "mpesa" },
				{
					context: h.context,
					adapter: h.db.adapter,
					internalAdapter: h.db.internal,
					queues: h.queues,
					apiVersion: DEFAULT_VERSION,
				},
			);

			expect(await receiverOf(QUERY_RECEIPT)).toBe(BUSINESS_SHORT_CODE);
		});
	},
);
