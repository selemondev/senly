import { CreditNoteReason } from "@senly/shared";

export type JobTemplate = {
	readonly id: string;
	readonly label: string;
	readonly name: string;
	readonly data: Readonly<Record<string, unknown>>;
};

const DARAJA = "DARAJA";
const PROVIDER_ACCOUNT = "default";

const CUSTOMER = "cus_01a13337-e721-7650-a69e-0d37f2a74de4";
const INTENT = "pi_01a13103-957e-7893-923f-0824128b2f33";
const INITIATION_ATTEMPT =
	"id of the first push attempt of the payment's current confirm";
const INVOICE = "in_01a13161-78c0-70ee-9531-985d5d9dc9f8";
const SUBSCRIPTION = "sub_01a134af-ebf7-7160-8999-50d836f675cc";
const REFUND = "ref_01a13418-ccba-73d8-91e2-0b8f6b0d549b";
const PAYOUT = "po_01a13a52-6f0e-7c4b-9d21-3b8e5c7f1a90";
const METER = "mtr_01a13620-5d1e-7a4b-8c3f-2e9b7d6a4c10";
const ENDPOINT = "we_01a13526-be16-7393-b28c-105d1fb17c23";
const DELIVERY = "whd_01a135ac-3719-7f2a-953f-48f1a09f76b5";
const TEST_CLOCK = "clock_01a1311f-6307-765a-95e6-0af593bd04cf";
const BENEFIT = "ben_01a13106-4094-70bc-b898-d190f9ebdacc";
const BENEFIT_GRANT = "bgr_01a13514-be39-74a0-a217-beaddbc496cb";
const CHECKOUT_REQUEST = "ws_CO_13102026101523456789";
const RECEIPT = "TJD4K8L2QX";
const EMAIL = "amina.wanjiru@example.com";
const PHONE = "254712345678";
const PAYLOAD_HASH =
	"9f2c4e1a7b3d5f6081a2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718";
const AUTH_SUBJECT = "Yq8nT2vLb3HcR6mWx0pK4sJd9fGa1eZu";

export const WEBHOOK_TEMPLATES = [
	{
		id: "delivery",
		label: "Deliver webhook",
		name: `webhook:deliver:${ENDPOINT}`,
		data: {
			type: "delivery",
			data: {
				delivery_id: DELIVERY,
				endpoint_id: ENDPOINT,
			},
		},
	},
	{
		id: "reconcile_pending",
		label: "Reconcile pending deliveries",
		name: "reconcile-pending-webhooks",
		data: { type: "reconcile_pending" },
	},
] as const satisfies readonly JobTemplate[];

export const PAYMENT_TEMPLATES = [
	{
		id: "payment_initiation",
		label: "Start M-Pesa payment",
		name: `payment:initiate:${DARAJA}`,
		data: {
			type: "payment_initiation",
			data: {
				payment_intent_id: INTENT,
				provider: DARAJA,
				provider_account_id: PROVIDER_ACCOUNT,
				amount: 1500,
				currency: "KES",
				description: "Pro plan, October",
				account_reference: "INV-0042",
				initiation_attempt: INITIATION_ATTEMPT,
			},
		},
	},
	{
		id: "callback",
		label: "Process payment callback",
		name: `payment:callback:${DARAJA}`,
		data: {
			type: "callback",
			data: {
				provider: DARAJA,
				provider_account_id: PROVIDER_ACCOUNT,
				payment_intent_id: INTENT,
				provider_transaction_id: CHECKOUT_REQUEST,
				provider_event_id: `${DARAJA}:${CHECKOUT_REQUEST}`,
				provider_event_payload_hash: PAYLOAD_HASH,
				merchant_request_id: "29115-34620561-1",
				provider_receipt_number: RECEIPT,
				amount: 1500,
				phone_mismatch: false,
				transaction_date: "20261013101523",
				result_code: 0,
				result_description: "The service request is processed successfully.",
			},
		},
	},
	{
		id: "status_check",
		label: "Check payment status",
		name: `payment:status_check:${DARAJA}`,
		data: {
			type: "status_check",
			data: {
				payment_intent_id: INTENT,
				provider: DARAJA,
				provider_account_id: PROVIDER_ACCOUNT,
				provider_transaction_id: CHECKOUT_REQUEST,
				initiation_attempt: INITIATION_ATTEMPT,
				attempt: 1,
				max_attempts: 5,
			},
		},
	},
	{
		id: "refund_initiation",
		label: "Start refund",
		name: `refund:initiate:${DARAJA}`,
		data: {
			type: "refund_initiation",
			data: {
				refund_id: REFUND,
				provider: DARAJA,
				provider_account_id: PROVIDER_ACCOUNT,
			},
		},
	},
	{
		id: "refund_result",
		label: "Process refund result",
		name: `refund:result:${DARAJA}`,
		data: {
			type: "refund_result",
			data: {
				refund_id: REFUND,
				provider: DARAJA,
				provider_account_id: PROVIDER_ACCOUNT,
				provider_event_id: `${DARAJA}:AG_20261013_00004a2b1c3d4e5f6a7b`,
				provider_event_payload_hash: PAYLOAD_HASH,
				result_code: 0,
				result_description: "The service request is processed successfully.",
				provider_transaction_id: "TJD4K9M3RY",
			},
		},
	},
	{
		id: "c2b_confirmation_verification",
		label: "Verify paybill payment",
		name: `payment:c2b_verify:${DARAJA}`,
		data: {
			type: "c2b_confirmation_verification",
			data: {
				transaction_id: RECEIPT,
				transaction_time: "20261013101523",
				amount: 150_000,
				business_short_code: "600000",
				bill_ref_number: "INV-0042",
				attempt: 0,
			},
		},
	},
	{
		id: "c2b_transaction_status_verification",
		label: "Check paybill payment status",
		name: `payment:c2b_status_verify:${DARAJA}`,
		data: {
			type: "c2b_transaction_status_verification",
			data: {
				transaction_id: RECEIPT,
				attempt: 0,
				confirmation: {
					TransactionType: "Pay Bill",
					TransID: RECEIPT,
					TransTime: "20261013101523",
					TransAmount: "1500",
					BusinessShortCode: "600000",
					BillRefNumber: "INV-0042",
					MSISDN: "2547 ***** 126",
				},
			},
		},
	},
	{
		id: "stk_receipt_verification",
		label: "Check STK payment receipt",
		name: `payment:stk_receipt_verify:${DARAJA}`,
		data: {
			type: "stk_receipt_verification",
			data: {
				attempt: 0,
				callback: {
					provider: DARAJA,
					provider_account_id: PROVIDER_ACCOUNT,
					payment_intent_id: INTENT,
					provider_transaction_id: CHECKOUT_REQUEST,
					provider_event_id: `${DARAJA}:${CHECKOUT_REQUEST}`,
					provider_event_payload_hash: PAYLOAD_HASH,
					provider_receipt_number: RECEIPT,
					amount: 1500,
					result_code: 0,
					result_description: "The service request is processed successfully.",
				},
			},
		},
	},
	{
		id: "stk_prompt_charge_check",
		label: "Check a lost STK prompt",
		name: `payment:stk_prompt_charge_check:${DARAJA}`,
		data: {
			type: "stk_prompt_charge_check",
			data: {
				payment_intent_id: INTENT,
				checkout_request_id: CHECKOUT_REQUEST,
				provider_account_id: PROVIDER_ACCOUNT,
				attempt: 0,
			},
		},
	},
	{
		id: "status_poll",
		label: "Poll stuck payments",
		name: "poll-stuck-payments",
		data: { type: "status_poll" },
	},
	{
		id: "refund_reversal_status_check",
		label: "Check refund reversal status",
		name: "refund:reversal_status_check",
		data: {
			type: "refund_reversal_status_check",
			data: { refund_id: REFUND },
		},
	},
	{
		id: "refund_status_sweep",
		label: "Sweep stale refunds",
		name: "sweep-stale-refunds",
		data: { type: "refund_status_sweep" },
	},
	{
		id: "payout_initiation",
		label: "Start payout",
		name: `payout:initiate:${DARAJA}`,
		data: {
			type: "payout_initiation",
			data: {
				payout_id: PAYOUT,
				provider: DARAJA,
				provider_account_id: PROVIDER_ACCOUNT,
			},
		},
	},
	{
		id: "payout_result",
		label: "Process payout result",
		name: `payout:result:${DARAJA}`,
		data: {
			type: "payout_result",
			data: {
				payout_id: PAYOUT,
				provider: DARAJA,
				provider_account_id: PROVIDER_ACCOUNT,
				provider_event_id: `${DARAJA}:AG_20261013_00004a2b1c3d4e5f6a7c`,
				provider_event_payload_hash: PAYLOAD_HASH,
				source: "result",
				result_code: 0,
				result_description: "The service request is processed successfully.",
				provider_transaction_id: "TJD4K9M3RZ",
			},
		},
	},
	{
		id: "payout_status_check",
		label: "Check payout status",
		name: "payout:status_check",
		data: { type: "payout_status_check", data: { payout_id: PAYOUT } },
	},
	{
		id: "payout_status_sweep",
		label: "Sweep stale payouts",
		name: "sweep-stale-payouts",
		data: { type: "payout_status_sweep" },
	},
	{
		id: "pull_recovery_sweep",
		label: "Sweep pulled transactions",
		name: "sweep-pulled-transactions",
		data: { type: "pull_recovery_sweep" },
	},
	{
		id: "ledger_conservation_check",
		label: "Check ledger conservation",
		name: "check-ledger-conservation",
		data: { type: "ledger_conservation_check" },
	},
	{
		id: "revenue_recognition_sweep",
		label: "Recognize due revenue",
		name: "sweep-due-revenue-recognition",
		data: { type: "revenue_recognition_sweep" },
	},
	{
		id: "checkout_session_expiry_sweep",
		label: "Expire checkout sessions",
		name: "expire-checkout-sessions",
		data: { type: "checkout_session_expiry_sweep" },
	},
	{
		id: "agent_order_approval_expiry_sweep",
		label: "Expire agent order approvals",
		name: "expire-agent-order-approvals",
		data: { type: "agent_order_approval_expiry_sweep" },
	},
	{
		id: "idempotency_record_purge",
		label: "Purge expired idempotency records",
		name: "purge-expired-idempotency-records",
		data: { type: "idempotency_record_purge" },
	},
	{
		id: "retention_purge",
		label: "Purge retained webhook data",
		name: "purge-retained-data",
		data: { type: "retention_purge" },
	},
] as const satisfies readonly JobTemplate[];

export const INVOICE_TEMPLATES = [
	{
		id: "finalize",
		label: "Finalize invoice",
		name: "invoice:finalize",
		data: { type: "finalize", data: { invoice_id: INVOICE } },
	},
	{
		id: "auto_charge",
		label: "Charge invoice",
		name: "invoice:auto_charge",
		data: {
			type: "auto_charge",
			data: { invoice_id: INVOICE, payment_intent_id: INTENT },
		},
	},
	{
		id: "void",
		label: "Void invoice",
		name: "invoice:void",
		data: {
			type: "void",
			data: { invoice_id: INVOICE, reason: "Duplicate of INV-0041" },
		},
	},
	{
		id: "auto_finalize_check",
		label: "Check invoices to finalize",
		name: "check-auto-finalize",
		data: { type: "auto_finalize_check" },
	},
	{
		id: "invoice_dunning_sweep",
		label: "Sweep invoices in arrears",
		name: "sweep-arrears-invoices",
		data: { type: "invoice_dunning_sweep" },
	},
] as const satisfies readonly JobTemplate[];

export const SUBSCRIPTION_TEMPLATES = [
	{
		id: "renewal",
		label: "Renew subscription",
		name: "subscription:renewal",
		data: {
			type: "renewal",
			data: {
				subscription_id: SUBSCRIPTION,
				period_end: "2026-11-13T00:00:00.000Z",
			},
		},
	},
	{
		id: "trial_end",
		label: "End trial",
		name: "subscription:trial_end",
		data: { type: "trial_end", data: { subscription_id: SUBSCRIPTION } },
	},
	{
		id: "dunning",
		label: "Retry failed renewal",
		name: "subscription:dunning",
		data: {
			type: "dunning",
			data: {
				subscription_id: SUBSCRIPTION,
				invoice_id: INVOICE,
				attempt: 1,
				max_attempts: 4,
			},
		},
	},
	{
		id: "dunning_reminder",
		label: "Send renewal retry reminder",
		name: "subscription:dunning_reminder",
		data: {
			type: "dunning_reminder",
			data: {
				subscription_id: SUBSCRIPTION,
				invoice_id: INVOICE,
				attempt: 2,
			},
		},
	},
	{
		id: "cancel",
		label: "Cancel subscription",
		name: "subscription:cancel",
		data: {
			type: "cancel",
			data: {
				subscription_id: SUBSCRIPTION,
				reason: "Requested by customer",
				cancel_at_period_end: true,
			},
		},
	},
	{
		id: "pause",
		label: "Pause subscription",
		name: "subscription:pause",
		data: { type: "pause", data: { subscription_id: SUBSCRIPTION } },
	},
	{
		id: "resume",
		label: "Resume subscription",
		name: "subscription:resume",
		data: { type: "resume", data: { subscription_id: SUBSCRIPTION } },
	},
	{
		id: "incomplete_expiry",
		label: "Expire incomplete subscription",
		name: "subscription:incomplete_expiry",
		data: {
			type: "incomplete_expiry",
			data: { subscription_id: SUBSCRIPTION },
		},
	},
	{
		id: "reminder",
		label: "Send trial-ending or renewal reminder",
		name: "subscription:reminder",
		data: {
			type: "reminder",
			data: {
				subscription_id: SUBSCRIPTION,
				kind: "trial",
				period_end: "2026-10-16T00:00:00.000Z",
			},
		},
	},
	{
		id: "threshold_check",
		label: "Check billing threshold",
		name: "subscription:threshold_check",
		data: { type: "threshold_check", data: { subscription_id: SUBSCRIPTION } },
	},
	{
		id: "renewal_check",
		label: "Check due renewals",
		name: "check-renewals",
		data: { type: "renewal_check" },
	},
	{
		id: "trial_end_check",
		label: "Check ending trials",
		name: "check-trial-ends",
		data: { type: "trial_end_check" },
	},
	{
		id: "resume_check",
		label: "Check due resumes",
		name: "check-resumes",
		data: { type: "resume_check" },
	},
	{
		id: "dunning_check",
		label: "Check due renewal retries",
		name: "check-dunning-retries",
		data: { type: "dunning_check" },
	},
	{
		id: "incomplete_expiry_check",
		label: "Check incomplete subscriptions to expire",
		name: "check-incomplete-expiries",
		data: { type: "incomplete_expiry_check" },
	},
	{
		id: "reminder_check",
		label: "Check due trial and renewal reminders",
		name: "check-subscription-reminders",
		data: { type: "reminder_check" },
	},
	{
		id: "meter_credit_expiry_check",
		label: "Expire due meter credits",
		name: "expire-meter-credits",
		data: { type: "meter_credit_expiry_check" },
	},
	{
		id: "benefit_grant_expiry_check",
		label: "Expire due benefit grants",
		name: "expire-benefit-grants",
		data: { type: "benefit_grant_expiry_check" },
	},
	{
		id: "meter_usage_rebuild",
		label: "Rebuild meter usage",
		name: "meter:usage_rebuild",
		data: {
			type: "meter_usage_rebuild",
			data: { meter_id: METER, customer_id: CUSTOMER, mark_ready: true },
		},
	},
	{
		id: "benefit_fulfillment_sweep",
		label: "Sweep pending benefit fulfillments",
		name: "sweep-pending-benefit-fulfillments",
		data: { type: "benefit_fulfillment_sweep" },
	},
] as const satisfies readonly JobTemplate[];

export const EMAIL_TEMPLATES = [
	{
		id: "invoice.finalized",
		label: "Invoice finalized email",
		name: "email:invoice.finalized",
		data: {
			type: "invoice.finalized",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				invoice_id: INVOICE,
				invoice_number: "INV-000042",
				amount_due: 1500,
				payment_link: "https://pay.example.com/i/in_01a13161",
				due_date: 1792886400,
			},
		},
	},
	{
		id: "invoice.reminder",
		label: "Invoice reminder email",
		name: "email:invoice.reminder",
		data: {
			type: "invoice.reminder",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				invoice_id: INVOICE,
				invoice_number: "INV-000042",
				amount_due: 1500,
				amount_paid: 0,
				payment_link: "https://pay.example.com/i/in_01a13161",
				due_date: 1792886400,
				stage: "due",
			},
		},
	},
	{
		id: "invoice.paid",
		label: "Invoice paid email",
		name: "email:invoice.paid",
		data: {
			type: "invoice.paid",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				invoice_id: INVOICE,
				invoice_number: "INV-000042",
				amount_paid: 1500,
				receipt_link: null,
			},
		},
	},
	{
		id: "invoice.payment_failed",
		label: "Payment failed email",
		name: "email:invoice.payment_failed",
		data: {
			type: "invoice.payment_failed",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				subscription_id: SUBSCRIPTION,
				invoice_id: INVOICE,
				invoice_number: "INV-000042",
				amount_due: 1500,
				payment_link: "https://pay.example.com/i/in_01a13161",
				attempt: 1,
				max_attempts: 4,
				error_code: "insufficient_funds",
				retry_class: "funds",
				next_attempt_at: 1792915200,
				episode_end: 1793260800,
				time_zone: "Africa/Nairobi",
			},
		},
	},
	{
		id: "invoice.payment_retry_upcoming",
		label: "Payment retry upcoming email",
		name: "email:invoice.payment_retry_upcoming",
		data: {
			type: "invoice.payment_retry_upcoming",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				invoice_id: INVOICE,
				invoice_number: "INV-000042",
				amount_due: 1500,
				payment_link: "https://pay.example.com/i/in_01a13161",
				attempt: 2,
				max_attempts: 4,
				next_attempt_at: 1792915200,
				time_zone: "Africa/Nairobi",
				final_attempt: false,
				auto_charge: true,
			},
		},
	},
	{
		id: "subscription.unpaid",
		label: "Subscription unpaid email",
		name: "email:subscription.unpaid",
		data: {
			type: "subscription.unpaid",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				subscription_id: SUBSCRIPTION,
				invoice_id: INVOICE,
				invoice_number: "INV-000042",
				amount_due: 1500,
				payment_link: "https://pay.example.com/i/in_01a13161",
				max_attempts: 4,
			},
		},
	},
	{
		id: "invoice.upcoming",
		label: "Renewal reminder email",
		name: "email:invoice.upcoming",
		data: {
			type: "invoice.upcoming",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				subscription_id: SUBSCRIPTION,
				amount_due: 150000,
				renews_at: 1792886400,
				time_zone: "Africa/Nairobi",
			},
		},
	},
	{
		id: "subscription.trial_ending",
		label: "Trial ending email",
		name: "email:subscription.trial_ending",
		data: {
			type: "subscription.trial_ending",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				subscription_id: SUBSCRIPTION,
				trial_end: 1792886400,
				time_zone: "Africa/Nairobi",
			},
		},
	},
	{
		id: "credit_note.issued",
		label: "Credit note email",
		name: "email:credit_note.issued",
		data: {
			type: "credit_note.issued",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				credit_note_id: "cn_01a13161-78c0-70ee-9531-985d5d9dc9f8",
				credit_note_number: "CN-000001",
				invoice_number: "INV-000042",
				amount: 58000,
				reason: CreditNoteReason.PRODUCT_UNSATISFACTORY,
				pdf_link:
					"https://pay.example.com/pay/tok_01a13161/credit_notes/cn_01a13161-78c0-70ee-9531-985d5d9dc9f8/pdf",
			},
		},
	},
	{
		id: "usage_alert.threshold_reached",
		label: "Usage alert email",
		name: "email:usage_alert.threshold_reached",
		data: {
			type: "usage_alert.threshold_reached",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				meter_name: "API requests",
				usage: 8000,
				limit: 10000,
				threshold: { type: "PERCENT", value: 80 },
				blocked: false,
			},
		},
	},
	{
		id: "subscription.cancel_scheduled",
		label: "Scheduled cancel email",
		name: "email:subscription.cancel_scheduled",
		data: {
			type: "subscription.cancel_scheduled",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				subscription_id: SUBSCRIPTION,
				cancel_at: 1792886400,
				time_zone: "Africa/Nairobi",
				reason: "Requested by customer",
			},
		},
	},
	{
		id: "subscription.canceled",
		label: "Subscription canceled email",
		name: "email:subscription.canceled",
		data: {
			type: "subscription.canceled",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: { subscription_id: SUBSCRIPTION, reason: "Requested by customer" },
		},
	},
	{
		id: "benefits.ready",
		label: "Benefits ready email",
		name: "email:benefits.ready",
		data: {
			type: "benefits.ready",
			to: EMAIL,
			customer_id: CUSTOMER,
			data: {
				portal_link:
					"https://billing.example.com/benefits/bpt_4b9f2c7e1a3d5f60",
			},
		},
	},
] as const satisfies readonly JobTemplate[];

export const TEST_CLOCK_TEMPLATES = [
	{
		id: "test_clock_advance",
		label: "Advance test clock",
		name: "test_clock:advance",
		data: { type: "test_clock_advance", data: { test_clock_id: TEST_CLOCK } },
	},
] as const satisfies readonly JobTemplate[];

const BENEFIT_PAYLOAD = {
	benefitGrantId: BENEFIT_GRANT,
	benefitId: BENEFIT,
	customerId: CUSTOMER,
} as const;

const deliverTemplate = (service: string) =>
	({
		id: "deliver",
		label: `Grant ${service} benefit`,
		name: "deliver",
		data: BENEFIT_PAYLOAD,
	}) as const satisfies JobTemplate;

const benefitTemplates = (service: string) =>
	[
		deliverTemplate(service),
		{
			id: "revoke",
			label: `Revoke ${service} benefit`,
			name: "revoke",
			data: BENEFIT_PAYLOAD,
		},
	] as const satisfies readonly JobTemplate[];

export const DISCORD_TEMPLATES = benefitTemplates("Discord");
export const GITHUB_TEMPLATES = benefitTemplates("GitHub");
export const SLACK_TEMPLATES = [
	deliverTemplate("Slack"),
] as const satisfies readonly JobTemplate[];

export const BETTER_AUTH_TEMPLATES = [
	{
		id: "syncSubject",
		label: "Sync signed-in user",
		name: "syncSubject",
		data: {
			auth_subject_id: AUTH_SUBJECT,
			email: EMAIL,
			email_verified: true,
			name: "Amina Wanjiru",
		},
	},
	{
		id: "cleanupSubject",
		label: "Clean up deleted user",
		name: "cleanupSubject",
		data: { auth_subject_id: AUTH_SUBJECT },
	},
	{
		id: "auditLinks",
		label: "Audit customer links",
		name: "auditLinks",
		data: { customer_id: CUSTOMER },
	},
] as const satisfies readonly JobTemplate[];

export const JOB_TEMPLATES: Readonly<Record<string, readonly JobTemplate[]>> = {
	webhook: WEBHOOK_TEMPLATES,
	payment: PAYMENT_TEMPLATES,
	invoice: INVOICE_TEMPLATES,
	subscription: SUBSCRIPTION_TEMPLATES,
	email: EMAIL_TEMPLATES,
	testClock: TEST_CLOCK_TEMPLATES,
	"plugin:discord": DISCORD_TEMPLATES,
	"plugin:github": GITHUB_TEMPLATES,
	"plugin:slack": SLACK_TEMPLATES,
	"plugin:betterAuth": BETTER_AUTH_TEMPLATES,
};

export const templatesForQueue = (
	key: string | undefined,
): readonly JobTemplate[] =>
	key === undefined ? [] : (JOB_TEMPLATES[key] ?? []);

export const templateForJob = (
	key: string | undefined,
	name: string,
	data: Readonly<Record<string, unknown>> | undefined,
): JobTemplate | undefined => {
	const templates = templatesForQueue(key);
	const type = data?.type;
	return typeof type === "string"
		? templates.find((template) => template.data.type === type)
		: templates.find((template) => template.name === name);
};
