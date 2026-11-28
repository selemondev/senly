// @vitest-environment happy-dom
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterContextProvider,
} from "@tanstack/react-router";
import type { ReactElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type {
	PaymentAttemptSummary,
	PaymentIntentDetail,
} from "../../src/lanes/domain/contract";
import { ProviderReferences } from "../src/routes/payment-intents/provider-references";

let root: Root | null = null;

const RECEIPT_ID = "019b0000-0000-7000-8000-000000006a34";
const PAYER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const HASH = `0x${"ab".repeat(32)}`;
const EXPLORER = `https://basescan.org/tx/${HASH}`;

const mount = async (element: ReactElement): Promise<HTMLElement> => {
	const router = createRouter({
		routeTree: createRootRoute(),
		history: createMemoryHistory(),
	});
	const host = document.createElement("div");
	document.body.append(host);
	root = createRoot(host);
	await act(async () => {
		root?.render(
			<RouterContextProvider router={router}>{element}</RouterContextProvider>,
		);
	});
	return host;
};

const attempt = (
	overrides: Partial<PaymentAttemptSummary> = {},
): PaymentAttemptSummary => ({
	id: "pat_01",
	provider: "EVM",
	network: "base",
	networkName: "Base",
	flow: "PAYER_TRANSFER",
	status: "SUCCEEDED",
	amount: 770,
	currency: "USD",
	assetId: "eip155:8453/erc20:0xusdc",
	assetSymbol: "USDC",
	assetDecimals: 6,
	assetAmount: "7700000",
	assetAmountReceived: "7700000",
	payer: { type: "address", display: PAYER },
	receivingAddress: null,
	payerMatchesSender: "none",
	disputeFacts: null,
	paymentLine: { text: `Base ${HASH}`, explorerUrl: EXPLORER },
	transactionHash: HASH,
	error: null,
	receiptId: RECEIPT_ID,
	expiresAt: null,
	createdAt: "2026-11-20T09:00:00.000Z",
	updatedAt: "2026-11-20T09:01:00.000Z",
	...overrides,
});

const detail = (
	intent: Partial<PaymentIntentDetail["intent"]>,
	rest: Partial<Omit<PaymentIntentDetail, "intent">>,
): PaymentIntentDetail => ({
	intent: {
		id: "pi_019b0000-0000-7000-8000-000000000001",
		status: "SUCCEEDED",
		provider: "EVM",
		amount: 770,
		currency: "USD",
		customerId: null,
		customerName: null,
		phoneNumber: "0x7099••••79C8",
		receiptNumber: null,
		checkoutRequestId: null,
		callback: "none",
		invoiceId: null,
		failureCode: null,
		failureMessage: null,
		providerCode: null,
		description: null,
		createdAt: "2026-11-20T09:00:00.000Z",
		subscriptionId: null,
		providerTransactionId: null,
		idempotencyKey: null,
		error: null,
		metadata: null,
		providerMetadata: null,
		completedAt: "2026-11-20T09:01:00.000Z",
		canceledAt: null,
		updatedAt: "2026-11-20T09:01:00.000Z",
		needsReconciliation: false,
		reconciliation: null,
		lastError: null,
		...intent,
	},
	attempts: [],
	callbacks: [],
	transactions: [],
	refunds: [],
	events: [],
	paybillReceiptId: null,
	invoice: null,
	checkoutSessionId: null,
	refundTarget: null,
	...rest,
});

const fieldValue = (host: HTMLElement, label: string): Element | null =>
	[...host.querySelectorAll(".domain-field")]
		.find(
			(field) =>
				field.querySelector(".domain-field__label")?.textContent === label,
		)
		?.querySelector(".domain-field__value") ?? null;

const labels = (host: HTMLElement): string[] =>
	[...host.querySelectorAll(".domain-field__label")].map(
		(label) => label.textContent ?? "",
	);

beforeAll(() => {
	// SAFETY: React 19 reads IS_REACT_ACT_ENVIRONMENT off globalThis in happy-dom test runs.
	(
		globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
	).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
	if (root !== null) {
		await act(async () => {
			root?.unmount();
		});
		root = null;
	}
	document.body.innerHTML = "";
});

describe("payment intent provider references", () => {
	it("labels a chain payer as the payer address and links the transaction hash to the explorer", async () => {
		const host = await mount(
			<ProviderReferences
				detail={detail(
					{},
					{ attempts: [attempt()], paybillReceiptId: RECEIPT_ID },
				)}
			/>,
		);

		expect(labels(host)).toContain("Payer address");
		expect(labels(host)).not.toContain("Phone");
		expect(fieldValue(host, "Payer address")?.textContent).toBe(PAYER);

		const hash = fieldValue(host, "Transaction hash");
		const link = hash?.querySelector("a");
		expect(link?.textContent).toBe(HASH);
		expect(link?.getAttribute("href")).toBe(EXPLORER);
		expect(link?.getAttribute("target")).toBe("_blank");

		const receipt = fieldValue(host, "Receipt");
		expect(receipt?.querySelector("a")?.getAttribute("href")).toBe(
			`/receipts/${RECEIPT_ID}`,
		);
		expect(labels(host)).not.toContain("Request ID");
		expect(labels(host)).not.toContain("Merchant request ID");
	});

	it("shows the chain transaction hash as text when the network has no explorer", async () => {
		const host = await mount(
			<ProviderReferences
				detail={detail(
					{},
					{
						attempts: [
							attempt({
								paymentLine: { text: `Base ${HASH}`, explorerUrl: null },
							}),
						],
					},
				)}
			/>,
		);

		const hash = fieldValue(host, "Transaction hash");
		expect(hash?.textContent).toBe(HASH);
		expect(hash?.querySelector("a")).toBeNull();
		expect(labels(host)).not.toContain("Receipt");
	});

	it("keeps the phone and the M-PESA receipt number for an M-PESA intent", async () => {
		const host = await mount(
			<ProviderReferences
				detail={detail(
					{
						provider: "DARAJA",
						currency: "KES",
						phoneNumber: "+254712345678",
						providerMetadata: { provider_receipt_number: "TJK4H7Q2XP" },
					},
					{
						attempts: [
							attempt({
								provider: "DARAJA",
								network: "mpesa",
								payer: { type: "phone", display: "+254712345678" },
								transactionHash: null,
								paymentLine: null,
							}),
						],
						paybillReceiptId: RECEIPT_ID,
					},
				)}
			/>,
		);

		expect(labels(host)).toContain("Phone");
		expect(labels(host)).not.toContain("Payer address");
		expect(labels(host)).not.toContain("Transaction hash");
		expect(fieldValue(host, "Phone")?.textContent).toBe("+254712345678");
		const receipt = fieldValue(host, "Receipt")?.querySelector("a");
		expect(receipt?.textContent).toBe("TJK4H7Q2XP");
		expect(receipt?.getAttribute("href")).toBe(`/receipts/${RECEIPT_ID}`);
	});

	it("keeps the M-PESA labels for an intent with no attempts yet", async () => {
		const host = await mount(
			<ProviderReferences
				detail={detail(
					{ provider: "DARAJA", phoneNumber: "+254712345678" },
					{},
				)}
			/>,
		);

		expect(labels(host)).toContain("Phone");
		expect(labels(host)).not.toContain("Payer address");
	});
});
