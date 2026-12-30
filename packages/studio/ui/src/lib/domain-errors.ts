import { toast } from "@senly/ui/react/toast";

import { TEST_CLOCK_ADVANCING_REASON } from "../../../src/lanes/domain/contract";
import type { DomainErrorCode } from "../../../src/lanes/domain/contract";
import { ConnectorError } from "./connector";
import type { ConnectorFailureKind } from "./connector";
import { DomainLaneError } from "./domain-client";
import { JobsLaneError } from "./jobs-client";
import { explainJobsError } from "./jobs-errors";
import { usesCloudflareAccess } from "./pairing";

export type LaneCopy = { title: string; body: string };

const LANE_COPY: Record<DomainErrorCode, LaneCopy> = {
	unknown_customer: {
		title: "No such customer",
		body: "This instance has no customer with that id; it may have been deleted, or belong to another environment. Check the id, or find the customer in the list.",
	},
	unknown_payment_intent: {
		title: "No such payment intent",
		body: "This instance has no payment intent with that id; it may have been deleted, or belong to another environment. Check the id, or find the payment intent in the list.",
	},
	unknown_transaction: {
		title: "No such transaction",
		body: "This instance has no transaction with that id; it may have been deleted, or belong to another environment. Check the id, or find the transaction in the list.",
	},
	unknown_receipt: {
		title: "No such receipt",
		body: "This instance has no payment receipt with that id; it may belong to another environment. Check the id, or find the receipt in the list.",
	},
	unknown_refund: {
		title: "No such refund",
		body: "This instance has no refund with that id; it may belong to another environment. Check the id, or open the refund from its payment intent.",
	},
	refund_outcome_unknown: {
		title: "Refund outcome is unknown",
		body: "The provider start outcome for this refund is unknown, so it cannot be sent again. Reconcile the transfer with the provider before taking action.",
	},
	refund_awaiting_approval: {
		title: "Waiting for second approver",
		body: "This refund is awaiting approval and cannot attach a transaction until it is approved.",
	},
	operator_approval_pending: {
		title: "Waiting for a second operator",
		body: "A second operator must approve this action. Nothing changes until another operator approves it, or you approve it yourself after 24 hours.",
	},
	refund_duplicate_reference: {
		title: "Reference already has an unknown outcome",
		body: "A refund with this reference already has an unknown start outcome, so a second start is refused.",
	},
	unknown_provider_callback: {
		title: "No such callback",
		body: "This instance has no callback with that id; it may belong to another environment. Check the id, or find the callback in the list.",
	},
	unknown_payment_method: {
		title: "No such payment method",
		body: "This instance has no payment method with that id; it may belong to another environment. Check the id, or find the payment method in the list.",
	},
	unknown_benefit: {
		title: "No such benefit",
		body: "This instance has no benefit with that id; it may belong to another environment. Check the id, or find the benefit in the list.",
	},
	unknown_benefit_grant: {
		title: "No such grant",
		body: "This instance has no benefit grant with that id; it may belong to another environment. Check the id, or find the grant in the list.",
	},
	unknown_event: {
		title: "No such event",
		body: "This instance has no event with that id; it may have been deleted, or belong to another environment. Check the id, or find the event in the list.",
	},
	unknown_webhook_endpoint: {
		title: "No such webhook endpoint",
		body: "This instance has no webhook endpoint with that id; it may have been deleted, or belong to another environment. Check the id, or find the endpoint in the webhooks list.",
	},
	unknown_webhook_delivery: {
		title: "No such webhook delivery",
		body: "This instance has no webhook delivery with that id; it may have been deleted, or belong to another environment. Check the id, or find the delivery in the webhooks list.",
	},
	unknown_product: {
		title: "No such product",
		body: "This instance has no product with that id; it may have been deleted, or belong to another environment. Check the id, or find the product in the list.",
	},
	unknown_price: {
		title: "No such price",
		body: "This instance has no price with that id; it may have been deleted, or belong to another environment. Check the id, or find the price in the list.",
	},
	unknown_discount: {
		title: "No such discount",
		body: "This instance has no discount with that id; it may have been deleted, or belong to another environment. Check the id, or find the discount in the list.",
	},
	unknown_invoice: {
		title: "No such invoice",
		body: "This instance has no invoice with that id; it may have been deleted, or belong to another environment. Check the id, or find the invoice in the list.",
	},
	unknown_invoice_line: {
		title: "No such invoice line",
		body: "This invoice has no line with that id; it may have been removed. The invoice has been reloaded with its current lines.",
	},
	unknown_credit_note: {
		title: "No such credit note",
		body: "This instance has no credit note with that id; it may belong to another environment. Check the id, or find the credit note in the list.",
	},
	credit_note_not_voidable: {
		title: "This credit note can't be voided",
		body: "It is already void, its invoice is no longer open, or the customer already spent the balance it added. The credit note has been reloaded with its current status.",
	},
	credit_note_amount_exceeded: {
		title: "The credit is more than what is left",
		body: "The amount is more than the invoice, line or payment has left to credit. The invoice has been reloaded with its current credit notes.",
	},
	credit_note_refund_unavailable: {
		title: "The payment can't be refunded",
		body: "The invoice has no successful payment with enough left to refund. Credit the customer balance instead.",
	},
	credit_note_refund_not_whole: {
		title: "Refunds go back in whole units",
		body: "Enter an amount in whole currency units, or the full amount left to refund.",
	},
	unknown_payout: {
		title: "No such payout",
		body: "This instance has no payout with that id; it may belong to another environment. Check the id, or find the payout in the list.",
	},
	unknown_x402_payment: {
		title: "No such x402 payment",
		body: "This instance has no x402 payment with that id; it may belong to another environment. Check the id, or find the payment in the list.",
	},
	x402_payment_not_keepable: {
		title: "This payment can't be kept",
		body: "Only a payment that was paid but not delivered, with no open refund, can be kept. The payment has been reloaded with its current status.",
	},
	payout_already_processing: {
		title: "This payout is already being processed",
		body: "The provider already holds the request, so the payout can be neither processed again nor canceled. The payout has been reloaded with its current status.",
	},
	payout_outcome_unknown: {
		title: "Payout outcome is unknown",
		body: "The provider start outcome for this payout is unknown, so it cannot be sent again. Reconcile the transfer with the provider first.",
	},
	payout_status_changed: {
		title: "The payout's status changed",
		body: "Its status moved before this action reached the instance, so it no longer applies. The payout has been reloaded with the actions it allows now.",
	},
	payout_recipient_changed: {
		title: "The recipient changed",
		body: "Select the customer again and review the new phone number.",
	},
	payout_recipient_missing: {
		title: "The customer has no phone number",
		body: "Add a phone number to the customer, then create the payout again.",
	},
	payout_amount_not_whole: {
		title: "Check the payout amount",
		body: "Use the provider’s minimum amount and increment.",
	},
	payout_initiator_not_configured: {
		title: "Payouts are not set up",
		body: "Configure the payout provider credentials in the app, then try again.",
	},
	payout_balance_insufficient: {
		title: "The payout account balance is too low",
		body: "The payout account held less than the payout amount at the last balance read. Top up the account, refresh the balance, then process the payout again.",
	},
	payout_not_authorized: {
		title: "The payout was refused",
		body: "The app's payout authorization check refused this request. Review that check in createSenly, then try again.",
	},
	payout_amount_above_limit: {
		title: "The payout is above the single-payout limit",
		body: "The app's payouts.maxAmount option caps the amount of one payout. Enter a smaller amount, or raise the cap in createSenly.",
	},
	payout_daily_limit_exceeded: {
		title: "The daily payout limit is reached",
		body: "The payouts created in the last 24 hours plus this one are above the payouts.dailyLimit option. Wait for earlier payouts to leave the 24-hour window, or raise the limit in createSenly.",
	},
	unknown_subscription: {
		title: "No such subscription",
		body: "This instance has no subscription with that id; it may belong to another environment. Check the id, or find the subscription in the list.",
	},
	invoice_not_draft: {
		title: "This invoice is no longer a draft",
		body: "Only a draft invoice can be edited or have its lines changed, and this one has been finalized or voided. The invoice has been reloaded with its current status.",
	},
	invoice_has_no_lines: {
		title: "This invoice has no lines",
		body: "A draft needs at least one line before it can be finalized, and this one's lines were removed. The invoice has been reloaded; add a line, then finalize again.",
	},
	invoice_status_changed: {
		title: "The invoice's status changed",
		body: "Its status moved before this action reached the instance, so it no longer applies. The invoice has been reloaded with the actions it allows now.",
	},
	subscription_status_changed: {
		title: "The subscription's status changed",
		body: "Its status moved before this action reached the instance, so it no longer applies. The subscription has been reloaded with the actions it allows now.",
	},
	subscription_already_canceled: {
		title: "This subscription is already canceled",
		body: "It was canceled before this action reached the instance, so nothing else can change. The subscription has been reloaded with its current status.",
	},
	proration_credit_not_supported: {
		title: "This subscription cannot be credited",
		body: "The instance cannot credit the unused part of the period for this subscription. Untick the credit and try again.",
	},
	customer_balance_insufficient: {
		title: "The balance is too low",
		body: "The amount is larger than the customer's balance.",
	},
	balance_write_in_progress: {
		title: "This change is still being saved",
		body: "The first attempt with these details is still running on the instance. Submit again in a moment.",
	},
	balance_write_reused: {
		title: "The details changed after the first attempt",
		body: "The instance already holds a change under this request with other details. Submit again to save the details shown.",
	},
	customer_has_balance: {
		title: "This customer still has a balance",
		body: "A customer with a balance cannot be deleted. Debit every currency balance to zero first.",
	},
	customer_has_balance_refund: {
		title: "A balance refund is still open",
		body: "A refund from this customer's balance has not succeeded or been canceled. Wait for it to succeed, or cancel it once the provider confirms the reversal failed, then delete the customer.",
	},
	receipt_already_applied: {
		title: "This receipt is already applied",
		body: "An invoice or a customer balance already holds this payment. The receipt has been reloaded.",
	},
	receipt_unverified: {
		title: "The provider has not confirmed this payment",
		body: "The receipt can be credited once the provider confirms the payment. The receipt has been reloaded.",
	},
	receipt_conflicting: {
		title: "The provider sent conflicting confirmations",
		body: "The confirmations for this payment disagree on account, amount or payer. Check the transaction with the provider and record the payment by hand.",
	},
	receipt_not_reviewable: {
		title: "This receipt is no longer reviewable",
		body: "Another operator or background job already resolved or settled this receipt. The receipt has been reloaded with its current status.",
	},
	receipt_competing_hints: {
		title: "Competing payment attempt hints",
		body: "More than one payment attempt hints at this receipt. Verify which attempt owns the transfer and tick the competing-hints confirmation before resolving.",
	},
	receipt_screening_blocked: {
		title: "Screening check blocked this receipt",
		body: "This receipt failed screening. Tick the screening override confirmation only after compliance approval.",
	},
	receipt_predates_attempt: {
		title: "Transfer occurred before the attempt",
		body: "The transfer timestamp is earlier than the target payment attempt's creation time. Confirm that it still belongs to this attempt before applying.",
	},
	receipt_not_settled: {
		title: "This receipt is not settled",
		body: "Only settled balance-funded receipts can have their credit reassigned to another customer.",
	},
	receipt_not_balance_funded: {
		title: "No customer balance credit to reassign",
		body: "This receipt does not hold an active customer balance credit that can be moved to another customer.",
	},
	receipt_same_customer: {
		title: "Receipt already belongs to this customer",
		body: "Choose a different customer to move this receipt's balance credit to.",
	},
	unknown_payment_attempt: {
		title: "No such payment attempt",
		body: "This instance has no payment attempt with that id. Check the attempt id or pick one from the suggested matches.",
	},
	payment_attempt_not_applicable: {
		title: "Attempt cannot accept this receipt",
		body: "The selected payment attempt is already settled, canceled, or does not match the receipt's network, asset, and currency.",
	},
	unknown_checkout_session: {
		title: "No such checkout session",
		body: "This instance has no checkout session with that id; it may belong to another environment. Check the id, or find the session in the list.",
	},
	checkout_session_not_open: {
		title: "This session is no longer open",
		body: "It completed or expired before this action reached the instance, so it can no longer change. The session has been reloaded with its current status.",
	},
	checkout_create_in_progress: {
		title: "This session is still being created",
		body: "The first attempt with these details is still running on the instance. Wait a moment, then submit again: the same request answers that session instead of creating a second one.",
	},
	unknown_meter: {
		title: "No such meter",
		body: "This instance has no meter with that id; it may belong to another environment. Check the id, or find the meter in the list.",
	},
	customer_has_no_external_id: {
		title: "This customer has no external ID",
		body: "Usage events find their customer by external ID. Give this customer one, or record the event for a customer that has one.",
	},
	payment_in_progress: {
		title: "A payment is in progress",
		body: "A payment here has not settled yet, so nothing was changed. This page has been reloaded; try again once the payment shows its result.",
	},
	payment_method_changed: {
		title: "The payment method changed",
		body: "It was detached, attached to another customer or deleted before this action reached the instance, so nothing was changed. Reload the page to see its current state.",
	},
	unknown_test_clock: {
		title: "No such test clock",
		body: "This instance has no test clock with that id; it may have been deleted. Find the clock in the list.",
	},
	test_clock_advancing: {
		title: TEST_CLOCK_ADVANCING_REASON,
		body: "Wait for the advance to finish, then advance again.",
	},
	test_clock_payment_in_progress: {
		title: "Money on this test clock has not settled",
		body: "A payment or refund on this clock is still in progress, or an invoice is partly paid. Advance the clock until the payment or refund settles, or pay the invoice, then delete the clock.",
	},
	test_clocks_disabled: {
		title: "Test clocks are turned off",
		body: "Set `testClocks: true` in createSenly and run the app with NODE_ENV=development to use them.",
	},
	github_not_configured: {
		title: "GitHub is not set up",
		body: "Add the github plugin to createSenly to pick a repository.",
	},
	github_repositories_unavailable: {
		title: "GitHub did not list the repositories",
		body: "Check the github plugin's credential in createSenly, then try again.",
	},
	customer_state_unavailable: {
		title: "Current benefits are unavailable",
		body: "Upgrade @senly/core to see current benefits.",
	},
	domain_unavailable: {
		title: "Studio cannot read this instance",
		body: "The connector reached the app but could not read its Senly context. Check that the instance finished booting, then try again.",
	},
	invalid_query: {
		title: "That request does not make sense",
		body: "The address has a filter, sort or page value Studio does not recognize. Clearing the filter and starting from the first page usually fixes a hand-edited URL.",
	},
	read_only: {
		title: "Studio is read-only",
		body: "Studio was started with --read-only, so it reads data and refuses every change. Start it again without the flag to make changes.",
	},
	invalid_time_zone: {
		title: "Unknown time zone",
		body: "The instance accepts IANA time zone names such as Africa/Nairobi or Europe/London.",
	},
	invalid_input: {
		title: "The change was not saved",
		body: "One of the fields has a value the instance does not accept.",
	},
	write_failed: {
		title: "The write did not go through",
		body: "The instance refused this change and nothing was saved. The connector's own output carries the reason.",
	},
};

export const RECONNECT_INSTRUCTION =
	"Start the connector in the project, then open the pairing link it prints.";

export const CONNECTOR_COPY: Record<ConnectorFailureKind, LaneCopy> = {
	unreachable: {
		title: "The connector stopped answering",
		body: RECONNECT_INSTRUCTION,
	},
	unauthorized: {
		title: "This pairing expired",
		body: "The connector prints a new pairing link on every run. Open the link from the current run.",
	},
	forbidden: {
		title: "Origin not allowed",
		body: "The connector refused this page's address. Open Studio from the URL the connector printed.",
	},
	protocol: {
		title: "Studio cannot read the connector's response",
		body: "Studio and the connector are likely different versions. Update @senly/studio in the project, restart the connector, then open the pairing link it prints.",
	},
};

export const connectorErrorCopy = (kind: ConnectorFailureKind): LaneCopy => {
	if (!usesCloudflareAccess()) return CONNECTOR_COPY[kind];
	if (kind === "unauthorized" || kind === "forbidden")
		return {
			title: "Studio requires owner access",
			body: "Reload the page to sign in with Cloudflare Access.",
		};
	if (kind === "protocol")
		return {
			title: CONNECTOR_COPY.protocol.title,
			body: "Deploy the same Studio version on the Worker and the connector.",
		};
	return {
		title: "Studio cannot reach the connector",
		body: "Make sure the production connector is running, then reload the page.",
	};
};

const API_MESSAGE_CODES: Partial<Record<DomainErrorCode, true>> = {
	invalid_input: true,
	invalid_time_zone: true,
	test_clock_advancing: true,
	test_clocks_disabled: true,
	github_repositories_unavailable: true,
	customer_state_unavailable: true,
	operator_approval_pending: true,
};

export const UNEXPLAINED_FAILURE_COPY: LaneCopy = {
	title: "Studio couldn't finish the request",
	body: "Check the connector's terminal output, then try again.",
};

export const explainDomainError = (error: Error): LaneCopy => {
	if (error instanceof DomainLaneError) {
		const copy = LANE_COPY[error.code];
		return API_MESSAGE_CODES[error.code] === true
			? { title: copy.title, body: error.message }
			: copy;
	}
	if (error instanceof JobsLaneError) return explainJobsError(error);
	if (error instanceof ConnectorError) return connectorErrorCopy(error.kind);
	return {
		title: UNEXPLAINED_FAILURE_COPY.title,
		body: `${UNEXPLAINED_FAILURE_COPY.body} (${error.message})`,
	};
};

export const toastDomainError = (error: Error): void => {
	const copy = explainDomainError(error);
	toast.error({ title: copy.title, description: copy.body });
};

const STALE_INVOICE_CODES: Partial<Record<DomainErrorCode, true>> = {
	invoice_has_no_lines: true,
	invoice_not_draft: true,
	invoice_status_changed: true,
	payment_in_progress: true,
	unknown_invoice_line: true,
};

export const isStaleInvoiceWrite = (error: Error): boolean =>
	error instanceof DomainLaneError && STALE_INVOICE_CODES[error.code] === true;

const STALE_CREDIT_NOTE_CODES: Partial<Record<DomainErrorCode, true>> = {
	credit_note_amount_exceeded: true,
	credit_note_not_voidable: true,
	invoice_status_changed: true,
	payment_in_progress: true,
	unknown_invoice_line: true,
};

export const isStaleCreditNoteWrite = (error: Error): boolean =>
	error instanceof DomainLaneError &&
	STALE_CREDIT_NOTE_CODES[error.code] === true;

const STALE_PAYOUT_CODES: Partial<Record<DomainErrorCode, true>> = {
	payout_already_processing: true,
	payout_outcome_unknown: true,
	payout_status_changed: true,
};

export const isStalePayoutWrite = (error: Error): boolean =>
	error instanceof DomainLaneError && STALE_PAYOUT_CODES[error.code] === true;

const STALE_REFUND_CODES: Partial<Record<DomainErrorCode, true>> = {
	refund_outcome_unknown: true,
	refund_awaiting_approval: true,
	refund_duplicate_reference: true,
};

export const isStaleX402Keep = (error: Error): boolean =>
	error instanceof DomainLaneError &&
	error.code === "x402_payment_not_keepable";

export const isStaleRefundWrite = (error: Error): boolean =>
	error instanceof DomainLaneError && STALE_REFUND_CODES[error.code] === true;

const STALE_SUBSCRIPTION_CODES: Partial<Record<DomainErrorCode, true>> = {
	payment_in_progress: true,
	subscription_already_canceled: true,
	subscription_status_changed: true,
};

export const isStaleSubscriptionWrite = (error: Error): boolean =>
	error instanceof DomainLaneError &&
	STALE_SUBSCRIPTION_CODES[error.code] === true;

const STALE_CHECKOUT_SESSION_CODES: Partial<Record<DomainErrorCode, true>> = {
	checkout_session_not_open: true,
};

export const isStaleCheckoutSessionWrite = (error: Error): boolean =>
	error instanceof DomainLaneError &&
	STALE_CHECKOUT_SESSION_CODES[error.code] === true;

const STALE_PAYMENT_METHOD_CODES: Partial<Record<DomainErrorCode, true>> = {
	unknown_payment_method: true,
	invalid_input: true,
};

export const isStalePaymentMethodWrite = (error: Error): boolean =>
	error instanceof DomainLaneError &&
	STALE_PAYMENT_METHOD_CODES[error.code] === true;

const STALE_BALANCE_CODES: Partial<Record<DomainErrorCode, true>> = {
	customer_balance_insufficient: true,
	balance_write_reused: true,
};

export const isStaleBalanceWrite = (error: Error): boolean =>
	error instanceof DomainLaneError && STALE_BALANCE_CODES[error.code] === true;

const STALE_RECEIPT_CREDIT_CODES: Partial<Record<DomainErrorCode, true>> = {
	invoice_status_changed: true,
	payment_in_progress: true,
	receipt_already_applied: true,
	receipt_unverified: true,
	receipt_conflicting: true,
	receipt_not_reviewable: true,
	receipt_not_settled: true,
	receipt_not_balance_funded: true,
};

export const isStaleReceiptCredit = (error: Error): boolean =>
	error instanceof DomainLaneError &&
	STALE_RECEIPT_CREDIT_CODES[error.code] === true;

const STALE_BENEFIT_CODES: Partial<Record<DomainErrorCode, true>> = {
	unknown_benefit: true,
	unknown_product: true,
	invalid_input: true,
};

export const isStaleBenefitWrite = (error: Error): boolean =>
	error instanceof DomainLaneError && STALE_BENEFIT_CODES[error.code] === true;
