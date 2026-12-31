import { randomUUID } from "node:crypto";

import { CollectionMethod, Currency } from "@senly/shared";
import { vi, expect } from "vitest";

import { attemptSendJobId } from "@/core/queue/queues/jobs";
import {
	handleAttemptCheck,
	handleAttemptSend,
} from "@/core/queue/workers/neutral-payment-jobs";
import type { MigratedEngine } from "@/test-support/migrated-database";

import { AMOUNT, setupPromptMerchant } from "./configured-stk";
const SHORT_CODE = "600000";

type StkPushPlan =
	| {
			kind: "accept";
			checkoutRequestId: string;
			beforeAnswer?: () => Promise<void>;
	  }
	| { kind: "hang_up" | "refuse"; beforeAnswer?: () => Promise<void> };

export const acceptedPush = (checkoutRequestId: string) => ({
	MerchantRequestID: `mr_${checkoutRequestId}`,
	CheckoutRequestID: checkoutRequestId,
	ResponseCode: "0",
	ResponseDescription: "Success. Request accepted for processing",
	CustomerMessage: "Success. Request accepted for processing",
});

type StkCallbackPayload = {
	MerchantRequestID: string;
	CheckoutRequestID: string;
	ResultCode: number;
	ResultDesc: string;
	CallbackMetadata?: {
		Item: Array<{ Name: string; Value: string | number }>;
	};
};

export const stkCallbackBody = (
	checkoutRequestId: string,
	resultCode: number,
	phone: string,
	receipt?: string,
) => {
	const stkCallback: StkCallbackPayload = {
		MerchantRequestID: `mr_${checkoutRequestId}`,
		CheckoutRequestID: checkoutRequestId,
		ResultCode: resultCode,
		ResultDesc:
			resultCode === 0
				? "The service request is processed successfully."
				: "Request cancelled by user",
	};
	if (resultCode === 0) {
		stkCallback.CallbackMetadata = {
			Item: [
				{ Name: "Amount", Value: AMOUNT / 100 },
				{ Name: "MpesaReceiptNumber", Value: receipt ?? "TKA0000001" },
				{ Name: "TransactionDate", Value: 20261120090000 },
				{ Name: "PhoneNumber", Value: Number(phone.replace("+", "")) },
			],
		};
	}
	return { Body: { stkCallback } };
};

export async function startStkHarness(engine: MigratedEngine) {
	const pushPlans: StkPushPlan[] = [];
	const queryResults = new Map<string, string | Error | Promise<string>>();
	const queried: string[] = [];
	const sends: string[] = [];
	const prompts = new Map<string, { url: string; attempt: string }>();
	let last: { url: string; attempt: string } | undefined;
	const {
		db,
		queues,
		billing,
		context,
		deps,
		createCustomer,
		resetRedis,
		payOpenInvoice,
		close,
	} = await setupPromptMerchant(
		engine,
		SHORT_CODE,
		undefined,
		async (url: string, init: RequestInit) => {
			if (!url.startsWith("https://sandbox.safaricom.co.ke/"))
				throw new Error("Unexpected host");
			if (init.method === "GET")
				return Response.json({ access_token: "test", expires_in: 3600 });
			const body = JSON.parse(String(init.body));
			if (url.endsWith("/query")) {
				const id = body.CheckoutRequestID;
				queried.push(id);
				const result = await queryResults.get(id);
				if (result instanceof Error) throw result;
				return Response.json({
					...acceptedPush(id),
					ResultCode: result ?? "0",
				});
			}
			sends.push(body.PhoneNumber);
			const plan = pushPlans.shift();
			if (!plan || !last) throw new Error("Unexpected prompt");
			last.url = body.CallBackURL;
			await plan.beforeAnswer?.();
			if (plan.kind === "hang_up") throw new Error("socket hang up");
			if (plan.kind === "refuse")
				return Response.json(
					{
						errorCode: "400.002.02",
						errorMessage: "Bad Request - Invalid PhoneNumber",
					},
					{ status: 400 },
				);
			if (plan.kind !== "accept") throw new Error("Unexpected plan");
			prompts.set(plan.checkoutRequestId, last);
			return Response.json(acceptedPush(plan.checkoutRequestId));
		},
	);
	const attemptsOf = (id: string) =>
		db.internal.listPaymentAttemptsForIntent(id);
	const intentOf = async (id: string) =>
		(await db.internal.findPaymentIntentById(id))!;
	const sendJob = async (id: string) => {
		const attempt = (await attemptsOf(id)).at(-1)!;
		const job = await queues.payment.getJob(attemptSendJobId(attempt.id));
		if (job?.data.type !== "attempt_send")
			throw new Error("Missing prompt job");
		last = { url: "", attempt: attempt.id };
		return job.data.data;
	};
	const runInitiations = async () => {
		for (const job of await queues.payment.getJobs([
			"waiting",
			"delayed",
			"prioritized",
		])) {
			if (job?.data.type !== "attempt_send") continue;
			last = { url: "", attempt: job.data.data.attempt_id };
			await job.remove();
			await handleAttemptSend(job.data.data, deps);
		}
	};
	const deliverStkCallback = async (
		body: ReturnType<typeof stkCallbackBody>,
		override?: string,
	) => {
		const target = prompts.get(body.Body.stkCallback.CheckoutRequestID) ?? last;
		if (!target) throw new Error("No prompt");
		const response = await billing.handler(
			new Request(override ?? target.url, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body),
			}),
			{ remoteAddress: "203.0.113.8" },
		);
		if (override) return response;
		expect(await response.json()).toMatchObject({ ResultCode: 0 });
		await handleAttemptCheck(
			{ attempt_id: target.attempt, network: "mpesa" },
			deps,
		);
		return response;
	};
	const openInvoice = async (phone: string) => {
		const customer = await createCustomer(phone);
		const method = await db.internal.createPaymentMethod({
			customer_id: customer.id,
			payer: { type: "phone", value: phone },
			provider: "daraja",
		});
		const draft = await db.internal.createInvoice({
			currency: Currency.KES,
			customer_id: customer.id,
			collection_method: CollectionMethod.SEND_INVOICE,
			days_until_due: 7,
		});
		await db.internal.createInvoiceItem({
			invoice_id: draft.id,
			description: "Consulting",
			quantity: 1,
			unit_amount: AMOUNT,
			currency: Currency.KES,
		});
		await db.internal.finalizeInvoice(draft.id);
		return { invoiceId: draft.id, methodId: method.id };
	};
	const createIntent = async (phone: string) => {
		const customer = await db.internal.createCustomer({
			email: randomUUID() + "@example.com",
			first_name: "Amina",
		});
		const intent = await db.internal.createPaymentIntent({
			amount: AMOUNT,
			currency: Currency.KES,
			phone_number: phone,
			customer_id: customer.id,
			provider: "daraja",
		});
		return intent.id;
	};
	const confirm = (id: string) =>
		billing.paymentIntents.confirm({ id }, { idempotencyKey: randomUUID() });
	const cancel = (id: string) =>
		billing.paymentIntents.cancel({ id }, { idempotencyKey: randomUUID() });
	const patch = (id: string, body: { phone_number: string }) =>
		billing.paymentIntents.update(
			{ id, ...body },
			{ idempotencyKey: randomUUID() },
		);
	const reset = async () => {
		pushPlans.length = 0;
		queryResults.clear();
		queried.length = 0;
		sends.length = 0;
		prompts.clear();
		last = undefined;
		await Promise.all(
			Object.values(queues).map((q) => q.obliterate({ force: true })),
		);
		await resetRedis();
	};
	const teardown = async () => {
		await close();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	};
	return {
		billing,
		db,
		queues,
		context,
		deps,
		sendJob,
		sends,
		callbackUrl: () => last!.url,
		pushPlans,
		queryResults,
		queried,
		runInitiations,
		createIntent,
		openInvoice,
		payOpenInvoice,
		confirm,
		cancel,
		patch,
		deliverStkCallback,
		intentOf,
		attemptsOf,
		reset,
		teardown,
	};
}
export type StkHarness = Awaited<ReturnType<typeof startStkHarness>>;
