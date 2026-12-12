import { describe, expect, it } from "vitest";

import {
	ALL_INVARIANTS,
	assertInvariants,
	balanceRederivation,
	checkInvariants,
	noCrossCurrencyApplication,
	perCurrencyConservation,
	receiptAllocationsMatch,
	taxLiability,
	vatBasisStamped,
	vatConservationAccrual,
	vatConservationCash,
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
			"I22_VAT_BASIS_STAMPED",
			"I23_VAT_CONSERVATION_CASH",
			"I24_VAT_CONSERVATION_ACCRUAL",
			"I25_BALANCE_REDERIVATION",
			"I26_NO_CROSS_CURRENCY_APPLICATION",
			"I27_RECEIPT_ALLOCATIONS_MATCH",
			"I28_ONE_CAPTURE_PER_SOURCE",
			"I2_ONE_TO_ONE_SETTLEMENT",
			"I3_TERMINAL_MONOTONICITY",
			"I4_IDEMPOTENCY",
			"I5_INTEGER_MONEY",
			"I6_INVOICE_ARITHMETIC",
			"I7_BENEFIT_NON_DOUBLE_ISSUE",
			"PER_CURRENCY_CONSERVATION",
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

	it("accepts a clearing debit backed by an allocation row on a SETTLED receipt", () => {
		expect(
			checkInvariants({
				ledgerLegs: clearingGroup,
				paymentReceipts: [
					{
						id: "rcpt_1",
						paymentIntentId: "pi_other",
						status: "SETTLED",
						settledAmount: 1000,
						settledCurrency: "KES",
					},
				],
				paymentReceiptAllocations: [
					{
						receiptId: "rcpt_1",
						paymentIntentId: "pi_1",
						attemptId: "pat_1",
						amount: 1000,
						currency: "KES",
					},
				],
			}),
		).toEqual([]);
	});
});

describe("I27 — receiptAllocationsMatch and I28 — oneCapturePerSource", () => {
	it("passes when allocations net of RESOLUTION_CORRECTION refunds match settled_amount", () => {
		expect(
			checkInvariants({
				ledgerLegs: [
					{
						entryGroupId: "grp_1",
						account: "PROVIDER_CLEARING",
						direction: "DEBIT",
						amount: 1000,
						currency: "KES",
						sourceType: "payment_intent",
						sourceId: "pi_old",
						provider: "DARAJA",
					},
					{
						entryGroupId: "grp_1",
						account: "CUSTOMER_BALANCE",
						direction: "CREDIT",
						amount: 1000,
						currency: "KES",
						sourceType: "payment_intent",
						sourceId: "pi_old",
					},
					{
						entryGroupId: "grp_2",
						account: "PROVIDER_CLEARING",
						direction: "DEBIT",
						amount: 1000,
						currency: "KES",
						sourceType: "payment_intent",
						sourceId: "pi_new",
						provider: "DARAJA",
					},
					{
						entryGroupId: "grp_2",
						account: "CUSTOMER_BALANCE",
						direction: "CREDIT",
						amount: 1000,
						currency: "KES",
						sourceType: "payment_intent",
						sourceId: "pi_new",
					},
					{
						entryGroupId: "grp_corr",
						account: "CUSTOMER_BALANCE",
						direction: "DEBIT",
						amount: 1000,
						currency: "KES",
						sourceType: "refund",
						sourceId: "re_corr",
					},
					{
						entryGroupId: "grp_corr",
						account: "PROVIDER_CLEARING",
						direction: "CREDIT",
						amount: 1000,
						currency: "KES",
						sourceType: "refund",
						sourceId: "re_corr",
						provider: "DARAJA",
					},
				],
				paymentReceipts: [
					{
						id: "rcpt_1",
						paymentIntentId: "pi_new",
						status: "SETTLED",
						settledAmount: 1000,
						settledCurrency: "KES",
					},
				],
				paymentReceiptAllocations: [
					{
						receiptId: "rcpt_1",
						paymentIntentId: "pi_old",
						attemptId: null,
						amount: 1000,
						currency: "KES",
					},
					{
						receiptId: "rcpt_1",
						paymentIntentId: "pi_new",
						attemptId: null,
						amount: 1000,
						currency: "KES",
					},
				],
				refunds: [
					{
						id: "re_corr",
						paymentIntentId: "pi_old",
						amount: 1000,
						currency: "KES",
						status: "SUCCEEDED",
						reason: "RESOLUTION_CORRECTION",
					},
				],
			}),
		).toEqual([]);
	});

	it("flags I27 when allocations do not match settled_amount, settled_currency is missing, or non-settled receipt has non-zero net allocation", () => {
		const mismatch = checkInvariants({
			paymentReceipts: [
				{
					id: "rcpt_1",
					paymentIntentId: "pi_1",
					status: "SETTLED",
					settledAmount: 1000,
					settledCurrency: "KES",
				},
			],
			paymentReceiptAllocations: [
				{
					receiptId: "rcpt_1",
					paymentIntentId: "pi_1",
					attemptId: null,
					amount: 800,
					currency: "KES",
				},
			],
		}).filter((v) => v.invariant === "I27_RECEIPT_ALLOCATIONS_MATCH");
		expect(mismatch).toHaveLength(1);

		const missingCurrency = checkInvariants({
			paymentReceipts: [
				{
					id: "rcpt_no_cur",
					paymentIntentId: "pi_1",
					status: "SETTLED",
					settledAmount: 1000,
					settledCurrency: null,
				},
			],
			paymentReceiptAllocations: [
				{
					receiptId: "rcpt_no_cur",
					paymentIntentId: "pi_1",
					attemptId: null,
					amount: 1000,
					currency: "KES",
				},
			],
		}).filter((v) => v.invariant === "I27_RECEIPT_ALLOCATIONS_MATCH");
		expect(missingCurrency).toHaveLength(1);

		const onHeld = checkInvariants({
			paymentReceipts: [
				{
					id: "rcpt_held",
					paymentIntentId: null,
					status: "HELD",
				},
			],
			paymentReceiptAllocations: [
				{
					receiptId: "rcpt_held",
					paymentIntentId: "pi_1",
					attemptId: null,
					amount: 1000,
					currency: "KES",
				},
			],
		}).filter((v) => v.invariant === "I27_RECEIPT_ALLOCATIONS_MATCH");
		expect(onHeld).toHaveLength(1);

		const overCorrectedNonSettled = checkInvariants({
			paymentReceipts: [
				{
					id: "rcpt_over",
					paymentIntentId: null,
					status: "HELD",
				},
			],
			paymentReceiptAllocations: [
				{
					receiptId: "rcpt_over",
					paymentIntentId: "pi_over",
					attemptId: null,
					amount: 1000,
					currency: "KES",
				},
			],
			correctionCredits: [
				{
					refundId: "re_over",
					paymentIntentId: "pi_over",
					amount: 1500,
					currency: "KES",
				},
			],
		}).filter((v) => v.invariant === "I27_RECEIPT_ALLOCATIONS_MATCH");
		expect(overCorrectedNonSettled).toHaveLength(1);
	});

	it("apportions a shared-intent correction credit across multiple receipts without double-subtracting", () => {
		expect(
			checkInvariants({
				paymentReceipts: [
					{
						id: "rcpt_a",
						paymentIntentId: "pi_replacement_a",
						status: "SETTLED",
						settledAmount: 600,
						settledCurrency: "KES",
					},
					{
						id: "rcpt_b",
						paymentIntentId: "pi_replacement_b",
						status: "SETTLED",
						settledAmount: 400,
						settledCurrency: "KES",
					},
				],
				paymentReceiptAllocations: [
					{
						receiptId: "rcpt_a",
						paymentIntentId: "pi_shared",
						attemptId: null,
						amount: 600,
						currency: "KES",
					},
					{
						receiptId: "rcpt_b",
						paymentIntentId: "pi_shared",
						attemptId: null,
						amount: 400,
						currency: "KES",
					},
					{
						receiptId: "rcpt_a",
						paymentIntentId: "pi_replacement_a",
						attemptId: null,
						amount: 600,
						currency: "KES",
					},
					{
						receiptId: "rcpt_b",
						paymentIntentId: "pi_replacement_b",
						attemptId: null,
						amount: 400,
						currency: "KES",
					},
				],
				correctionCredits: [
					{
						refundId: "re_shared",
						paymentIntentId: "pi_shared",
						amount: 1000,
						currency: "KES",
					},
				],
			}),
		).toEqual([]);
	});

	it("flags I28 when a single payment_intent posts more than one PROVIDER_CLEARING debit", () => {
		const violations = checkInvariants({
			ledgerLegs: [
				{
					entryGroupId: "grp_1",
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					amount: 500,
					currency: "KES",
					sourceType: "payment_intent",
					sourceId: "pi_1",
					provider: "DARAJA",
				},
				{
					entryGroupId: "grp_1",
					account: "CUSTOMER_BALANCE",
					direction: "CREDIT",
					amount: 500,
					currency: "KES",
					sourceType: "payment_intent",
					sourceId: "pi_1",
				},
				{
					entryGroupId: "grp_2",
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					amount: 500,
					currency: "KES",
					sourceType: "payment_intent",
					sourceId: "pi_1",
					provider: "DARAJA",
				},
				{
					entryGroupId: "grp_2",
					account: "CUSTOMER_BALANCE",
					direction: "CREDIT",
					amount: 500,
					currency: "KES",
					sourceType: "payment_intent",
					sourceId: "pi_1",
				},
			],
		}).filter((v) => v.invariant === "I28_ONE_CAPTURE_PER_SOURCE");
		expect(violations).toHaveLength(1);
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

describe("I22 — vatBasisStamped", () => {
	const invoice = (overrides: Partial<InvoiceRow>): InvoiceRow => ({
		id: "in_vat",
		subtotal: 129_310,
		tax: 20_690,
		discount: 0,
		total: 150_000,
		amountPaid: 0,
		amountDue: 150_000,
		status: "OPEN",
		currency: "KES",
		finalizedAt: new Date("2026-11-25T00:00:00Z"),
		vatBasis: "cash",
		...overrides,
	});

	it("passes finalized invoices stamped cash or accrual and unfinalized invoices with null vatBasis", () => {
		expect(
			checkInvariants(
				{
					invoices: [
						invoice({ id: "in_cash", status: "OPEN", vatBasis: "cash" }),
						invoice({
							id: "in_paid",
							status: "PAID",
							amountPaid: 150_000,
							amountDue: 0,
							vatBasis: "cash",
						}),
						invoice({ id: "in_accrual", status: "OPEN", vatBasis: "accrual" }),
						invoice({
							id: "in_void_finalized",
							status: "VOID",
							vatBasis: "cash",
						}),
						invoice({
							id: "in_draft",
							status: "DRAFT",
							finalizedAt: null,
							vatBasis: null,
						}),
						invoice({
							id: "in_void_draft",
							status: "VOID",
							finalizedAt: null,
							vatBasis: null,
						}),
					],
				},
				[vatBasisStamped],
			),
		).toEqual([]);
	});

	it("flags finalized invoices missing vat_basis, drafts with a non-null vat_basis, and unknown values", () => {
		const missingOnFinalized = checkInvariants(
			{ invoices: [invoice({ id: "in_missing", vatBasis: null })] },
			[vatBasisStamped],
		);
		expect(missingOnFinalized).toHaveLength(1);
		expect(missingOnFinalized[0]!.invariant).toBe("I22_VAT_BASIS_STAMPED");

		const stampedDraft = checkInvariants(
			{
				invoices: [
					invoice({
						id: "in_draft_bad",
						status: "DRAFT",
						finalizedAt: null,
						vatBasis: "cash",
					}),
				],
			},
			[vatBasisStamped],
		);
		expect(stampedDraft).toHaveLength(1);
		expect(stampedDraft[0]!.detail).toContain("unfinalized");

		const stampedUnfinalizedVoid = checkInvariants(
			{
				invoices: [
					invoice({
						id: "in_void_draft_bad",
						status: "VOID",
						finalizedAt: null,
						vatBasis: "cash",
					}),
				],
			},
			[vatBasisStamped],
		);
		expect(stampedUnfinalizedVoid).toHaveLength(1);

		const unknownBasis = checkInvariants(
			{ invoices: [invoice({ id: "in_weird", vatBasis: "hybrid" })] },
			[vatBasisStamped],
		);
		expect(unknownBasis).toHaveLength(1);
		expect(unknownBasis[0]!.detail).toContain("neither");
	});
});

describe("I23 — vatConservationCash", () => {
	const cashInvoice = (overrides: Partial<InvoiceRow> = {}): InvoiceRow => ({
		id: "in_cash_1",
		subtotal: 129_310,
		tax: 20_690,
		discount: 0,
		total: 150_000,
		amountPaid: 150_000,
		amountDue: 0,
		status: "PAID",
		currency: "KES",
		finalizedAt: new Date("2026-11-25T00:00:00Z"),
		vatBasis: "cash",
		...overrides,
	});

	it("passes a paid KES 1,500 cash invoice, a partial refund, and an unpaid invoice with no VAT", () => {
		const paidLegs: LedgerLeg[] = [
			{
				entryGroupId: "grp_cap",
				account: "PROVIDER_CLEARING",
				direction: "DEBIT",
				amount: 150_000,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_1",
				invoiceId: "in_cash_1",
				vatBasis: "cash",
			},
			{
				entryGroupId: "grp_cap",
				account: "CUSTOMER_RECEIVABLE",
				direction: "CREDIT",
				amount: 129_310,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_1",
				invoiceId: "in_cash_1",
				vatBasis: "cash",
			},
			{
				entryGroupId: "grp_cap",
				account: "VAT_PAYABLE",
				direction: "CREDIT",
				amount: 20_690,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_1",
				invoiceId: "in_cash_1",
				vatBasis: "cash",
			},
		];
		expect(
			checkInvariants(
				{
					invoices: [
						cashInvoice(),
						cashInvoice({
							id: "in_cash_unpaid",
							status: "OPEN",
							amountPaid: 0,
							amountDue: 150_000,
						}),
					],
					ledgerLegs: paidLegs,
				},
				[vatConservationCash],
			),
		).toEqual([]);

		const refundedLegs: LedgerLeg[] = [
			...paidLegs,
			{
				entryGroupId: "grp_ref",
				account: "VAT_PAYABLE",
				direction: "DEBIT",
				amount: 10_000,
				currency: "KES",
				sourceType: "refund",
				sourceId: "re_1",
				invoiceId: "in_cash_1",
				vatBasis: "cash",
			},
		];
		expect(
			checkInvariants({ invoices: [cashInvoice()], ledgerLegs: refundedLegs }, [
				vatConservationCash,
			]),
		).toEqual([]);
	});

	it("flags missing VAT on a paid cash invoice, VAT on an unpaid invoice, disallowed debits, and per-currency negative balances", () => {
		const missingVat = checkInvariants(
			{ invoices: [cashInvoice()], ledgerLegs: [] },
			[vatConservationCash],
		);
		expect(
			missingVat.some(
				(v) =>
					v.invariant === "I23_VAT_CONSERVATION_CASH" &&
					v.detail.includes("does not match"),
			),
		).toBe(true);

		const prematureVat = checkInvariants(
			{
				invoices: [
					cashInvoice({ status: "OPEN", amountPaid: 0, amountDue: 150_000 }),
				],
				ledgerLegs: [
					{
						entryGroupId: "grp_held",
						account: "VAT_PAYABLE",
						direction: "CREDIT",
						amount: 5_000,
						currency: "KES",
						sourceType: "payment_intent",
						sourceId: "pi_held",
						invoiceId: "in_cash_1",
						vatBasis: "cash",
					},
				],
			},
			[vatConservationCash],
		);
		expect(
			prematureVat.some((v) => v.detail.includes("unpaid cash-basis")),
		).toBe(true);

		const disallowedDebit = checkInvariants(
			{
				invoices: [cashInvoice()],
				ledgerLegs: [
					{
						entryGroupId: "grp_cap",
						account: "VAT_PAYABLE",
						direction: "CREDIT",
						amount: 20_690,
						currency: "KES",
						sourceType: "payment_intent",
						sourceId: "pi_1",
						invoiceId: "in_cash_1",
						vatBasis: "cash",
					},
					{
						entryGroupId: "grp_bad_debit",
						account: "VAT_PAYABLE",
						direction: "DEBIT",
						amount: 5_000,
						currency: "KES",
						sourceType: "invoice_void",
						sourceId: "in_cash_1",
						invoiceId: "in_cash_1",
						vatBasis: "cash",
					},
				],
			},
			[vatConservationCash],
		);
		expect(
			disallowedDebit.some((v) => v.detail.includes("disallowed source")),
		).toBe(true);

		const crossCurrencyNegative = checkInvariants(
			{
				ledgerLegs: [
					{
						entryGroupId: "grp_usd",
						account: "VAT_PAYABLE",
						direction: "CREDIT",
						amount: 5_000,
						currency: "USD",
						sourceType: "payment_intent",
						sourceId: "pi_usd",
						vatBasis: "cash",
					},
					{
						entryGroupId: "grp_kes_ref",
						account: "VAT_PAYABLE",
						direction: "DEBIT",
						amount: 500,
						currency: "KES",
						sourceType: "refund",
						sourceId: "re_kes",
						vatBasis: "cash",
					},
				],
			},
			[vatConservationCash],
		);
		expect(
			crossCurrencyNegative.some(
				(v) =>
					v.detail.includes("negative for currency") &&
					v.evidence.currency === "KES",
			),
		).toBe(true);
	});
});

describe("I24 — vatConservationAccrual", () => {
	const accrualInvoice = (overrides: Partial<InvoiceRow> = {}): InvoiceRow => ({
		id: "in_acc_1",
		subtotal: 129_310,
		tax: 20_690,
		discount: 0,
		total: 150_000,
		amountPaid: 0,
		amountDue: 150_000,
		status: "OPEN",
		currency: "KES",
		finalizedAt: new Date("2026-11-25T00:00:00Z"),
		vatBasis: "accrual",
		...overrides,
	});

	const taxPointLeg: LedgerLeg = {
		entryGroupId: "grp_tp",
		account: "VAT_PAYABLE",
		direction: "CREDIT",
		amount: 20_690,
		currency: "KES",
		sourceType: "invoice_tax_point",
		sourceId: "in_acc_1",
		invoiceId: "in_acc_1",
		vatBasis: "accrual",
	};

	it("passes finalized unpaid, paid via CUSTOMER_RECEIVABLE, voided, and relief-recovered accrual invoices", () => {
		expect(
			checkInvariants(
				{ invoices: [accrualInvoice()], ledgerLegs: [taxPointLeg] },
				[vatConservationAccrual],
			),
		).toEqual([]);

		expect(
			checkInvariants(
				{
					invoices: [
						accrualInvoice({
							status: "PAID",
							amountPaid: 150_000,
							amountDue: 0,
						}),
					],
					ledgerLegs: [
						taxPointLeg,
						{
							entryGroupId: "grp_pay",
							account: "CUSTOMER_RECEIVABLE",
							direction: "CREDIT",
							amount: 150_000,
							currency: "KES",
							sourceType: "payment_intent",
							sourceId: "pi_acc",
							invoiceId: "in_acc_1",
							vatBasis: "accrual",
						},
					],
				},
				[vatConservationAccrual],
			),
		).toEqual([]);

		expect(
			checkInvariants(
				{
					invoices: [accrualInvoice({ status: "VOID" })],
					ledgerLegs: [
						taxPointLeg,
						{
							entryGroupId: "grp_void",
							account: "VAT_PAYABLE",
							direction: "DEBIT",
							amount: 20_690,
							currency: "KES",
							sourceType: "invoice_void",
							sourceId: "in_acc_1",
							invoiceId: "in_acc_1",
							vatBasis: "accrual",
						},
					],
				},
				[vatConservationAccrual],
			),
		).toEqual([]);

		const reliefLeg: LedgerLeg = {
			entryGroupId: "grp_relief",
			account: "VAT_PAYABLE",
			direction: "DEBIT",
			amount: 20_690,
			currency: "KES",
			sourceType: "vat_bad_debt_relief",
			sourceId: "in_acc_1",
			invoiceId: "in_acc_1",
			vatBasis: "accrual",
		};
		expect(
			checkInvariants(
				{
					invoices: [
						accrualInvoice({
							status: "UNCOLLECTIBLE",
							vatBadDebtRelief: 20_690,
						}),
					],
					ledgerLegs: [taxPointLeg, reliefLeg],
				},
				[vatConservationAccrual],
			),
		).toEqual([]);

		expect(
			checkInvariants(
				{
					invoices: [
						accrualInvoice({
							status: "PAID",
							amountPaid: 150_000,
							amountDue: 0,
							vatBadDebtRelief: 20_690,
						}),
					],
					ledgerLegs: [
						taxPointLeg,
						reliefLeg,
						{
							entryGroupId: "grp_recover",
							account: "VAT_PAYABLE",
							direction: "CREDIT",
							amount: 20_690,
							currency: "KES",
							sourceType: "payment_intent",
							sourceId: "pi_recover",
							invoiceId: "in_acc_1",
							vatBasis: "accrual",
						},
					],
				},
				[vatConservationAccrual],
			),
		).toEqual([]);
	});

	it("flags missing tax point, double-credited capture without relief, refund debiting VAT_PAYABLE, and unreversed void", () => {
		expect(
			checkInvariants({ invoices: [accrualInvoice()], ledgerLegs: [] }, [
				vatConservationAccrual,
			]).some((v) => v.detail.includes("does not match")),
		).toBe(true);

		expect(
			checkInvariants(
				{
					invoices: [
						accrualInvoice({
							status: "PAID",
							amountPaid: 150_000,
							amountDue: 0,
						}),
					],
					ledgerLegs: [
						taxPointLeg,
						{
							entryGroupId: "grp_double",
							account: "VAT_PAYABLE",
							direction: "CREDIT",
							amount: 20_690,
							currency: "KES",
							sourceType: "payment_intent",
							sourceId: "pi_double",
							invoiceId: "in_acc_1",
							vatBasis: "accrual",
						},
					],
				},
				[vatConservationAccrual],
			).some((v) => v.detail.includes("CUSTOMER_RECEIVABLE")),
		).toBe(true);

		expect(
			checkInvariants(
				{
					invoices: [
						accrualInvoice({
							status: "PAID",
							amountPaid: 150_000,
							amountDue: 0,
						}),
					],
					ledgerLegs: [
						taxPointLeg,
						{
							entryGroupId: "grp_ref",
							account: "VAT_PAYABLE",
							direction: "DEBIT",
							amount: 5_000,
							currency: "KES",
							sourceType: "refund",
							sourceId: "re_acc",
							invoiceId: "in_acc_1",
							vatBasis: "accrual",
						},
					],
				},
				[vatConservationAccrual],
			).some((v) => v.detail.includes("disallowed source")),
		).toBe(true);

		expect(
			checkInvariants(
				{
					invoices: [accrualInvoice({ status: "VOID" })],
					ledgerLegs: [taxPointLeg],
				},
				[vatConservationAccrual],
			).some((v) => v.detail.includes("voided accrual-basis")),
		).toBe(true);
	});

	it("stays consistent with I10_TAX_LIABILITY across accrual debits, voided balance credit notes, partial post-relief recovery, and cross-currency legs", () => {
		const balancedVoidLegs: LedgerLeg[] = [
			taxPointLeg,
			{
				entryGroupId: "grp_tp",
				account: "CUSTOMER_RECEIVABLE",
				direction: "DEBIT",
				amount: 20_690,
				currency: "KES",
				sourceType: "invoice_tax_point",
				sourceId: "in_acc_1",
				invoiceId: "in_acc_1",
				vatBasis: "accrual",
			},
			{
				entryGroupId: "grp_void",
				account: "VAT_PAYABLE",
				direction: "DEBIT",
				amount: 20_690,
				currency: "KES",
				sourceType: "invoice_void",
				sourceId: "in_acc_1",
				invoiceId: "in_acc_1",
				vatBasis: "accrual",
			},
			{
				entryGroupId: "grp_void",
				account: "CUSTOMER_RECEIVABLE",
				direction: "CREDIT",
				amount: 20_690,
				currency: "KES",
				sourceType: "invoice_void",
				sourceId: "in_acc_1",
				invoiceId: "in_acc_1",
				vatBasis: "accrual",
			},
		];
		expect(
			checkInvariants({
				invoices: [accrualInvoice({ status: "VOID" })],
				ledgerLegs: balancedVoidLegs,
			}),
		).toEqual([]);

		expect(
			checkInvariants(
				{
					invoices: [accrualInvoice()],
					ledgerLegs: [
						taxPointLeg,
						{
							entryGroupId: "grp_cn_credit",
							account: "VAT_PAYABLE",
							direction: "DEBIT",
							amount: 5_000,
							currency: "KES",
							sourceType: "customer_balance_transaction",
							sourceId: "cbt_1",
							invoiceId: "in_acc_1",
							vatBasis: "accrual",
							balanceMovementType: "CREDIT_NOTE",
						},
						{
							entryGroupId: "grp_cn_void",
							account: "VAT_PAYABLE",
							direction: "CREDIT",
							amount: 5_000,
							currency: "KES",
							sourceType: "customer_balance_transaction",
							sourceId: "cbt_2",
							invoiceId: "in_acc_1",
							vatBasis: "accrual",
							balanceMovementType: "CREDIT_NOTE_VOID",
						},
					],
				},
				[vatConservationAccrual],
			),
		).toEqual([]);

		expect(
			checkInvariants(
				{
					invoices: [
						accrualInvoice({
							status: "UNCOLLECTIBLE",
							amountPaid: 50_000,
							amountDue: 100_000,
							vatBadDebtRelief: 20_690,
						}),
					],
					ledgerLegs: [
						taxPointLeg,
						{
							entryGroupId: "grp_relief",
							account: "VAT_PAYABLE",
							direction: "DEBIT",
							amount: 20_690,
							currency: "KES",
							sourceType: "vat_bad_debt_relief",
							sourceId: "in_acc_1",
							invoiceId: "in_acc_1",
							vatBasis: "accrual",
						},
						{
							entryGroupId: "grp_partial_rec",
							account: "VAT_PAYABLE",
							direction: "CREDIT",
							amount: 6_897,
							currency: "KES",
							sourceType: "payment_intent",
							sourceId: "pi_partial",
							invoiceId: "in_acc_1",
							vatBasis: "accrual",
						},
					],
				},
				[vatConservationAccrual],
			),
		).toEqual([]);

		expect(
			checkInvariants(
				{
					invoices: [accrualInvoice()],
					ledgerLegs: [
						taxPointLeg,
						{
							entryGroupId: "grp_wrong_ccy",
							account: "VAT_PAYABLE",
							direction: "CREDIT",
							amount: 1_000,
							currency: "USD",
							sourceType: "invoice_tax_point",
							sourceId: "in_acc_1",
							invoiceId: "in_acc_1",
							vatBasis: "accrual",
						},
					],
				},
				[vatConservationAccrual],
			).some((v) => v.detail.includes("does not match its invoice currency")),
		).toBe(true);
	});
});

describe("I22 BALANCE REDERIVATION", () => {
	it("retains the last two units after a large credit and offsetting debit", () => {
		const customer = { customerId: "cus_exact", currency: "KES" };
		const max = Number.MAX_SAFE_INTEGER;
		const snapshot = {
			customerBalances: [{ ...customer, balance: 2 }],
			customerBalancePostings: [
				{ ...customer, direction: "CREDIT", amount: max },
				{ ...customer, direction: "CREDIT", amount: 2 },
				{ ...customer, direction: "DEBIT", amount: max },
			],
		} as const;
		expect(balanceRederivation.check(snapshot)).toEqual([]);
		expect(
			balanceRederivation.check({
				...snapshot,
				customerBalances: [{ ...customer, balance: 1 }],
			}),
		).toMatchObject([{ evidence: { derivedBalance: 2, difference: -1 } }]);
	});
	it("passes when each customer's per-currency balance matches their ledger postings", () => {
		expect(
			balanceRederivation.check({
				customerBalances: [
					{ customerId: "cus_a", currency: "KES", balance: 1500 },
					{ customerId: "cus_a", currency: "USD", balance: 2000 },
					{ customerId: "cus_b", currency: "KES", balance: 1000 },
				],
				customerBalancePostings: [
					{
						customerId: "cus_a",
						currency: "KES",
						direction: "CREDIT",
						amount: 2000,
					},
					{
						customerId: "cus_a",
						currency: "KES",
						direction: "DEBIT",
						amount: 500,
					},
					{
						customerId: "cus_a",
						currency: "USD",
						direction: "CREDIT",
						amount: 2000,
					},
					{
						customerId: "cus_b",
						currency: "KES",
						direction: "CREDIT",
						amount: 1000,
					},
				],
			}),
		).toEqual([]);
	});

	it("reports two findings naming each customer when one is KES 500 too high and another KES 500 too low", () => {
		const violations = balanceRederivation.check({
			customerBalances: [
				{ customerId: "cus_high", currency: "KES", balance: 1500 },
				{ customerId: "cus_low", currency: "KES", balance: 500 },
			],
			customerBalancePostings: [
				{
					customerId: "cus_high",
					currency: "KES",
					direction: "CREDIT",
					amount: 1000,
				},
				{
					customerId: "cus_low",
					currency: "KES",
					direction: "CREDIT",
					amount: 1000,
				},
			],
		});

		expect(violations).toHaveLength(2);
		expect(violations).toEqual([
			expect.objectContaining({
				invariant: "I25_BALANCE_REDERIVATION",
				severity: "CRITICAL",
				evidence: {
					customerId: "cus_high",
					currency: "KES",
					cachedBalance: 1500,
					derivedBalance: 1000,
					difference: 500,
				},
			}),
			expect.objectContaining({
				invariant: "I25_BALANCE_REDERIVATION",
				severity: "CRITICAL",
				evidence: {
					customerId: "cus_low",
					currency: "KES",
					cachedBalance: 500,
					derivedBalance: 1000,
					difference: -500,
				},
			}),
		]);
		expect(violations[0]!.detail).toContain("cus_high");
		expect(violations[1]!.detail).toContain("cus_low");
	});
});

describe("I26 — noCrossCurrencyApplication", () => {
	const multiCurrencySnapshot = (): Snapshot => ({
		invoices: [
			{
				id: "in_kes",
				subtotal: 1000,
				tax: 160,
				discount: 0,
				total: 1160,
				amountPaid: 1160,
				amountDue: 0,
				status: "PAID",
				currency: "KES",
				paymentIntentId: "pi_kes",
			},
			{
				id: "in_usd",
				subtotal: 2000,
				tax: 0,
				discount: 0,
				total: 2000,
				amountPaid: 2000,
				amountDue: 0,
				status: "PAID",
				currency: "USD",
				paymentIntentId: "pi_usd",
			},
		],
		invoiceLineItems: [
			{ id: "ili_kes", invoiceId: "in_kes", currency: "KES" },
			{ id: "ili_usd", invoiceId: "in_usd", currency: "USD" },
		],
		creditNotes: [
			{
				id: "cn_kes",
				invoiceId: "in_kes",
				currency: "KES",
				refundId: "re_kes",
			},
			{
				id: "cn_usd",
				invoiceId: "in_usd",
				currency: "USD",
				refundId: "re_usd",
			},
		],
		paymentIntents: [
			{
				id: "pi_kes",
				status: "SUCCEEDED",
				amount: 1160,
				currency: "KES",
				invoiceId: "in_kes",
			},
			{
				id: "pi_usd",
				status: "SUCCEEDED",
				amount: 2000,
				currency: "USD",
				invoiceId: "in_usd",
			},
		],
		paymentAttempts: [
			{
				id: "pat_kes",
				paymentIntentId: "pi_kes",
				status: "SUCCEEDED",
				receiptId: "rcpt_kes",
				currency: "KES",
			},
			{
				id: "pat_usd",
				paymentIntentId: "pi_usd",
				status: "SUCCEEDED",
				receiptId: "rcpt_usd",
				currency: "USD",
			},
		],
		paymentReceipts: [
			{
				id: "rcpt_kes",
				paymentIntentId: "pi_kes",
				matchedInvoiceId: "in_kes",
				status: "SETTLED",
				currency: "KES",
			},
			{
				id: "rcpt_usd",
				paymentIntentId: "pi_usd",
				matchedInvoiceId: "in_usd",
				status: "SETTLED",
				currency: "USD",
			},
		],
		refunds: [
			{ id: "re_kes", paymentIntentId: "pi_kes", currency: "KES" },
			{ id: "re_usd", paymentIntentId: "pi_usd", currency: "USD" },
		],
		customerBalanceTransactions: [
			{
				id: "cbt_kes",
				customerId: "cus_1",
				currency: "KES",
				invoiceId: "in_kes",
				paymentIntentId: "pi_kes",
				refundId: "re_kes",
				paymentReceiptId: "rcpt_kes",
			},
			{
				id: "cbt_usd",
				customerId: "cus_1",
				currency: "USD",
				invoiceId: "in_usd",
				paymentIntentId: "pi_usd",
				refundId: "re_usd",
				paymentReceiptId: "rcpt_usd",
			},
		],
		ledgerLegs: [
			{
				entryGroupId: "grp_kes",
				account: "PROVIDER_CLEARING",
				direction: "DEBIT",
				amount: 1160,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_kes",
			},
			{
				entryGroupId: "grp_kes",
				account: "REVENUE",
				direction: "CREDIT",
				amount: 1160,
				currency: "KES",
				sourceType: "payment_intent",
				sourceId: "pi_kes",
			},
			{
				entryGroupId: "grp_usd",
				account: "PROVIDER_CLEARING",
				direction: "DEBIT",
				amount: 2000,
				currency: "USD",
				sourceType: "payment_intent",
				sourceId: "pi_usd",
			},
			{
				entryGroupId: "grp_usd",
				account: "REVENUE",
				direction: "CREDIT",
				amount: 2000,
				currency: "USD",
				sourceType: "payment_intent",
				sourceId: "pi_usd",
			},
		],
	});

	it("passes on a valid multi-currency KES and USD snapshot side-by-side", () => {
		const snapshot = multiCurrencySnapshot();
		expect(
			checkInvariants(snapshot, [
				perCurrencyConservation,
				noCrossCurrencyApplication,
			]),
		).toEqual([]);
		expect(checkInvariants(snapshot)).toEqual([]);
	});

	it("flags payment intent currency mismatching its invoice (via intent.invoiceId or invoice.paymentIntentId)", () => {
		const base = multiCurrencySnapshot();
		const viaIntent = noCrossCurrencyApplication.check({
			...base,
			paymentIntents: [
				{ ...base.paymentIntents![0]!, currency: "USD" },
				base.paymentIntents![1]!,
			],
		});
		expect(
			viaIntent.some(
				(v) =>
					v.invariant === "I26_NO_CROSS_CURRENCY_APPLICATION" &&
					v.detail.includes(
						"payment intent currency does not match its invoice",
					),
			),
		).toBe(true);

		const viaInvoiceOnly = noCrossCurrencyApplication.check({
			invoices: [base.invoices![0]!],
			paymentIntents: [
				{
					id: "pi_kes",
					status: "SUCCEEDED",
					amount: 1160,
					currency: "USD",
					invoiceId: null,
				},
			],
		});
		expect(viaInvoiceOnly).toHaveLength(1);
		expect(viaInvoiceOnly[0]!.evidence).toMatchObject({
			invoiceId: "in_kes",
			paymentIntentId: "pi_kes",
			invoiceCurrency: "KES",
			paymentIntentCurrency: "USD",
		});
	});

	it("flags invoice line item currency mismatching its invoice", () => {
		const base = multiCurrencySnapshot();
		const violations = noCrossCurrencyApplication.check({
			invoices: base.invoices,
			invoiceLineItems: [
				{ id: "ili_bad", invoiceId: "in_kes", currency: "USD" },
			],
		});
		expect(violations).toHaveLength(1);
		expect(violations[0]!.evidence).toEqual({
			lineItemId: "ili_bad",
			invoiceId: "in_kes",
			lineItemCurrency: "USD",
			invoiceCurrency: "KES",
		});
	});

	it("flags credit note currency mismatching its invoice or refund", () => {
		const base = multiCurrencySnapshot();
		const vsInvoice = noCrossCurrencyApplication.check({
			invoices: base.invoices,
			creditNotes: [{ id: "cn_bad", invoiceId: "in_kes", currency: "USD" }],
		});
		expect(vsInvoice).toHaveLength(1);
		expect(vsInvoice[0]!.detail).toContain("credit note");

		const vsRefund = noCrossCurrencyApplication.check({
			invoices: base.invoices,
			refunds: base.refunds,
			creditNotes: [
				{
					id: "cn_ref_bad",
					invoiceId: "in_kes",
					currency: "KES",
					refundId: "re_usd",
				},
			],
		});
		expect(vsRefund).toHaveLength(1);
		expect(vsRefund[0]!.detail).toContain("refund");
	});

	it("flags payment attempt and payment receipt currency mismatches", () => {
		const base = multiCurrencySnapshot();
		const attemptVsIntent = noCrossCurrencyApplication.check({
			paymentIntents: base.paymentIntents,
			paymentAttempts: [
				{ ...base.paymentAttempts![0]!, currency: "USD", receiptId: null },
			],
		});
		expect(attemptVsIntent).toHaveLength(1);
		expect(attemptVsIntent[0]!.detail).toContain("payment attempt");

		const attemptVsReceipt = noCrossCurrencyApplication.check({
			paymentAttempts: [{ ...base.paymentAttempts![0]!, currency: "KES" }],
			paymentReceipts: [
				{
					...base.paymentReceipts![0]!,
					currency: "USD",
					paymentIntentId: null,
					matchedInvoiceId: null,
				},
			],
		});
		expect(attemptVsReceipt).toHaveLength(1);
		expect(attemptVsReceipt[0]!.detail).toContain("payment receipt");

		const receiptVsIntentAndInvoice = noCrossCurrencyApplication.check({
			invoices: base.invoices,
			paymentIntents: base.paymentIntents,
			paymentReceipts: [{ ...base.paymentReceipts![0]!, currency: "USD" }],
		});
		expect(receiptVsIntentAndInvoice).toHaveLength(2);
	});

	it("flags refund currency mismatching its payment intent", () => {
		const base = multiCurrencySnapshot();
		const violations = noCrossCurrencyApplication.check({
			paymentIntents: base.paymentIntents,
			refunds: [{ id: "re_bad", paymentIntentId: "pi_kes", currency: "USD" }],
		});
		expect(violations).toHaveLength(1);
		expect(violations[0]!.evidence).toEqual({
			refundId: "re_bad",
			paymentIntentId: "pi_kes",
			refundCurrency: "USD",
			paymentIntentCurrency: "KES",
		});
	});

	it("flags customer balance transaction currency mismatching referenced invoice, intent, refund, or receipt", () => {
		const base = multiCurrencySnapshot();
		const violations = noCrossCurrencyApplication.check({
			invoices: base.invoices,
			paymentIntents: base.paymentIntents,
			refunds: base.refunds,
			paymentReceipts: base.paymentReceipts,
			customerBalanceTransactions: [
				{
					id: "cbt_bad",
					currency: "USD",
					invoiceId: "in_kes",
					paymentIntentId: "pi_kes",
					refundId: "re_kes",
					paymentReceiptId: "rcpt_kes",
				},
			],
		});
		expect(violations).toHaveLength(4);
		expect(
			violations.every(
				(v) => v.invariant === "I26_NO_CROSS_CURRENCY_APPLICATION",
			),
		).toBe(true);
	});

	it("flags ledger entries within the same entry group that mix currencies", () => {
		const base = multiCurrencySnapshot();
		const violations = noCrossCurrencyApplication.check({
			ledgerLegs: [
				base.ledgerLegs![0]!,
				{ ...base.ledgerLegs![1]!, currency: "USD" },
			],
		});
		expect(violations).toHaveLength(1);
		expect(violations[0]!.evidence).toEqual({
			entryGroupId: "grp_kes",
			currencies: ["KES", "USD"],
		});
	});

	it("flags balanced ledger groups whose currency differs from their referenced source object", () => {
		const base = multiCurrencySnapshot();
		const usdIntentKesLedger = noCrossCurrencyApplication.check({
			paymentIntents: base.paymentIntents,
			ledgerLegs: [
				{
					entryGroupId: "grp_mismatch_pi",
					account: "PROVIDER_CLEARING",
					direction: "DEBIT",
					amount: 2000,
					currency: "KES",
					sourceType: "payment_intent",
					sourceId: "pi_usd",
				},
				{
					entryGroupId: "grp_mismatch_pi",
					account: "REVENUE",
					direction: "CREDIT",
					amount: 2000,
					currency: "KES",
					sourceType: "payment_intent",
					sourceId: "pi_usd",
				},
			],
		});
		expect(usdIntentKesLedger).toHaveLength(2);
		expect(
			usdIntentKesLedger.every(
				(v) =>
					v.invariant === "I26_NO_CROSS_CURRENCY_APPLICATION" &&
					v.detail.includes("payment intent"),
			),
		).toBe(true);

		const usdRefundKesLedger = noCrossCurrencyApplication.check({
			refunds: base.refunds,
			ledgerLegs: [
				{
					entryGroupId: "grp_mismatch_ref",
					account: "REVENUE",
					direction: "DEBIT",
					amount: 500,
					currency: "KES",
					sourceType: "refund",
					sourceId: "re_usd",
				},
				{
					entryGroupId: "grp_mismatch_ref",
					account: "PROVIDER_CLEARING",
					direction: "CREDIT",
					amount: 500,
					currency: "KES",
					sourceType: "refund",
					sourceId: "re_usd",
				},
			],
		});
		expect(usdRefundKesLedger).toHaveLength(2);
		expect(usdRefundKesLedger.every((v) => v.detail.includes("refund"))).toBe(
			true,
		);

		const otherSources = noCrossCurrencyApplication.check({
			invoices: base.invoices,
			creditNotes: base.creditNotes,
			customerBalanceTransactions: base.customerBalanceTransactions,
			payouts: [{ id: "po_usd", currency: "USD" }],
			subscriptions: [{ id: "sub_usd", currency: "USD" }],
			ledgerLegs: [
				{
					entryGroupId: "grp_inv",
					account: "CUSTOMER_RECEIVABLE",
					direction: "DEBIT",
					amount: 100,
					currency: "KES",
					sourceType: "invoice",
					sourceId: "in_usd",
				},
				{
					entryGroupId: "grp_inv",
					account: "REVENUE",
					direction: "CREDIT",
					amount: 100,
					currency: "KES",
					sourceType: "invoice",
					sourceId: "in_usd",
					invoiceId: "in_usd",
				},
				{
					entryGroupId: "grp_cn",
					account: "REVENUE",
					direction: "DEBIT",
					amount: 100,
					currency: "KES",
					sourceType: "credit_note",
					sourceId: "cn_usd",
				},
				{
					entryGroupId: "grp_cn",
					account: "CUSTOMER_RECEIVABLE",
					direction: "CREDIT",
					amount: 100,
					currency: "KES",
					sourceType: "credit_note",
					sourceId: "cn_usd",
				},
				{
					entryGroupId: "grp_cbt",
					account: "CUSTOMER_BALANCE",
					direction: "DEBIT",
					amount: 100,
					currency: "KES",
					sourceType: "customer_balance_transaction",
					sourceId: "cbt_usd",
				},
				{
					entryGroupId: "grp_cbt",
					account: "REVENUE",
					direction: "CREDIT",
					amount: 100,
					currency: "KES",
					sourceType: "customer_balance_transaction",
					sourceId: "cbt_usd",
				},
				{
					entryGroupId: "grp_po",
					account: "PAYOUTS_PAYABLE",
					direction: "DEBIT",
					amount: 100,
					currency: "KES",
					sourceType: "payout",
					sourceId: "po_usd",
				},
				{
					entryGroupId: "grp_po",
					account: "PROVIDER_PAYOUT_FLOAT",
					direction: "CREDIT",
					amount: 100,
					currency: "KES",
					sourceType: "payout",
					sourceId: "po_usd",
				},
			],
		});
		expect(otherSources).toHaveLength(8);

		const cbtPayoutAndSub = noCrossCurrencyApplication.check({
			payouts: [{ id: "po_usd", currency: "USD" }],
			subscriptions: [{ id: "sub_usd", currency: "USD" }],
			customerBalanceTransactions: [
				{
					id: "cbt_mismatch",
					currency: "KES",
					payoutId: "po_usd",
					subscriptionId: "sub_usd",
				},
			],
		});
		expect(cbtPayoutAndSub).toHaveLength(2);
	});

	it("does not emit duplicate I1_CONSERVATION violations when running ALL_INVARIANTS", () => {
		const violations = checkInvariants({
			ledgerLegs: [
				{ ...validLedger[0]!, amount: 1500 },
				{ ...validLedger[1]!, amount: 1400 },
			],
		});
		const i1Violations = violations.filter(
			(v) => v.invariant === "I1_CONSERVATION",
		);
		expect(i1Violations).toHaveLength(1);
	});
});

describe("exact reconciliation beyond the safe aggregate range", () => {
	it.each(["cash", "accrual"] as const)(
		"detects a one-unit %s VAT deficit",
		(vatBasis) => {
			const leg = (
				direction: LedgerLeg["direction"],
				amount: number,
			): LedgerLeg => ({
				entryGroupId: "vat",
				currency: "KES",
				direction,
				amount,
				account: "VAT_PAYABLE",
				sourceId: "source",
				sourceType: direction === "CREDIT" ? "payment_intent" : "refund",
				vatBasis,
			});
			const ledgerLegs = [
				leg("CREDIT", Number.MAX_SAFE_INTEGER),
				leg("CREDIT", 1),
				leg("DEBIT", Number.MAX_SAFE_INTEGER),
				leg("DEBIT", 2),
			];
			for (const invariant of [
				taxLiability,
				vatBasis === "cash" ? vatConservationCash : vatConservationAccrual,
			]) {
				const violations = invariant.check({ ledgerLegs });
				expect(violations).toContainEqual(
					expect.objectContaining({
						evidence: expect.objectContaining({
							balance: -1,
							debited: "9007199254740993",
						}),
					}),
				);
				expect(() => JSON.stringify(violations)).not.toThrow();
			}
		},
	);
	it("nets only corrections in the allocation currency before comparing to the receipt", () => {
		const row = {
			receiptId: "r",
			paymentIntentId: "p",
			currency: "KES",
			attemptId: null,
		};
		expect(
			receiptAllocationsMatch.check({
				paymentReceipts: [
					{
						id: "r",
						paymentIntentId: "p",
						status: "SETTLED",
						settledAmount: Number.MAX_SAFE_INTEGER,
						settledCurrency: "KES",
					},
				],
				paymentReceiptAllocations: [
					{ ...row, amount: Number.MAX_SAFE_INTEGER },
					{ ...row, amount: 2 },
				],
				correctionCredits: [
					{ refundId: "a", paymentIntentId: "p", currency: "KES", amount: 2 },
					{ refundId: "b", paymentIntentId: "p", currency: "USD", amount: 1 },
				],
			}),
		).toEqual([]);
	});
});
