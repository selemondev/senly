import type {
	Cell,
	Column,
	Customer,
	DbTable,
	Delivery,
	Invoice,
	InvoiceLine,
	LogLine,
	Meter,
	Money,
	PlanNode,
	SavedQuery,
	StudioEvent,
	Subscription,
	UsageEvent,
} from "./types";

type CollectionMethod = "CHARGE_AUTOMATICALLY" | "SEND_INVOICE";

type Json =
	| string
	| number
	| boolean
	| null
	| readonly Json[]
	| { readonly [k: string]: Json };

const API_VERSION = "2026-08-27";
const API_ENDPOINT = "https://api.duka.example/webhooks/senly";
const ANALYTICS_ENDPOINT = "https://hooks.example.com/senly/analytics";

/** Delivery timestamps follow `WEBHOOK_RETRY_SCHEDULE_SECONDS` in `packages/senly/src/queue/constant.ts`, ±25% jitter. */
const MAX_WEBHOOK_ATTEMPTS = 9;

const kes = (amount: number): Money => ({ amount, currency: "KES" });

/** The uuid a public id wraps, which is what the database row stores. */
export function physicalId(id: string): string {
	const underscore = id.indexOf("_");
	return underscore === -1 ? id : id.slice(underscore + 1);
}

/** A deterministic uuid for a related row the fixture does not model, e.g. a payment method. */
const relatedUuid = (id: string, head: string): string =>
	`${head}${physicalId(id).slice(8)}`;

const unix = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

const addMs = (iso: string, ms: number): string =>
	new Date(Date.parse(iso) + ms).toISOString();

const col = (name: string, type: string): Column => ({ name, type });

const lineAmount = (line: InvoiceLine): number =>
	line.quantity * line.unitAmount.amount;

function splitName(name: string): { first: string; last: string | null } {
	const space = name.indexOf(" ");
	return space === -1
		? { first: name, last: null }
		: { first: name.slice(0, space), last: name.slice(space + 1) };
}

interface CustomerSeed extends Customer {
	externalId: string;
}

const RUTH = "cus_40010000-0001-4000-8000-00000013a7c2";
const BRIAN = "cus_40010000-0002-4000-8000-00000021b4e9";
const WANJIRU = "cus_40010000-0003-4000-8000-0000002f05d1";
const KEVIN = "cus_40010000-0004-4000-8000-0000003a62f8";
const AMINA = "cus_40010000-0005-4000-8000-00000044d913";
const PETER = "cus_40010000-0006-4000-8000-0000004b7e0a";
const GRACE = "cus_40010000-0007-4000-8000-000000550c6d";
const DANIEL = "cus_40010000-0008-4000-8000-0000005f93b4";

const CUSTOMER_SEEDS: readonly CustomerSeed[] = [
	{
		id: RUTH,
		name: "Ruth Achieng",
		email: "ruth.achieng@example.com",
		phone: "+254712408315",
		externalId: "user_1001",
		createdAt: "2026-10-01T07:12:04.000Z",
	},
	{
		id: BRIAN,
		name: "Brian Otieno",
		email: "brian.otieno@example.com",
		phone: "+254722913407",
		externalId: "user_1002",
		createdAt: "2026-10-02T09:28:51.000Z",
	},
	{
		id: WANJIRU,
		name: "Wanjiru Kamau",
		email: "wanjiru.kamau@example.com",
		phone: "+254733150628",
		externalId: "user_1003",
		createdAt: "2026-10-01T07:58:16.000Z",
	},
	{
		id: KEVIN,
		name: "Kevin Mwangi",
		email: "kevin.mwangi@example.com",
		phone: "+254701776240",
		externalId: "user_1004",
		createdAt: "2026-10-08T13:38:47.000Z",
	},
	{
		id: AMINA,
		name: "Amina Hassan",
		email: "amina.hassan@example.com",
		phone: "+254745302981",
		externalId: "user_1005",
		createdAt: "2026-10-03T11:03:37.000Z",
	},
	{
		id: PETER,
		name: "Peter Kiprono",
		email: "peter.kiprono@example.com",
		phone: "+254768041559",
		externalId: "user_1006",
		createdAt: "2026-10-01T11:55:20.000Z",
	},
	{
		id: GRACE,
		name: "Grace Njeri",
		email: "grace.njeri@example.com",
		phone: "+254790624173",
		externalId: "user_1007",
		createdAt: "2026-10-04T14:16:45.000Z",
	},
	{
		id: DANIEL,
		name: "Daniel Mutua",
		email: "daniel.mutua@example.com",
		phone: "+254711587036",
		externalId: "user_1008",
		createdAt: "2026-10-02T14:51:09.000Z",
	},
	{
		id: "cus_40010000-0009-4000-8000-000000682e17",
		name: "Faith Wambui",
		email: "faith.wambui@example.com",
		phone: "+254726093518",
		externalId: "user_1009",
		createdAt: "2026-10-03T15:42:11.000Z",
	},
	{
		id: "cus_40010000-000a-4000-8000-0000007115a8",
		name: "Samuel Kiptoo",
		email: "samuel.kiptoo@example.com",
		phone: "+254757314062",
		externalId: "user_1010",
		createdAt: "2026-10-04T09:05:48.000Z",
	},
	{
		id: "cus_40010000-000b-4000-8000-0000007bc049",
		name: "Mercy Akinyi",
		email: "mercy.akinyi@example.com",
		phone: "+254708265941",
		externalId: "user_1011",
		createdAt: "2026-10-05T12:31:27.000Z",
	},
	{
		id: "cus_40010000-000c-4000-8000-00000084d27b",
		name: "Joseph Omondi",
		email: "joseph.omondi@example.com",
		phone: "+254795140736",
		externalId: "user_1012",
		createdAt: "2026-10-06T16:20:05.000Z",
	},
	{
		id: "cus_40010000-000d-4000-8000-0000008e61f3",
		name: "Esther Chebet",
		email: "esther.chebet@example.com",
		phone: "+254729861054",
		externalId: "user_1013",
		createdAt: "2026-10-07T08:47:39.000Z",
	},
	{
		id: "cus_40010000-000e-4000-8000-000000973a0c",
		name: "Collins Mutiso",
		email: "collins.mutiso@example.com",
		phone: "+254741637290",
		externalId: "user_1014",
		createdAt: "2026-10-07T19:13:52.000Z",
	},
];

export const CUSTOMERS: readonly Customer[] = CUSTOMER_SEEDS.map((seed) => ({
	id: seed.id,
	name: seed.name,
	email: seed.email,
	phone: seed.phone,
	createdAt: seed.createdAt,
}));

function seedAt<T>(list: readonly T[], index: number): T {
	const item = list[index];
	if (item === undefined) throw new Error(`Fixture index ${index} is missing`);
	return item;
}

export const FEATURED_CUSTOMER: Customer = seedAt(CUSTOMERS, 0);

function customerSeed(id: string): CustomerSeed {
	const seed = CUSTOMER_SEEDS.find((customer) => customer.id === id);
	if (seed === undefined) throw new Error(`Unknown fixture customer ${id}`);
	return seed;
}

interface SubscriptionSeed extends Subscription {
	periodStart: string;
	trial: boolean;
	collection: CollectionMethod;
	createdAt: string;
	updatedAt: string;
}

const SUB_RUTH = "sub_40030000-0001-4000-8000-0000004c19a0";
const SUB_BRIAN = "sub_40030000-0002-4000-8000-00000052e7b4";
const SUB_WANJIRU = "sub_40030000-0003-4000-8000-0000005d3a18";
const SUB_KEVIN = "sub_40030000-0004-4000-8000-00000061f2c7";
const SUB_AMINA = "sub_40030000-0005-4000-8000-0000006a0b53";
const SUB_PETER = "sub_40030000-0006-4000-8000-00000073c8e6";

const SUBSCRIPTION_SEEDS: readonly SubscriptionSeed[] = [
	{
		id: SUB_RUTH,
		customerId: RUTH,
		plan: "Growth",
		price: kes(490000),
		interval: "month",
		status: "ACTIVE",
		periodStart: "2026-10-01T07:20:31.000Z",
		currentPeriodEnd: "2026-11-01T07:20:31.000Z",
		trial: false,
		canceledAt: null,
		collection: "SEND_INVOICE",
		createdAt: "2026-10-01T07:20:31.000Z",
		updatedAt: "2026-10-01T07:20:31.000Z",
	},
	{
		id: SUB_BRIAN,
		customerId: BRIAN,
		plan: "Starter",
		price: kes(150000),
		interval: "month",
		status: "ACTIVE",
		periodStart: "2026-10-02T09:31:12.000Z",
		currentPeriodEnd: "2026-11-02T09:31:12.000Z",
		trial: false,
		canceledAt: null,
		collection: "CHARGE_AUTOMATICALLY",
		createdAt: "2026-10-02T09:31:12.000Z",
		updatedAt: "2026-10-02T09:34:02.000Z",
	},
	{
		id: SUB_WANJIRU,
		customerId: WANJIRU,
		plan: "Scale",
		price: kes(1200000),
		interval: "month",
		status: "PAST_DUE",
		periodStart: "2026-10-01T08:00:00.000Z",
		currentPeriodEnd: "2026-11-01T08:00:00.000Z",
		trial: false,
		canceledAt: null,
		collection: "CHARGE_AUTOMATICALLY",
		createdAt: "2026-10-01T08:00:00.000Z",
		updatedAt: "2026-10-04T08:00:12.000Z",
	},
	{
		id: SUB_KEVIN,
		customerId: KEVIN,
		plan: "Growth",
		price: kes(490000),
		interval: "month",
		status: "TRIALING",
		periodStart: "2026-10-08T13:40:10.000Z",
		currentPeriodEnd: "2026-10-22T13:40:10.000Z",
		trial: true,
		canceledAt: null,
		collection: "CHARGE_AUTOMATICALLY",
		createdAt: "2026-10-08T13:40:10.000Z",
		updatedAt: "2026-10-08T13:40:10.000Z",
	},
	{
		id: SUB_AMINA,
		customerId: AMINA,
		plan: "Growth",
		price: kes(4900000),
		interval: "year",
		status: "ACTIVE",
		periodStart: "2026-10-03T11:05:02.000Z",
		currentPeriodEnd: "2027-10-03T11:05:02.000Z",
		trial: false,
		canceledAt: null,
		collection: "CHARGE_AUTOMATICALLY",
		createdAt: "2026-10-03T11:05:02.000Z",
		updatedAt: "2026-10-03T11:07:45.000Z",
	},
	{
		id: SUB_PETER,
		customerId: PETER,
		plan: "Starter",
		price: kes(150000),
		interval: "month",
		status: "CANCELED",
		periodStart: "2026-10-01T12:00:00.000Z",
		currentPeriodEnd: "2026-11-01T12:00:00.000Z",
		trial: false,
		canceledAt: "2026-10-05T08:40:19.000Z",
		collection: "CHARGE_AUTOMATICALLY",
		createdAt: "2026-10-01T12:00:00.000Z",
		updatedAt: "2026-10-05T08:40:19.000Z",
	},
];

export const SUBSCRIPTIONS: readonly Subscription[] = SUBSCRIPTION_SEEDS.map(
	(seed) => ({
		id: seed.id,
		customerId: seed.customerId,
		plan: seed.plan,
		price: seed.price,
		interval: seed.interval,
		status: seed.status,
		currentPeriodEnd: seed.currentPeriodEnd,
		canceledAt: seed.canceledAt,
	}),
);

function subscriptionSeed(id: string): SubscriptionSeed {
	const seed = SUBSCRIPTION_SEEDS.find(
		(subscription) => subscription.id === id,
	);
	if (seed === undefined) throw new Error(`Unknown fixture subscription ${id}`);
	return seed;
}

const paymentMethodUuid = (subscription: SubscriptionSeed): string | null =>
	subscription.collection === "CHARGE_AUTOMATICALLY"
		? relatedUuid(subscription.id, "40070000")
		: null;

interface InvoiceSeed extends Omit<Invoice, "subtotal" | "tax" | "total"> {
	periodStart: string | null;
	periodEnd: string | null;
	paymentIntentId: string | null;
	collection: CollectionMethod;
	attemptCount: number;
	nextPaymentAttempt: string | null;
	finalizedAt: string | null;
	voidedAt: string | null;
	updatedAt: string;
}

const PI_BRIAN = "pi_40050000-0001-4000-8000-0000003b6e15";
const PI_WANJIRU = "pi_40050000-0002-4000-8000-0000003c1d27";
const PI_AMINA = "pi_40050000-0003-4000-8000-0000004a7f82";
const PI_PETER = "pi_40050000-0004-4000-8000-0000004e08d3";

const INVOICE_SEEDS: readonly InvoiceSeed[] = [
	{
		id: "in_40060000-0004-4000-8000-000000634e19",
		number: "INV-D41F5B28",
		customerId: KEVIN,
		subscriptionId: SUB_KEVIN,
		status: "DRAFT",
		lines: [
			{ description: "Growth plan", quantity: 1, unitAmount: kes(490000) },
		],
		periodStart: "2026-10-22T13:40:10.000Z",
		periodEnd: "2026-11-22T13:40:10.000Z",
		dueAt: "2026-10-22T13:40:10.000Z",
		paymentIntentId: null,
		collection: "CHARGE_AUTOMATICALLY",
		attemptCount: 0,
		nextPaymentAttempt: null,
		finalizedAt: null,
		paidAt: null,
		voidedAt: null,
		createdAt: "2026-10-08T13:40:11.000Z",
		updatedAt: "2026-10-08T13:40:11.000Z",
	},
	{
		id: "in_40060000-0007-4000-8000-00000079b1e5",
		number: "INV-B05E7D16",
		customerId: GRACE,
		subscriptionId: null,
		status: "OPEN",
		lines: [
			{ description: "Setup fee", quantity: 1, unitAmount: kes(250000) },
			{ description: "Data migration", quantity: 2, unitAmount: kes(100000) },
		],
		periodStart: null,
		periodEnd: null,
		dueAt: "2026-10-18T14:21:03.000Z",
		paymentIntentId: null,
		collection: "SEND_INVOICE",
		attemptCount: 0,
		nextPaymentAttempt: null,
		finalizedAt: "2026-10-04T14:21:03.000Z",
		paidAt: null,
		voidedAt: null,
		createdAt: "2026-10-04T14:20:12.000Z",
		updatedAt: "2026-10-04T14:21:03.000Z",
	},
	{
		id: "in_40060000-0005-4000-8000-0000006c92b0",
		number: "INV-61C0E8A5",
		customerId: AMINA,
		subscriptionId: SUB_AMINA,
		status: "PAID",
		lines: [
			{
				description: "Growth plan (yearly)",
				quantity: 1,
				unitAmount: kes(4900000),
			},
		],
		periodStart: "2026-10-03T11:05:02.000Z",
		periodEnd: "2027-10-03T11:05:02.000Z",
		dueAt: "2026-10-03T11:05:04.000Z",
		paymentIntentId: PI_AMINA,
		collection: "CHARGE_AUTOMATICALLY",
		attemptCount: 1,
		nextPaymentAttempt: null,
		finalizedAt: "2026-10-03T11:05:04.000Z",
		paidAt: "2026-10-03T11:07:45.000Z",
		voidedAt: null,
		createdAt: "2026-10-03T11:05:03.000Z",
		updatedAt: "2026-10-03T11:07:45.000Z",
	},
	{
		id: "in_40060000-0008-4000-8000-0000007f4a38",
		number: "INV-9C3D2E70",
		customerId: DANIEL,
		subscriptionId: null,
		status: "VOID",
		lines: [
			{ description: "Consulting hours", quantity: 4, unitAmount: kes(300000) },
		],
		periodStart: null,
		periodEnd: null,
		dueAt: "2026-10-16T15:01:10.000Z",
		paymentIntentId: null,
		collection: "SEND_INVOICE",
		attemptCount: 0,
		nextPaymentAttempt: null,
		finalizedAt: "2026-10-02T15:01:10.000Z",
		paidAt: null,
		voidedAt: "2026-10-08T13:58:20.000Z",
		createdAt: "2026-10-02T15:00:00.000Z",
		updatedAt: "2026-10-08T13:58:20.000Z",
	},
	{
		id: "in_40060000-0001-4000-8000-000000412f6c",
		number: "INV-3E91B07D",
		customerId: BRIAN,
		subscriptionId: SUB_BRIAN,
		status: "PAID",
		lines: [
			{ description: "Starter plan", quantity: 1, unitAmount: kes(150000) },
		],
		periodStart: "2026-10-02T09:31:12.000Z",
		periodEnd: "2026-11-02T09:31:12.000Z",
		dueAt: "2026-10-02T09:31:14.000Z",
		paymentIntentId: PI_BRIAN,
		collection: "CHARGE_AUTOMATICALLY",
		attemptCount: 1,
		nextPaymentAttempt: null,
		finalizedAt: "2026-10-02T09:31:14.000Z",
		paidAt: "2026-10-02T09:34:02.000Z",
		voidedAt: null,
		createdAt: "2026-10-02T09:31:13.000Z",
		updatedAt: "2026-10-02T09:34:02.000Z",
	},
	{
		id: "in_40060000-0006-4000-8000-000000702d4b",
		number: "INV-27F9A3C0",
		customerId: PETER,
		subscriptionId: SUB_PETER,
		status: "PAID",
		lines: [
			{ description: "Starter plan", quantity: 1, unitAmount: kes(150000) },
		],
		periodStart: "2026-10-01T12:00:00.000Z",
		periodEnd: "2026-11-01T12:00:00.000Z",
		dueAt: "2026-10-01T12:00:02.000Z",
		paymentIntentId: PI_PETER,
		collection: "CHARGE_AUTOMATICALLY",
		attemptCount: 1,
		nextPaymentAttempt: null,
		finalizedAt: "2026-10-01T12:00:02.000Z",
		paidAt: "2026-10-01T12:02:37.000Z",
		voidedAt: null,
		createdAt: "2026-10-01T12:00:01.000Z",
		updatedAt: "2026-10-01T12:02:37.000Z",
	},
	{
		id: "in_40060000-0002-4000-8000-00000047d0a2",
		number: "INV-8A24C6F3",
		customerId: WANJIRU,
		subscriptionId: SUB_WANJIRU,
		status: "OPEN",
		lines: [
			{ description: "Scale plan", quantity: 1, unitAmount: kes(1200000) },
		],
		periodStart: "2026-10-01T08:00:00.000Z",
		periodEnd: "2026-11-01T08:00:00.000Z",
		dueAt: "2026-10-04T08:00:00.000Z",
		paymentIntentId: PI_WANJIRU,
		collection: "CHARGE_AUTOMATICALLY",
		attemptCount: 3,
		nextPaymentAttempt: "2026-10-09T08:00:00.000Z",
		finalizedAt: "2026-10-01T08:00:02.000Z",
		paidAt: null,
		voidedAt: null,
		createdAt: "2026-10-01T08:00:01.000Z",
		updatedAt: "2026-10-04T08:00:12.000Z",
	},
	{
		id: "in_40060000-0003-4000-8000-0000005b8d83",
		number: "INV-0C7E19A4",
		customerId: RUTH,
		subscriptionId: SUB_RUTH,
		status: "OPEN",
		lines: [
			{ description: "Growth plan", quantity: 1, unitAmount: kes(490000) },
			{ description: "Additional seats", quantity: 3, unitAmount: kes(50000) },
		],
		periodStart: "2026-10-01T07:20:31.000Z",
		periodEnd: "2026-11-01T07:20:31.000Z",
		dueAt: "2026-10-15T07:21:10.000Z",
		paymentIntentId: null,
		collection: "SEND_INVOICE",
		attemptCount: 0,
		nextPaymentAttempt: null,
		finalizedAt: "2026-10-01T07:21:10.000Z",
		paidAt: null,
		voidedAt: null,
		createdAt: "2026-10-01T07:21:09.000Z",
		updatedAt: "2026-10-01T07:21:10.000Z",
	},
];

const invoiceSubtotal = (seed: Pick<InvoiceSeed, "lines">): number =>
	seed.lines.reduce((sum, line) => sum + lineAmount(line), 0);

export const INVOICES: readonly Invoice[] = INVOICE_SEEDS.map((seed) => {
	const subtotal = kes(invoiceSubtotal(seed));
	const tax = kes(0);
	return {
		id: seed.id,
		number: seed.number,
		customerId: seed.customerId,
		subscriptionId: seed.subscriptionId,
		status: seed.status,
		subtotal,
		tax,
		total: kes(subtotal.amount + tax.amount),
		lines: seed.lines,
		dueAt: seed.dueAt,
		paidAt: seed.paidAt,
		createdAt: seed.createdAt,
	};
});

function invoiceById(id: string): Invoice {
	const invoice = INVOICES.find((candidate) => candidate.id === id);
	if (invoice === undefined) throw new Error(`Unknown fixture invoice ${id}`);
	return invoice;
}

const INV_RUTH = invoiceById("in_40060000-0003-4000-8000-0000005b8d83");
const INV_BRIAN = invoiceById("in_40060000-0001-4000-8000-000000412f6c");
const INV_AMINA = invoiceById("in_40060000-0005-4000-8000-0000006c92b0");
const INV_DANIEL = invoiceById("in_40060000-0008-4000-8000-0000007f4a38");

const amountPaid = (invoice: Invoice): number =>
	invoice.status === "PAID" ? invoice.total.amount : 0;

const amountDue = (invoice: Invoice): number =>
	invoice.status === "VOID" ? 0 : invoice.total.amount - amountPaid(invoice);

function invoiceObject(invoice: Invoice) {
	return {
		id: invoice.id,
		object: "invoice",
		number: invoice.number,
		customer_id: invoice.customerId,
		subscription_id: invoice.subscriptionId,
		status: invoice.status,
		total: invoice.total.amount,
		amount_paid: amountPaid(invoice),
		amount_due: amountDue(invoice),
		currency: invoice.total.currency,
		due_date: unix(invoice.dueAt),
	};
}

function subscriptionObject(id: string) {
	const seed = subscriptionSeed(id);
	return {
		id: seed.id,
		object: "subscription",
		customer_id: seed.customerId,
		status: seed.status,
		current_period_start: unix(seed.periodStart),
		current_period_end: unix(seed.currentPeriodEnd),
		canceled_at: seed.canceledAt === null ? null : unix(seed.canceledAt),
		collection_method: seed.collection,
	};
}

function customerObject(id: string) {
	const seed = customerSeed(id);
	return {
		id: seed.id,
		object: "customer",
		email: seed.email,
		external_id: seed.externalId,
		created_at: unix(seed.createdAt),
	};
}

function studioEvent(
	id: string,
	type: string,
	objectId: string,
	createdAt: string,
	object: Json,
): StudioEvent {
	return {
		id,
		type,
		objectId,
		createdAt,
		payload: JSON.stringify(
			{
				id,
				object: "event",
				type,
				api_version: API_VERSION,
				created_at: unix(createdAt),
				data: { object },
			},
			null,
			2,
		),
	};
}

export const EVENTS: readonly StudioEvent[] = [
	studioEvent(
		"evt_40080000-000a-4000-8000-0000008e51c4",
		"invoice.voided",
		INV_DANIEL.id,
		"2026-10-08T13:58:20.000Z",
		invoiceObject(INV_DANIEL),
	),
	studioEvent(
		"evt_40080000-0009-4000-8000-0000008b27f0",
		"subscription.created",
		SUB_KEVIN,
		"2026-10-08T13:40:10.000Z",
		subscriptionObject(SUB_KEVIN),
	),
	studioEvent(
		"evt_40080000-0008-4000-8000-00000087d9a3",
		"subscription.canceled",
		SUB_PETER,
		"2026-10-05T08:40:19.000Z",
		subscriptionObject(SUB_PETER),
	),
	studioEvent(
		"evt_40080000-0007-4000-8000-000000846b15",
		"subscription.updated",
		SUB_WANJIRU,
		"2026-10-04T08:00:12.000Z",
		subscriptionObject(SUB_WANJIRU),
	),
	studioEvent(
		"evt_40080000-0006-4000-8000-00000080f2de",
		"invoice.paid",
		INV_AMINA.id,
		"2026-10-03T11:07:45.000Z",
		invoiceObject(INV_AMINA),
	),
	studioEvent(
		"evt_40080000-0005-4000-8000-0000007d8c61",
		"invoice.paid",
		INV_BRIAN.id,
		"2026-10-02T09:34:02.000Z",
		invoiceObject(INV_BRIAN),
	),
	studioEvent(
		"evt_40080000-0004-4000-8000-0000007a1e47",
		"payment_intent.succeeded",
		PI_BRIAN,
		"2026-10-02T09:33:58.000Z",
		{
			id: PI_BRIAN,
			object: "payment_intent",
			customer_id: BRIAN,
			amount: INV_BRIAN.total.amount,
			currency: INV_BRIAN.total.currency,
			status: "SUCCEEDED",
		},
	),
	studioEvent(
		"evt_40080000-0003-4000-8000-00000076b0f9",
		"invoice.finalized",
		INV_RUTH.id,
		"2026-10-01T07:21:10.000Z",
		invoiceObject(INV_RUTH),
	),
	studioEvent(
		"evt_40080000-0002-4000-8000-000000734a82",
		"subscription.created",
		SUB_RUTH,
		"2026-10-01T07:20:31.000Z",
		subscriptionObject(SUB_RUTH),
	),
	studioEvent(
		"evt_40080000-0001-4000-8000-0000006fd36c",
		"customer.created",
		RUTH,
		"2026-10-01T07:12:04.000Z",
		customerObject(RUTH),
	),
];

function eventById(id: string): StudioEvent {
	const event = EVENTS.find((candidate) => candidate.id === id);
	if (event === undefined) throw new Error(`Unknown fixture event ${id}`);
	return event;
}

interface DeliverySeed extends Omit<Delivery, "eventType"> {
	endpointId: string;
	nextRetryAt: string | null;
}

const API_ENDPOINT_ID = "we_40090000-0001-4000-8000-000000a1d203";
const ANALYTICS_ENDPOINT_ID = "we_40090000-0002-4000-8000-000000a5e7b8";

const DELIVERY_SEEDS: readonly DeliverySeed[] = [
	{
		id: "whd_400a0000-0007-4000-8000-000000a9f6c1",
		eventId: "evt_40080000-000a-4000-8000-0000008e51c4",
		endpointId: ANALYTICS_ENDPOINT_ID,
		url: ANALYTICS_ENDPOINT,
		status: "PENDING",
		attempts: 0,
		statusCode: null,
		responseTimeMs: null,
		responseBody: null,
		trigger: "SYSTEM",
		nextRetryAt: null,
		createdAt: "2026-10-08T13:58:21.000Z",
		lastAttemptAt: "2026-10-08T13:58:21.000Z",
	},
	{
		id: "whd_400a0000-0006-4000-8000-000000a6b38e",
		eventId: "evt_40080000-0009-4000-8000-0000008b27f0",
		endpointId: API_ENDPOINT_ID,
		url: API_ENDPOINT,
		status: "PENDING",
		attempts: 2,
		statusCode: 503,
		responseTimeMs: 37,
		responseBody: "Service Unavailable",
		trigger: "SYSTEM",
		nextRetryAt: "2026-10-08T14:14:51.000Z",
		createdAt: "2026-10-08T13:40:11.000Z",
		lastAttemptAt: "2026-10-08T13:45:23.000Z",
	},
	{
		id: "whd_400a0000-0005-4000-8000-000000a2e95d",
		eventId: "evt_40080000-0007-4000-8000-000000846b15",
		endpointId: API_ENDPOINT_ID,
		url: API_ENDPOINT,
		status: "FAILED",
		attempts: MAX_WEBHOOK_ATTEMPTS,
		statusCode: 502,
		responseTimeMs: 61,
		responseBody: "<html><body><h1>502 Bad Gateway</h1></body></html>",
		trigger: "SYSTEM",
		nextRetryAt: null,
		createdAt: "2026-10-04T08:00:13.000Z",
		lastAttemptAt: "2026-10-07T07:09:39.000Z",
	},
	{
		id: "whd_400a0000-0004-4000-8000-0000009fd472",
		eventId: "evt_40080000-0006-4000-8000-00000080f2de",
		endpointId: API_ENDPOINT_ID,
		url: API_ENDPOINT,
		status: "SUCCEEDED",
		attempts: 1,
		statusCode: 200,
		responseTimeMs: 131,
		responseBody: '{"received":true}',
		trigger: "SYSTEM",
		nextRetryAt: null,
		createdAt: "2026-10-03T11:07:46.000Z",
		lastAttemptAt: "2026-10-03T11:07:46.000Z",
	},
	{
		id: "whd_400a0000-0002-4000-8000-0000009c3e57",
		eventId: "evt_40080000-0005-4000-8000-0000007d8c61",
		endpointId: API_ENDPOINT_ID,
		url: API_ENDPOINT,
		status: "FAILED",
		attempts: MAX_WEBHOOK_ATTEMPTS,
		statusCode: 500,
		responseTimeMs: 1840,
		responseBody:
			'{"error":"order_not_found","message":"No order matches invoice INV-3E91B07D"}',
		trigger: "SYSTEM",
		nextRetryAt: null,
		createdAt: "2026-10-02T09:34:03.000Z",
		lastAttemptAt: "2026-10-05T09:04:19.000Z",
	},
	{
		id: "whd_400a0000-0003-4000-8000-0000009e0b19",
		eventId: "evt_40080000-0005-4000-8000-0000007d8c61",
		endpointId: ANALYTICS_ENDPOINT_ID,
		url: ANALYTICS_ENDPOINT,
		status: "SUCCEEDED",
		attempts: 1,
		statusCode: 200,
		responseTimeMs: 88,
		responseBody: '{"ok":true}',
		trigger: "SYSTEM",
		nextRetryAt: null,
		createdAt: "2026-10-02T09:34:02.000Z",
		lastAttemptAt: "2026-10-02T09:34:02.000Z",
	},
	{
		id: "whd_400a0000-0001-4000-8000-000000981d6a",
		eventId: "evt_40080000-0003-4000-8000-00000076b0f9",
		endpointId: API_ENDPOINT_ID,
		url: API_ENDPOINT,
		status: "SUCCEEDED",
		attempts: 1,
		statusCode: 200,
		responseTimeMs: 142,
		responseBody: '{"received":true}',
		trigger: "SYSTEM",
		nextRetryAt: null,
		createdAt: "2026-10-01T07:21:11.000Z",
		lastAttemptAt: "2026-10-01T07:21:11.000Z",
	},
];

export const DELIVERIES: readonly Delivery[] = DELIVERY_SEEDS.map((seed) => ({
	id: seed.id,
	eventId: seed.eventId,
	eventType: eventById(seed.eventId).type,
	url: seed.url,
	status: seed.status,
	attempts: seed.attempts,
	statusCode: seed.statusCode,
	responseTimeMs: seed.responseTimeMs,
	responseBody: seed.responseBody,
	trigger: seed.trigger,
	createdAt: seed.createdAt,
	lastAttemptAt: seed.lastAttemptAt,
}));

function deliveryById(id: string): Delivery {
	const delivery = DELIVERIES.find((candidate) => candidate.id === id);
	if (delivery === undefined) throw new Error(`Unknown fixture delivery ${id}`);
	return delivery;
}

export const FAILED_DELIVERY: Delivery = deliveryById(
	"whd_400a0000-0002-4000-8000-0000009c3e57",
);

interface MeterSeed extends Meter {
	slug: string;
}

const METER_SEEDS: readonly MeterSeed[] = [
	{
		id: "mtr_400c0000-0001-4000-8000-000000b2c5e1",
		name: "API calls",
		slug: "api-calls",
		eventName: "api.call",
		aggregation: "sum",
		property: "quantity",
		active: true,
		createdAt: "2026-10-01T07:30:00.000Z",
	},
	{
		id: "mtr_400c0000-0002-4000-8000-000000b6f019",
		name: "SMS sent",
		slug: "sms-sent",
		eventName: "sms.sent",
		aggregation: "count",
		property: null,
		active: true,
		createdAt: "2026-10-02T10:12:00.000Z",
	},
	{
		id: "mtr_400c0000-0003-4000-8000-000000ba3d74",
		name: "Active seats",
		slug: "active-seats",
		eventName: "seat.changed",
		aggregation: "max",
		property: "seats",
		active: false,
		createdAt: "2026-10-05T09:00:00.000Z",
	},
];

export const METERS: readonly Meter[] = METER_SEEDS.map((seed) => ({
	id: seed.id,
	name: seed.name,
	eventName: seed.eventName,
	aggregation: seed.aggregation,
	property: seed.property,
	active: seed.active,
	createdAt: seed.createdAt,
}));

export const FEATURED_METER: Meter = seedAt(METERS, 0);

const usageEvent = (
	id: string,
	customerId: string,
	quantity: number,
	timestamp: string,
): UsageEvent => ({
	id,
	meterId: FEATURED_METER.id,
	customerId,
	quantity,
	timestamp,
});

export const USAGE_EVENTS: readonly UsageEvent[] = [
	usageEvent(
		"uev_400d0000-0006-4000-8000-000000c9a2f4",
		RUTH,
		1240,
		"2026-10-08T12:40:00.000Z",
	),
	usageEvent(
		"uev_400d0000-0005-4000-8000-000000c58e13",
		BRIAN,
		310,
		"2026-10-07T18:05:00.000Z",
	),
	usageEvent(
		"uev_400d0000-0004-4000-8000-000000c1d7a6",
		AMINA,
		5000,
		"2026-10-06T09:20:00.000Z",
	),
	usageEvent(
		"uev_400d0000-0003-4000-8000-000000bdf352",
		RUTH,
		860,
		"2026-10-05T16:45:00.000Z",
	),
	usageEvent(
		"uev_400d0000-0002-4000-8000-000000bb04c9",
		BRIAN,
		125,
		"2026-10-03T08:10:00.000Z",
	),
	usageEvent(
		"uev_400d0000-0001-4000-8000-000000b8e6d0",
		RUTH,
		2000,
		"2026-10-02T07:55:00.000Z",
	),
];

const log = (
	id: string,
	at: string,
	level: LogLine["level"],
	scope: string,
	message: string,
): LogLine => ({ id, at, level, scope, message });

export const LOGS: readonly LogLine[] = [
	log(
		"log_14",
		"2026-10-08T13:58:21.000Z",
		"info",
		"webhook",
		`Queued invoice.voided for ${ANALYTICS_ENDPOINT}`,
	),
	log(
		"log_13",
		"2026-10-08T13:58:20.000Z",
		"info",
		"invoice",
		`Voided invoice ${INV_DANIEL.number}`,
	),
	log(
		"log_12",
		"2026-10-08T13:45:23.000Z",
		"warn",
		"webhook",
		`${API_ENDPOINT} returned 503 for subscription.created, next retry at 14:14`,
	),
	log(
		"log_11",
		"2026-10-08T13:40:10.000Z",
		"info",
		"subscription",
		"Started a 14-day Growth trial for Kevin Mwangi",
	),
	log(
		"log_10",
		"2026-10-08T12:40:00.000Z",
		"info",
		"usage",
		"Recorded api.call for user_1001, quantity 1240",
	),
	log(
		"log_09",
		"2026-10-07T07:09:39.000Z",
		"error",
		"webhook",
		`Gave up on subscription.updated after ${MAX_WEBHOOK_ATTEMPTS} attempts: endpoint returned 502`,
	),
	log(
		"log_08",
		"2026-10-05T09:04:21.000Z",
		"error",
		"webhook",
		`Gave up on invoice.paid after ${MAX_WEBHOOK_ATTEMPTS} attempts: endpoint returned 500`,
	),
	log(
		"log_07",
		"2026-10-05T08:40:19.000Z",
		"info",
		"subscription",
		"Canceled the Starter subscription for Peter Kiprono",
	),
	log(
		"log_06",
		"2026-10-04T08:00:12.000Z",
		"warn",
		"subscription",
		"Subscription for Wanjiru Kamau is past due",
	),
	log(
		"log_05",
		"2026-10-04T08:00:09.000Z",
		"error",
		"payment_intent",
		"M-Pesa payment failed for INV-8A24C6F3: The balance is insufficient for the transaction.",
	),
	log(
		"log_04",
		"2026-10-03T11:07:45.000Z",
		"info",
		"invoice",
		`Invoice ${INV_AMINA.number} paid, KES 49,000.00`,
	),
	log(
		"log_03",
		"2026-10-02T09:34:02.000Z",
		"info",
		"invoice",
		`Invoice ${INV_BRIAN.number} paid, KES 1,500.00`,
	),
	log(
		"log_02",
		"2026-10-02T09:33:58.000Z",
		"info",
		"payment_intent",
		`M-Pesa payment confirmed for ${INV_BRIAN.number}`,
	),
	log(
		"log_01",
		"2026-10-01T07:21:10.000Z",
		"info",
		"invoice",
		`Finalized invoice ${INV_RUTH.number}`,
	),
];

const CUSTOMER_COLUMNS: readonly Column[] = [
	col("id", "uuid"),
	col("payment_method_id", "text"),
	col("phone_number", "varchar"),
	col("first_name", "varchar"),
	col("last_name", "text"),
	col("email", "varchar"),
	col("metadata", "jsonb"),
	col("external_id", "varchar"),
	col("deleted", "boolean"),
	col("deleted_at", "timestamptz"),
	col("created_at", "timestamptz"),
	col("updated_at", "timestamptz"),
];

function customerCells(seed: CustomerSeed): readonly Cell[] {
	const { first, last } = splitName(seed.name);
	return [
		physicalId(seed.id),
		null,
		seed.phone,
		first,
		last,
		seed.email,
		null,
		seed.externalId,
		false,
		null,
		seed.createdAt,
		seed.createdAt,
	];
}

const SUBSCRIPTION_COLUMNS: readonly Column[] = [
	col("id", "uuid"),
	col("customer_id", "uuid"),
	col("payment_method_id", "uuid"),
	col("discount_id", "uuid"),
	col("status", "subscription_status_type"),
	col("current_period_start", "timestamptz"),
	col("current_period_end", "timestamptz"),
	col("trial_start", "timestamptz"),
	col("trial_end", "timestamptz"),
	col("cancel_at_period_end", "boolean"),
	col("canceled_at", "timestamptz"),
	col("cancel_at", "timestamptz"),
	col("collection_method", "collection_method_type"),
	col("days_until_due", "integer"),
	col("ended_at", "timestamptz"),
	col("pending_proration_adjustment", "integer"),
	col("metadata", "jsonb"),
	col("created_at", "timestamptz"),
	col("updated_at", "timestamptz"),
	col("paused_at", "timestamptz"),
	col("resumes_at", "timestamptz"),
	col("resume_prorated_period_end", "timestamptz"),
];

function subscriptionCells(seed: SubscriptionSeed): readonly Cell[] {
	return [
		physicalId(seed.id),
		physicalId(seed.customerId),
		paymentMethodUuid(seed),
		null,
		seed.status,
		seed.periodStart,
		seed.currentPeriodEnd,
		seed.trial ? seed.periodStart : null,
		seed.trial ? seed.currentPeriodEnd : null,
		false,
		seed.canceledAt,
		null,
		seed.collection,
		seed.collection === "SEND_INVOICE" ? 14 : null,
		seed.canceledAt,
		0,
		null,
		seed.createdAt,
		seed.updatedAt,
		null,
		null,
		null,
	];
}

const INVOICE_COLUMNS: readonly Column[] = [
	col("id", "uuid"),
	col("number", "varchar"),
	col("payment_intent_id", "uuid"),
	col("customer_id", "uuid"),
	col("subscription_id", "uuid"),
	col("payment_method_id", "uuid"),
	col("status", "invoice_status"),
	col("subtotal", "integer"),
	col("tax", "integer"),
	col("discount", "integer"),
	col("total", "integer"),
	col("amount_paid", "integer"),
	col("amount_due", "integer"),
	col("currency", "currency_type"),
	col("period_start", "timestamptz"),
	col("period_end", "timestamptz"),
	col("due_date", "timestamptz"),
	col("collection_method", "collection_method_type"),
	col("auto_advance", "boolean"),
	col("attempt_count", "integer"),
	col("next_payment_attempt", "timestamptz"),
	col("customer_name", "varchar"),
	col("customer_email", "varchar"),
	col("customer_phone", "varchar"),
	col("payment_token", "varchar"),
	col("description", "text"),
	col("metadata", "jsonb"),
	col("finalized_at", "timestamptz"),
	col("paid_at", "timestamptz"),
	col("voided_at", "timestamptz"),
	col("marked_uncollectible_at", "timestamptz"),
	col("created_at", "timestamptz"),
	col("updated_at", "timestamptz"),
];

function invoiceSeed(id: string): InvoiceSeed {
	const seed = INVOICE_SEEDS.find((invoice) => invoice.id === id);
	if (seed === undefined) throw new Error(`Unknown fixture invoice ${id}`);
	return seed;
}

function invoiceCells(invoice: Invoice): readonly Cell[] {
	const seed = invoiceSeed(invoice.id);
	const customer = customerSeed(invoice.customerId);
	const subscription =
		invoice.subscriptionId === null
			? null
			: subscriptionSeed(invoice.subscriptionId);
	return [
		physicalId(invoice.id),
		invoice.number,
		seed.paymentIntentId === null ? null : physicalId(seed.paymentIntentId),
		physicalId(invoice.customerId),
		invoice.subscriptionId === null ? null : physicalId(invoice.subscriptionId),
		subscription === null ? null : paymentMethodUuid(subscription),
		invoice.status,
		invoice.subtotal.amount,
		invoice.tax.amount,
		0,
		invoice.total.amount,
		amountPaid(invoice),
		amountDue(invoice),
		invoice.total.currency,
		seed.periodStart,
		seed.periodEnd,
		invoice.dueAt,
		seed.collection,
		invoice.status !== "VOID",
		seed.attemptCount,
		seed.nextPaymentAttempt,
		customer.name,
		customer.email,
		customer.phone,
		null,
		null,
		null,
		seed.finalizedAt,
		seed.paidAt,
		seed.voidedAt,
		null,
		invoice.createdAt,
		seed.updatedAt,
	];
}

const DELIVERY_COLUMNS: readonly Column[] = [
	col("id", "uuid"),
	col("endpoint_id", "uuid"),
	col("event_id", "uuid"),
	col("url", "varchar"),
	col("payload", "jsonb"),
	col("headers", "jsonb"),
	col("status_code", "integer"),
	col("response_body", "text"),
	col("response_time_ms", "integer"),
	col("error", "text"),
	col("status", "webhook_event_status"),
	col("attempts", "integer"),
	col("next_retry_at", "timestamptz"),
	col("delivered_at", "timestamptz"),
	col("trigger", "webhook_trigger"),
	col("created_at", "timestamptz"),
	col("updated_at", "timestamptz"),
];

function deliveryCells(seed: DeliverySeed): readonly Cell[] {
	const payload = JSON.stringify(JSON.parse(eventById(seed.eventId).payload));
	return [
		physicalId(seed.id),
		physicalId(seed.endpointId),
		physicalId(seed.eventId),
		seed.url,
		payload,
		null,
		seed.statusCode,
		seed.responseBody,
		seed.responseTimeMs,
		seed.statusCode !== null && seed.statusCode >= 400
			? `HTTP ${seed.statusCode}`
			: null,
		seed.status,
		seed.attempts,
		seed.nextRetryAt,
		seed.status === "SUCCEEDED" ? seed.lastAttemptAt : null,
		seed.trigger,
		seed.createdAt,
		seed.lastAttemptAt,
	];
}

const METER_COLUMNS: readonly Column[] = [
	col("id", "uuid"),
	col("name", "varchar"),
	col("slug", "varchar"),
	col("event_name", "varchar"),
	col("filter", "jsonb"),
	col("aggregation", "usage_aggregation_type"),
	col("aggregation_property", "varchar"),
	col("active", "boolean"),
	col("metadata", "jsonb"),
	col("created_at", "timestamptz"),
	col("updated_at", "timestamptz"),
];

function meterCells(seed: MeterSeed): readonly Cell[] {
	return [
		physicalId(seed.id),
		seed.name,
		seed.slug,
		seed.eventName,
		null,
		seed.aggregation.toUpperCase(),
		seed.property,
		seed.active,
		null,
		seed.createdAt,
		seed.createdAt,
	];
}

const USAGE_EVENT_COLUMNS: readonly Column[] = [
	col("id", "uuid"),
	col("external_customer_id", "varchar"),
	col("customer_id", "uuid"),
	col("name", "varchar"),
	col("properties", "jsonb"),
	col("idempotency_key", "varchar"),
	col("timestamp", "timestamptz"),
	col("created_at", "timestamptz"),
];

function usageEventCells(event: UsageEvent): readonly Cell[] {
	const meter = METERS.find((candidate) => candidate.id === event.meterId);
	const property = meter?.property ?? "quantity";
	return [
		physicalId(event.id),
		customerSeed(event.customerId).externalId,
		physicalId(event.customerId),
		meter?.eventName ?? "",
		JSON.stringify({ [property]: event.quantity }),
		`api-call-${physicalId(event.id).slice(-6)}`,
		event.timestamp,
		addMs(event.timestamp, 412),
	];
}

function dbTable(
	name: string,
	columns: readonly Column[],
	rows: readonly (readonly Cell[])[],
): DbTable {
	return { name, rowCount: rows.length, columns, rows };
}

export const TABLES: readonly DbTable[] = [
	dbTable("customers", CUSTOMER_COLUMNS, CUSTOMER_SEEDS.map(customerCells)),
	dbTable(
		"subscriptions",
		SUBSCRIPTION_COLUMNS,
		SUBSCRIPTION_SEEDS.map(subscriptionCells),
	),
	dbTable("invoices", INVOICE_COLUMNS, INVOICES.map(invoiceCells)),
	dbTable(
		"webhook_deliveries",
		DELIVERY_COLUMNS,
		DELIVERY_SEEDS.map(deliveryCells),
	),
	dbTable("meters", METER_COLUMNS, METER_SEEDS.map(meterCells)),
	dbTable(
		"usage_events",
		USAGE_EVENT_COLUMNS,
		USAGE_EVENTS.map(usageEventCells),
	),
];

const plan = (
	label: string,
	cost: string,
	rows: number,
	ms: number,
	children: readonly PlanNode[] = [],
): PlanNode => ({ label, cost, rows, ms, children });

function openInvoicesByCustomer(): SavedQuery {
	const open = INVOICES.filter((invoice) => invoice.status === "OPEN");
	const byCustomer = new Map<string, { count: number; due: number }>();
	for (const invoice of open) {
		const entry = byCustomer.get(invoice.customerId) ?? { count: 0, due: 0 };
		entry.count += 1;
		entry.due += amountDue(invoice);
		byCustomer.set(invoice.customerId, entry);
	}
	const rows = [...byCustomer]
		.sort(([, a], [, b]) => b.due - a.due)
		.map(([customerId, entry]): readonly Cell[] => [
			customerSeed(customerId).name,
			entry.count,
			entry.due,
		]);
	return {
		id: "open-invoices-by-customer",
		label: "Open invoices by customer",
		sql: [
			"select c.first_name || ' ' || c.last_name as customer,",
			"       count(*) as open_invoices,",
			"       sum(i.amount_due) as amount_due",
			"from invoices i",
			"join customers c on c.id = i.customer_id",
			"where i.status = 'OPEN'",
			"group by c.id, c.first_name, c.last_name",
			"order by amount_due desc;",
		].join("\n"),
		columns: [
			col("customer", "text"),
			col("open_invoices", "int8"),
			col("amount_due", "int8"),
		],
		rows,
		plan: null,
		durationMs: 3,
	};
}

function revenueByPlan(): SavedQuery {
	const paid = INVOICES.filter(
		(invoice) => invoice.status === "PAID" && invoice.subscriptionId !== null,
	);
	const lines = paid.flatMap((invoice) =>
		invoice.lines.map((line) => ({ invoice: invoice.id, line })),
	);
	const byPlan = new Map<string, { invoices: Set<string>; revenue: number }>();
	for (const { invoice, line } of lines) {
		const entry = byPlan.get(line.description) ?? {
			invoices: new Set<string>(),
			revenue: 0,
		};
		entry.invoices.add(invoice);
		entry.revenue += lineAmount(line);
		byPlan.set(line.description, entry);
	}
	const rows = [...byPlan]
		.sort(([, a], [, b]) => b.revenue - a.revenue)
		.map(([description, entry]): readonly Cell[] => [
			description,
			entry.invoices.size,
			entry.revenue,
		]);
	return {
		id: "revenue-by-plan",
		label: "Revenue by plan this month",
		sql: [
			"select li.description as plan,",
			"       count(distinct i.id) as invoices,",
			"       sum(li.amount) as revenue",
			"from invoice_line_items li",
			"join invoices i on i.id = li.invoice_id",
			"where i.status = 'PAID'",
			"  and i.subscription_id is not null",
			"  and i.paid_at >= date_trunc('month', now())",
			"group by li.description",
			"order by revenue desc;",
		].join("\n"),
		columns: [
			col("plan", "text"),
			col("invoices", "int8"),
			col("revenue", "int8"),
		],
		rows,
		plan: null,
		durationMs: 5,
	};
}

const FAILED_DELIVERIES_SQL = [
	"select d.id, e.type as event_type, d.url, d.status_code,",
	"       d.attempts, d.created_at",
	"from webhook_deliveries d",
	"join events e on e.id = d.event_id",
	"where d.status = 'FAILED'",
	"order by d.created_at desc;",
].join("\n");

const failedDeliveryRows = (): readonly (readonly Cell[])[] =>
	DELIVERIES.flatMap((delivery): (readonly Cell[])[] =>
		delivery.status === "FAILED"
			? [
					[
						physicalId(delivery.id),
						delivery.eventType,
						delivery.url,
						delivery.statusCode,
						delivery.attempts,
						delivery.createdAt,
					],
				]
			: [],
	);

function failedDeliveries(): SavedQuery {
	return {
		id: "failed-webhook-deliveries",
		label: "Failed webhook deliveries",
		sql: FAILED_DELIVERIES_SQL,
		columns: [
			col("id", "uuid"),
			col("event_type", "varchar"),
			col("url", "varchar"),
			col("status_code", "int4"),
			col("attempts", "int4"),
			col("created_at", "timestamptz"),
		],
		rows: failedDeliveryRows(),
		plan: null,
		durationMs: 4,
	};
}

function explainFailedDeliveries(): SavedQuery {
	const failed = failedDeliveryRows().length;
	return {
		id: "explain-failed-deliveries",
		label: "Explain failed deliveries",
		sql: `explain (analyze, format json)\n${FAILED_DELIVERIES_SQL}`,
		columns: [],
		rows: [],
		plan: plan(
			"Sort (Sort Key: d.created_at DESC)",
			"17.04..17.05",
			failed,
			0.188,
			[
				plan("Nested Loop", "0.29..17.03", failed, 0.161, [
					plan(
						"Index Scan using webhook_deliveries_status_idx on webhook_deliveries d (Index Cond: (status = 'FAILED'::webhook_event_status))",
						"0.14..8.16",
						failed,
						0.052,
					),
					plan(
						"Index Scan using events_pkey on events e (Index Cond: (id = d.event_id))",
						"0.14..4.43",
						1,
						0.071,
					),
				]),
			],
		),
		durationMs: 5,
	};
}

export const SAVED_QUERIES: readonly SavedQuery[] = [
	openInvoicesByCustomer(),
	revenueByPlan(),
	failedDeliveries(),
	explainFailedDeliveries(),
];
