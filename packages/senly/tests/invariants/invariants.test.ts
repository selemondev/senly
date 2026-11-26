import { describe, expect, it } from "vitest";

import {
	ALL_INVARIANTS,
	assertInvariants,
	checkInvariants,
	perCurrencyConservation,
} from "@/core/invariants/index";
import type {
	BenefitGrantIssue,
	IdempotencyRow,
	InvoiceRow,
	LedgerLeg,
	PaymentAttemptRow,
	PaymentIntentRow,
	PaymentReceiptRow,
	RevenueRecognitionSliceRow,
	SettlementRow,
	Snapshot,
	StatusTransition,
} from "@/core/invariants/types";

const validLedger: LedgerLeg[] = [
	{
		entryGroupId: "grp_1",
		account: "PROVIDER_CLEARING",
		direction: "DEBIT",
		amount: 1500,
		currency: "KES",
		sourceType: "payment_intent",
		sourceId: "pi_1",
	},
	{
		entryGroupId: "grp_1",
		account: "REVENUE",
		direction: "CREDIT",
		amount: 1500,
		currency: "KES",
		sourceType: "payment_intent",
		sourceId: "pi_1",
	},
];
const validInvoices: InvoiceRow[] = [
	{
		id: "in_1",
		subtotal: 1000,
		tax: 160,
		discount: 60,
		total: 1100,
		amountPaid: 1100,
		amountDue: 0,
		status: "PAID",
		currency: "KES",
	},
	{
		id: "in_2",
		subtotal: 2000,
		tax: 0,
		discount: 0,
		total: 2000,
		amountPaid: 500,
		amountDue: 1500,
		status: "OPEN",
		currency: "USD",
	},
];
const validPaymentIntents: PaymentIntentRow[] = [
	{ id: "pi_1", status: "SUCCEEDED", amount: 1500 },
];
const validSettlements: SettlementRow[] = [
	{
		providerEventId: "evt_1",
		paymentIntentId: "pi_1",
		ledgerEntryGroupId: "grp_1",
	},
	{
		providerEventId: "evt_2",
		paymentIntentId: "pi_2",
		ledgerEntryGroupId: null,
	},
];
const validIdempotency: IdempotencyRow[] = [
	{ scope: "refund.create", key: "k1", requestHash: "h1", effectCount: 1 },
	{ scope: "refund.create", key: "k2", requestHash: "h2", effectCount: 0 },
];
const validTransitions: StatusTransition[] = [
	{
		objectType: "payment_intent",
		objectId: "pi_1",
		from: "REQUIRES_CONFIRMATION",
		to: "PROCESSING",
		seq: 1,
	},
	{
		objectType: "payment_intent",
		objectId: "pi_1",
		from: "PROCESSING",
		to: "SUCCEEDED",
		seq: 2,
	},
	{
		objectType: "invoice",
		objectId: "in_1",
		from: "DRAFT",
		to: "OPEN",
		seq: 1,
	},
	{ objectType: "invoice", objectId: "in_1", from: "OPEN", to: "PAID", seq: 2 },
];
const validBenefits: BenefitGrantIssue[] = [
	{
		customerId: "cus_1",
		benefitId: "ben_1",
		sourceType: "checkout",
		sourceId: "cs_1",
		status: "GRANTED",
	},
	{
		customerId: "cus_1",
		benefitId: "ben_1",
		sourceType: "checkout",
		sourceId: "cs_2",
		status: "GRANTED",
	},
];

const validPaymentAttempts: PaymentAttemptRow[] = [
	{
		id: "pat_1",
		paymentIntentId: "pi_1",
		status: "SUCCEEDED",
		receiptId: "rcpt_1",
	},
];
const validPaymentReceipts: PaymentReceiptRow[] = [
	{
		id: "rcpt_1",
		paymentIntentId: "pi_1",
		status: "SETTLED",
	},
];
const validSlices: RevenueRecognitionSliceRow[] = [
	{ id: "slice_1", invoiceId: "in_1", currency: "KES" },
	{ id: "slice_2", invoiceId: "in_2", currency: "USD" },
];

const validSnapshot: Snapshot = {
	ledgerLegs: validLedger,
	invoices: validInvoices,
	paymentIntents: validPaymentIntents,
	settlements: validSettlements,
	idempotency: validIdempotency,
	transitions: validTransitions,
	benefitGrants: validBenefits,
	payoutPortProviders: new Set(["DARAJA"]),
	paymentAttempts: validPaymentAttempts,
	paymentReceipts: validPaymentReceipts,
	revenueRecognitionSlices: validSlices,
};

describe("invariant spec", () => {
	it("holds on a fully-valid snapshot", () => {
		expect(checkInvariants(validSnapshot)).toEqual([]);
		expect(() => assertInvariants(validSnapshot)).not.toThrow();
	});

	it("holds on an empty snapshot (nothing to check is not a violation)", () => {
		expect(checkInvariants({})).toEqual([]);
	});

	it("exposes exactly the expected invariant ids", () => {
		expect(ALL_INVARIANTS.map((i) => i.id).sort()).toEqual([
			"I10_TAX_LIABILITY",
			"I19_FEES_AND_FLOAT_NEED_PAYOUT_PORT",
			"I1_CONSERVATION",
			"I20_CLEARING_DEBIT_HAS_RECEIPT",
			"I21_SLICE_CURRENCY_MATCHES_INVOICE",
			"I2_ONE_TO_ONE_SETTLEMENT",
			"I3_TERMINAL_MONOTONICITY",
			"I4_IDEMPOTENCY",
			"I5_INTEGER_MONEY",
			"I6_INVOICE_ARITHMETIC",
			"I7_BENEFIT_NON_DOUBLE_ISSUE",
		]);
	});

	describe("I1 CONSERVATION", () => {
		it("catches an unbalanced group (debits != credits)", () => {
			const v = checkInvariants({
				ledgerLegs: [
					{ ...validLedger[0]!, amount: 1500 },
					{ ...validLedger[1]!, amount: 1400 },
				],
			});
			expect(
				v.some(
					(x) =>
						x.invariant === "I1_CONSERVATION" && x.detail.includes("balance"),
				),
			).toBe(true);
		});
		it("catches a single-leg group", () => {
			const v = checkInvariants({ ledgerLegs: [validLedger[0]!] });
			expect(v.some((x) => x.detail.includes("fewer than two legs"))).toBe(
				true,
			);
		});
		it("catches mixed currencies", () => {
			const v = checkInvariants({
				ledgerLegs: [validLedger[0]!, { ...validLedger[1]!, currency: "USD" }],
			});
			expect(v.some((x) => x.detail.includes("mixes currencies"))).toBe(true);
		});
		it("catches a non-integer leg amount", () => {
			const v = checkInvariants({
				ledgerLegs: [
					{ ...validLedger[0]!, amount: 1500.5 },
					{ ...validLedger[1]!, amount: 1500.5 },
				],
			});
			expect(v.some((x) => x.detail.includes("positive integer"))).toBe(true);
		});
	});

	describe("I2 ONE-TO-ONE SETTLEMENT", () => {
		it("catches a provider event applied twice", () => {
			const v = checkInvariants({
				settlements: [
					{
						providerEventId: "evt_1",
						paymentIntentId: "pi_1",
						ledgerEntryGroupId: "grp_1",
					},
					{
						providerEventId: "evt_1",
						paymentIntentId: "pi_1",
						ledgerEntryGroupId: "grp_2",
					},
				],
			});
			expect(v.some((x) => x.detail.includes("applied more than once"))).toBe(
				true,
			);
		});
		it("catches an intent settled to two ledger groups", () => {
			const v = checkInvariants({
				settlements: [
					{
						providerEventId: "evt_1",
						paymentIntentId: "pi_1",
						ledgerEntryGroupId: "grp_1",
					},
					{
						providerEventId: "evt_2",
						paymentIntentId: "pi_1",
						ledgerEntryGroupId: "grp_2",
					},
				],
			});
			expect(
				v.some((x) =>
					x.detail.includes("settled to a ledger group more than once"),
				),
			).toBe(true);
		});
	});

	describe("I3 TERMINAL MONOTONICITY", () => {
		it("catches a transition out of a terminal state", () => {
			const v = checkInvariants({
				transitions: [
					{
						objectType: "payment_intent",
						objectId: "pi_x",
						from: "PROCESSING",
						to: "SUCCEEDED",
						seq: 1,
					},
					{
						objectType: "payment_intent",
						objectId: "pi_x",
						from: "SUCCEEDED",
						to: "PROCESSING",
						seq: 2,
					},
				],
			});
			expect(v.some((x) => x.invariant === "I3_TERMINAL_MONOTONICITY")).toBe(
				true,
			);
		});
		it("allows paying an invoice after marking it uncollectible", () => {
			const v = checkInvariants({
				transitions: [
					{
						objectType: "invoice",
						objectId: "in_u",
						from: "OPEN",
						to: "UNCOLLECTIBLE",
						seq: 1,
					},
					{
						objectType: "invoice",
						objectId: "in_u",
						from: "UNCOLLECTIBLE",
						to: "PAID",
						seq: 2,
					},
				],
			});
			expect(v).toEqual([]);
		});
		it("catches any transition after reaching terminal, even to another terminal", () => {
			const v = checkInvariants({
				transitions: [
					{
						objectType: "invoice",
						objectId: "in_x",
						from: "OPEN",
						to: "PAID",
						seq: 1,
					},
					{
						objectType: "invoice",
						objectId: "in_x",
						from: "OPEN",
						to: "VOID",
						seq: 2,
					},
				],
			});
			expect(
				v.some((x) =>
					x.detail.includes("after object reached a terminal state"),
				),
			).toBe(true);
		});
		it("does not flag out-of-order seq that is actually legal", () => {
			const v = checkInvariants({
				transitions: [
					{
						objectType: "payment_intent",
						objectId: "pi_y",
						from: "PROCESSING",
						to: "SUCCEEDED",
						seq: 2,
					},
					{
						objectType: "payment_intent",
						objectId: "pi_y",
						from: "REQUIRES_CONFIRMATION",
						to: "PROCESSING",
						seq: 1,
					},
				],
			});
			expect(v).toEqual([]);
		});
	});

	describe("I4 IDEMPOTENCY", () => {
		it("catches a key with more than one effect", () => {
			const v = checkInvariants({
				idempotency: [
					{ scope: "pi.create", key: "dup", requestHash: "h", effectCount: 2 },
				],
			});
			expect(v.some((x) => x.invariant === "I4_IDEMPOTENCY")).toBe(true);
		});
	});

	describe("I5 INTEGER MONEY", () => {
		it("catches a float payment-intent amount", () => {
			const v = checkInvariants({
				paymentIntents: [{ id: "pi_f", status: "PROCESSING", amount: 99.99 }],
			});
			expect(v.some((x) => x.invariant === "I5_INTEGER_MONEY")).toBe(true);
		});
		it("catches a negative invoice amount", () => {
			const v = checkInvariants({
				invoices: [
					{
						id: "in_neg",
						subtotal: -1,
						tax: 0,
						discount: 0,
						total: -1,
						amountPaid: 0,
						amountDue: -1,
						status: "OPEN",
					},
				],
			});
			expect(v.some((x) => x.invariant === "I5_INTEGER_MONEY")).toBe(true);
		});
	});

	describe("I6 INVOICE ARITHMETIC", () => {
		it("catches total != subtotal + tax - discount", () => {
			const v = checkInvariants({
				invoices: [
					{
						id: "in_b",
						subtotal: 1000,
						tax: 100,
						discount: 0,
						total: 999,
						amountPaid: 0,
						amountDue: 999,
						status: "OPEN",
					},
				],
			});
			expect(v.some((x) => x.detail.includes("total != subtotal"))).toBe(true);
		});
		it("catches amountDue != total - amountPaid", () => {
			const v = checkInvariants({
				invoices: [
					{
						id: "in_c",
						subtotal: 1000,
						tax: 0,
						discount: 0,
						total: 1000,
						amountPaid: 400,
						amountDue: 500,
						status: "OPEN",
					},
				],
			});
			expect(v.some((x) => x.detail.includes("amountDue != total"))).toBe(true);
		});
		it("catches negative amountDue", () => {
			const v = checkInvariants({
				invoices: [
					{
						id: "in_d",
						subtotal: 1000,
						tax: 0,
						discount: 0,
						total: 1000,
						amountPaid: 1200,
						amountDue: -200,
						status: "OPEN",
					},
				],
			});
			expect(
				v.some(
					(x) =>
						x.detail.includes("negative") || x.detail.includes("[0, total]"),
				),
			).toBe(true);
		});
	});

	describe("I9 BENEFIT NON-DOUBLE-ISSUE", () => {
		it("catches the same benefit granted twice for one source", () => {
			const v = checkInvariants({
				benefitGrants: [
					{
						customerId: "cus_1",
						benefitId: "ben_1",
						sourceType: "checkout",
						sourceId: "cs_1",
						status: "GRANTED",
					},
					{
						customerId: "cus_1",
						benefitId: "ben_1",
						sourceType: "checkout",
						sourceId: "cs_1",
						status: "GRANTED",
					},
				],
			});
			expect(v.some((x) => x.invariant === "I7_BENEFIT_NON_DOUBLE_ISSUE")).toBe(
				true,
			);
		});
		it("does not flag re-grant after revoke (different rows, one GRANTED)", () => {
			const v = checkInvariants({
				benefitGrants: [
					{
						customerId: "cus_1",
						benefitId: "ben_1",
						sourceType: "checkout",
						sourceId: "cs_1",
						status: "REVOKED",
					},
					{
						customerId: "cus_1",
						benefitId: "ben_1",
						sourceType: "checkout",
						sourceId: "cs_1",
						status: "GRANTED",
					},
				],
			});
			expect(v).toEqual([]);
		});
	});

	it("assertInvariants throws with a readable summary", () => {
		expect(() =>
			assertInvariants({
				idempotency: [
					{ scope: "s", key: "k", requestHash: "h", effectCount: 3 },
				],
			}),
		).toThrow(/I4_IDEMPOTENCY/);
	});
});

describe("I10 — tax liability (VAT_PAYABLE is never revenue)", () => {
	const taxViolations = (ledgerLegs: LedgerLeg[]) =>
		checkInvariants({ ledgerLegs }).filter(
			(v) => v.invariant === "I10_TAX_LIABILITY",
		);

	it("passes an honest capture that credits VAT_PAYABLE", () => {
		const legs: LedgerLeg[] = [
			{
				entryGroupId: "cap",
				account: "PROVIDER_CLEARING",
				direction: "DEBIT",
				amount: 11700,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_1",
			},
			{
				entryGroupId: "cap",
				account: "REVENUE",
				direction: "CREDIT",
				amount: 10092,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_1",
			},
			{
				entryGroupId: "cap",
				account: "VAT_PAYABLE",
				direction: "CREDIT",
				amount: 1608,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_1",
			},
		];
		expect(taxViolations(legs)).toHaveLength(0);
	});

	it("passes a refund that debits VAT_PAYABLE (allowed un-booking)", () => {
		const legs: LedgerLeg[] = [
			{
				entryGroupId: "cap",
				account: "PROVIDER_CLEARING",
				direction: "DEBIT",
				amount: 11700,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_1",
			},
			{
				entryGroupId: "cap",
				account: "REVENUE",
				direction: "CREDIT",
				amount: 10092,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_1",
			},
			{
				entryGroupId: "cap",
				account: "VAT_PAYABLE",
				direction: "CREDIT",
				amount: 1608,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_1",
			},
			{
				entryGroupId: "ref",
				account: "REVENUE",
				direction: "DEBIT",
				amount: 10092,
				currency: "KES",
				sourceType: "refund",
				sourceId: "re_1",
			},
			{
				entryGroupId: "ref",
				account: "VAT_PAYABLE",
				direction: "DEBIT",
				amount: 1608,
				currency: "KES",
				sourceType: "refund",
				sourceId: "re_1",
			},
			{
				entryGroupId: "ref",
				account: "PROVIDER_CLEARING",
				direction: "CREDIT",
				amount: 11700,
				currency: "KES",
				sourceType: "refund",
				sourceId: "re_1",
			},
		];
		expect(taxViolations(legs)).toHaveLength(0);
	});

	it("flags a payment capture that DEBITS VAT_PAYABLE (revenue eating the tax liability)", () => {
		const legs: LedgerLeg[] = [
			{
				entryGroupId: "bad",
				account: "VAT_PAYABLE",
				direction: "DEBIT",
				amount: 1608,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_1",
			},
			{
				entryGroupId: "bad",
				account: "REVENUE",
				direction: "CREDIT",
				amount: 1608,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_1",
			},
		];
		const violations = taxViolations(legs);
		expect(violations.length).toBeGreaterThan(0);
		expect(violations[0]!.severity).toBe("CRITICAL");
	});

	it("flags a negative VAT_PAYABLE balance (more tax un-booked than collected)", () => {
		const legs: LedgerLeg[] = [
			{
				entryGroupId: "ref",
				account: "VAT_PAYABLE",
				direction: "DEBIT",
				amount: 100,
				currency: "KES",
				sourceType: "refund",
				sourceId: "re_1",
			},
			{
				entryGroupId: "ref",
				account: "PROVIDER_CLEARING",
				direction: "CREDIT",
				amount: 100,
				currency: "KES",
				sourceType: "refund",
				sourceId: "re_1",
			},
		];
		expect(taxViolations(legs).some((v) => v.detail.includes("negative"))).toBe(
			true,
		);
	});
});

describe("I19 — feesAndFloatNeedPayoutPort", () => {
	it("passes PROVIDER_FEES and PROVIDER_PAYOUT_FLOAT entries for a provider with a payout port", () => {
		const legs: LedgerLeg[] = [
			{
				entryGroupId: "grp_fee",
				account: "PROVIDER_FEES",
				direction: "DEBIT",
				amount: 250,
				currency: "KES",
				sourceType: "payout_fee",
				sourceId: "po_1",
				provider: "DARAJA",
			},
			{
				entryGroupId: "grp_fee",
				account: "PROVIDER_PAYOUT_FLOAT",
				direction: "CREDIT",
				amount: 250,
				currency: "KES",
				sourceType: "payout_fee",
				sourceId: "po_1",
				provider: "DARAJA",
			},
		];
		expect(
			checkInvariants({
				ledgerLegs: legs,
				payoutPortProviders: new Set(["DARAJA"]),
			}),
		).toEqual([]);
	});

	it("flags PROVIDER_FEES and PROVIDER_PAYOUT_FLOAT entries whose provider lacks a payout port", () => {
		const legs: LedgerLeg[] = [
			{
				entryGroupId: "grp_fee",
				account: "PROVIDER_FEES",
				direction: "DEBIT",
				amount: 250,
				currency: "USD",
				sourceType: "payout_fee",
				sourceId: "po_2",
				provider: "CHAIN_COLLECT_ONLY",
			},
			{
				entryGroupId: "grp_fee",
				account: "PROVIDER_PAYOUT_FLOAT",
				direction: "CREDIT",
				amount: 250,
				currency: "USD",
				sourceType: "payout_fee",
				sourceId: "po_2",
				provider: "CHAIN_COLLECT_ONLY",
			},
		];
		const violations = checkInvariants({
			ledgerLegs: legs,
			payoutPortProviders: ["DARAJA"],
		}).filter((v) => v.invariant === "I19_FEES_AND_FLOAT_NEED_PAYOUT_PORT");
		expect(violations).toHaveLength(2);
		expect(violations.map((v) => v.evidence.account)).toEqual([
			"PROVIDER_FEES",
			"PROVIDER_PAYOUT_FLOAT",
		]);
	});
});

describe("I20 — clearingDebitHasReceipt", () => {
	const clearingGroup: LedgerLeg[] = [
		{
			entryGroupId: "grp_cap",
			account: "PROVIDER_CLEARING",
			direction: "DEBIT",
			amount: 1500,
			currency: "KES",
			sourceType: "payment_intent",
			sourceId: "pi_1",
			provider: "DARAJA",
		},
		{
			entryGroupId: "grp_cap",
			account: "REVENUE",
			direction: "CREDIT",
			amount: 1500,
			currency: "KES",
			sourceType: "payment_intent",
			sourceId: "pi_1",
		},
	];

	it("passes when the intent's attempt references a SETTLED receipt", () => {
		expect(
			checkInvariants({
				ledgerLegs: clearingGroup,
				paymentAttempts: [
					{
						id: "pat_1",
						paymentIntentId: "pi_1",
						status: "SUCCEEDED",
						receiptId: "rcpt_1",
					},
				],
				paymentReceipts: [
					{ id: "rcpt_1", paymentIntentId: "pi_1", status: "SETTLED" },
				],
			}),
		).toEqual([]);
	});

	it("passes when a SUCCEEDED attempt has no receiptId and a SETTLED receipt links to the intent", () => {
		expect(
			checkInvariants({
				ledgerLegs: clearingGroup,
				paymentAttempts: [
					{
						id: "pat_1",
						paymentIntentId: "pi_1",
						status: "SUCCEEDED",
						receiptId: null,
					},
				],
				paymentReceipts: [
					{ id: "rcpt_1", paymentIntentId: "pi_1", status: "SETTLED" },
				],
			}),
		).toEqual([]);
	});

	it("flags a PROVIDER_CLEARING debit whose receipt is not SETTLED", () => {
		const violations = checkInvariants({
			ledgerLegs: clearingGroup,
			paymentAttempts: [
				{
					id: "pat_1",
					paymentIntentId: "pi_1",
					status: "SUCCEEDED",
					receiptId: "rcpt_1",
				},
			],
			paymentReceipts: [
				{ id: "rcpt_1", paymentIntentId: "pi_1", status: "DETECTED" },
			],
		}).filter((v) => v.invariant === "I20_CLEARING_DEBIT_HAS_RECEIPT");
		expect(violations).toHaveLength(1);
		expect(violations[0]!.evidence.sourceId).toBe("pi_1");
	});

	it("flags a PROVIDER_CLEARING debit with no attempt for its intent", () => {
		const violations = checkInvariants({
			ledgerLegs: clearingGroup,
			paymentAttempts: [],
			paymentReceipts: [
				{ id: "rcpt_1", paymentIntentId: "pi_1", status: "SETTLED" },
			],
		}).filter((v) => v.invariant === "I20_CLEARING_DEBIT_HAS_RECEIPT");
		expect(violations).toHaveLength(1);
	});

	it("skips customer_balance_transaction PROVIDER_CLEARING debits", () => {
		const balanceAdjustment: LedgerLeg[] = [
			{
				entryGroupId: "grp_bal",
				account: "PROVIDER_CLEARING",
				direction: "DEBIT",
				amount: 500,
				currency: "KES",
				sourceType: "customer_balance_transaction",
				sourceId: "cbt_1",
				provider: "DARAJA",
			},
			{
				entryGroupId: "grp_bal",
				account: "CUSTOMER_BALANCE",
				direction: "CREDIT",
				amount: 500,
				currency: "KES",
				sourceType: "customer_balance_transaction",
				sourceId: "cbt_1",
			},
		];
		expect(
			checkInvariants({
				ledgerLegs: balanceAdjustment,
				paymentAttempts: [],
				paymentReceipts: [],
			}),
		).toEqual([]);
	});

	it("flags a FAILED attempt or mismatched receipt intent even when the receipt is SETTLED", () => {
		const failedAttempt = checkInvariants({
			ledgerLegs: clearingGroup,
			paymentAttempts: [
				{
					id: "pat_1",
					paymentIntentId: "pi_1",
					status: "FAILED",
					receiptId: "rcpt_1",
				},
			],
			paymentReceipts: [
				{ id: "rcpt_1", paymentIntentId: "pi_1", status: "SETTLED" },
			],
		}).filter((v) => v.invariant === "I20_CLEARING_DEBIT_HAS_RECEIPT");
		expect(failedAttempt).toHaveLength(1);

		const wrongIntentReceipt = checkInvariants({
			ledgerLegs: clearingGroup,
			paymentAttempts: [
				{
					id: "pat_1",
					paymentIntentId: "pi_1",
					status: "SUCCEEDED",
					receiptId: "rcpt_1",
				},
			],
			paymentReceipts: [
				{ id: "rcpt_1", paymentIntentId: "pi_other", status: "SETTLED" },
			],
		}).filter((v) => v.invariant === "I20_CLEARING_DEBIT_HAS_RECEIPT");
		expect(wrongIntentReceipt).toHaveLength(1);

		const wrongSourceType = checkInvariants({
			ledgerLegs: clearingGroup.map((leg) => ({
				...leg,
				sourceType: "invoice",
			})),
			paymentAttempts: [
				{
					id: "pat_1",
					paymentIntentId: "pi_1",
					status: "SUCCEEDED",
					receiptId: "rcpt_1",
				},
			],
			paymentReceipts: [
				{ id: "rcpt_1", paymentIntentId: "pi_1", status: "SETTLED" },
			],
		}).filter((v) => v.invariant === "I20_CLEARING_DEBIT_HAS_RECEIPT");
		expect(wrongSourceType).toHaveLength(1);
	});
});

describe("I21 — sliceCurrencyMatchesInvoice", () => {
	it("passes when every slice matches its invoice currency", () => {
		expect(
			checkInvariants({
				invoices: validInvoices,
				revenueRecognitionSlices: validSlices,
			}),
		).toEqual([]);
	});

	it("flags a slice whose currency differs from its invoice", () => {
		const violations = checkInvariants({
			invoices: validInvoices,
			revenueRecognitionSlices: [
				{ id: "slice_bad", invoiceId: "in_1", currency: "USD" },
			],
		}).filter((v) => v.invariant === "I21_SLICE_CURRENCY_MATCHES_INVOICE");
		expect(violations).toHaveLength(1);
		expect(violations[0]!.evidence).toEqual({
			sliceId: "slice_bad",
			invoiceId: "in_1",
			sliceCurrency: "USD",
			invoiceCurrency: "KES",
		});
	});
});

describe("perCurrencyConservation", () => {
	it("passes balanced multi-currency groups and flags cross-currency imbalance", () => {
		const balanced: LedgerLeg[] = [
			{
				entryGroupId: "grp_kes",
				account: "DEFERRED_REVENUE",
				direction: "DEBIT",
				amount: 1000,
				currency: "KES",
				sourceType: "revenue_recognition",
				sourceId: "s_kes",
			},
			{
				entryGroupId: "grp_kes",
				account: "REVENUE",
				direction: "CREDIT",
				amount: 1000,
				currency: "KES",
				sourceType: "revenue_recognition",
				sourceId: "s_kes",
			},
			{
				entryGroupId: "grp_usd",
				account: "DEFERRED_REVENUE",
				direction: "DEBIT",
				amount: 500,
				currency: "USD",
				sourceType: "revenue_recognition",
				sourceId: "s_usd",
			},
			{
				entryGroupId: "grp_usd",
				account: "REVENUE",
				direction: "CREDIT",
				amount: 500,
				currency: "USD",
				sourceType: "revenue_recognition",
				sourceId: "s_usd",
			},
		];
		expect(
			checkInvariants({ ledgerLegs: balanced }, [perCurrencyConservation]),
		).toEqual([]);

		const mixed: LedgerLeg[] = [
			balanced[0]!,
			{ ...balanced[1]!, currency: "USD" },
		];
		expect(
			checkInvariants({ ledgerLegs: mixed }, [perCurrencyConservation]).some(
				(v) => v.invariant === "PER_CURRENCY_CONSERVATION",
			),
		).toBe(true);
	});
});
