const customerState = [
	"Each active grant identifies the benefit and its source. The helpers `check` and `checkFlag` return `allowed: true` for a live grant.",
	"Use `limit(state, key)` to read the limit from a benefit or an entitlement override. The `used` count changes through `billing.customers.limitUsage.change`, and `remaining` becomes negative when usage exceeds the limit.",
	"Each entry in `usage_limits` pairs an alert limit with usage for the period. When a limit blocks the meter, `checkUsage` returns `allowed: false`.",
	"Check access on the server with fresh customer state. After `customer.state_changed` or `benefit.updated`, refresh the cached state if the new `version` is higher.",
];

const lostAdvance =
	"If an advance stalls for 60 seconds with no job waiting, the clock enters `FAILED` with cause `TEST_CLOCK_ADVANCE_LOST`.";

const descriptions = new Map<string, string[]>(
	Object.entries<string[]>({
		"customers.state": customerState,
		"customers.stateByExternalId": customerState,
		"customers.export": [
			"The export includes the customer record, payer identifiers, transaction IDs and refund parties. Wallet addresses appear in full until anonymization or removal under the retention policy.",
			"Meter credits include adjustments and remainders, and usage counters include their change history. Each export creates an audit log entry.",
		],
		"checkout.sessions.create": [
			"Pass the line items and either an existing `customer_id` or a guest’s `customer_email`. Use `PAYMENT` for a one-time purchase and `SUBSCRIPTION` for recurring or metered prices.",
			"To send the buyer to a checkout page, set `checkout.base_url` to the site that serves it. Without `checkout`, the response has `null` for both `url` and `public_token`. Reuse the same `idempotencyKey` if you retry the request.",
		],
		"paymentLinks.create": [
			"Create a reusable link for a set of prices and quantities. Use one-time prices for a single purchase or recurring and metered prices with the same billing interval for a subscription.",
			"Your purchase page opens at `checkout.base_url` followed by `checkout.link_path` (default `/buy`) and the public link token. Submit the buyer’s email from that page to open a checkout session.",
		],
		"paymentLinks.createSession": [
			"Send the buyer’s email and optional name to start checkout. Each submission creates a separate guest customer, even if another record has the same email. For an existing account, call `billing.checkout.sessions.create` on your server with `customer_id`.",
			"Redirect the buyer to the returned `url`. The session has its own `public_token` and identifies the original link in `payment_link_id`. When an unpaid session expires, Senly marks an unused guest record as deleted. Other sessions, a balance or independent billing activity keep the record active.",
		],
		"checkout.sessions.switchCurrencyByPublicToken": [
			"Choose a currency from `alternate_currencies` while the session is open. A session allows four switches, and switching stops once a receipt exists or a phone prompt is pending.",
			"Switching cancels the unpaid intent and creates a new one in `REQUIRES_CONFIRMATION`. It replaces transfers without a receipt and keeps their matching keys reserved.",
		],
		"checkout.sessions.applyDiscountByPublicToken": [
			"An open session must allow promotion codes. The code must meet the date, redemption, minimum amount, customer, product and price restrictions.",
			"By default a new code replaces the previous one. When `discounts.maxStacked` exceeds one, codes accumulate up to that limit. An extra code returns 422 DISCOUNT_STACK_LIMIT_EXCEEDED.",
			"Check `amount_discount` and `amount_total` on the returned session.",
		],
		"checkout.sessions.payByPublicToken": [
			"Use the public token to pay for an open checkout session. A `PAYMENT` session charges the one-time prices. For a `SUBSCRIPTION` session, successful payment starts the subscription and pays the first invoice.",
			"The total includes line items and product tax, less the session discount. If a trial or discount brings the total to zero, checkout completes without a charge.",
			"If a price is now inactive or archived, checkout returns 400 PRICE_NOT_ACTIVE before sending a payment prompt.",
		],
		"invoices.pdf": [
			"The A4 PDF includes the finalized invoice, seller details from `invoices.seller` and the customer’s information. It shows each charge, tax, applied balance, totals and receipt references.",
		],
		"meterEvents.create": [
			"The customer and event name determine where an idempotency key applies. Retrying with the same timestamp and properties returns the stored event. Changing either value returns 422 IDEMPOTENCY_KEY_REUSE.",
			"Events more than five minutes ahead return 400 TIMESTAMP_IN_FUTURE. Events older than 35 days return 400 TIMESTAMP_TOO_OLD, and events for a period already billed return 400 TIMESTAMP_IN_INVOICED_PERIOD.",
			"Metered, tiered and volume prices allow late readings for `metering.finalizationGraceMinutes` after the period ends, 60 minutes by default. Readings dated in that period count toward its renewal invoice.",
			"If an event exceeds an alert limit with `stop_at_limit` enabled, the request returns 409 USAGE_LIMIT_REACHED.",
		],
		"meters.rebuildUsage": [
			"Rebuild hourly totals from events that have not been canceled. Pass `customer_id` for one customer or omit it to rebuild all customers, each in a separate transaction.",
			"The result includes the rebuild ID. Repeating the rebuild with the same events produces the same totals. If the rebuild cannot start, the request returns 503 SERVICE_UNAVAILABLE.",
		],
		"paymentReceipts.resolve": [
			"For an `UNMATCHED` or `NEEDS_REVIEW` receipt, apply the payment to an attempt, credit a customer or ignore the receipt. Pass `idempotencyKey` in the second argument and reuse it for retries.",
			"An operator must approve requests with `override_screening`, `confirm_competing_hints` or `transfer_predates_attempt`. Approval also applies when you apply or credit a receipt that a buyer reported.",
			"An attempt also needs approval if the buyer reported a transaction for it or the amount reaches the asset’s `high_value_from` threshold.",
			"In these cases, a 202 response identifies the pending approval. The receipt stays unchanged until `billing.operatorApprovals.approve` runs the action.",
		],
		"refunds.create": [
			"Create a refund for a successful payment intent, passing `idempotencyKey` in the second argument. The refund starts in `PENDING`. Call `billing.refunds.process` to submit it to the original provider.",
			"For partial refunds, use an amount that meets the provider’s payment increment. Only an external reversal can use the `EXTERNAL_REVERSAL` reason.",
			"If the receipt funded a customer balance, creating the refund sets `from_balance` and debits that balance. Insufficient credit returns 409 CUSTOMER_BALANCE_INSUFFICIENT. A failed refund keeps the debit until retry or cancellation, and cancellation restores the credit.",
			"For transfers you send and record yourself, provide `actor`, `reason` and `destination`. The transfer starts in `awaiting_transfer`. A different destination from the payer’s address requires `destination_override`.",
			"The destination must have a valid format and checksum. The zero address, token contracts and the server’s receiving account are invalid. A different address that matches the payer’s first and last four characters after the network prefix is also invalid.",
			"When configured, `screenTransfer` checks the destination. A review decision, an error or a five-second timeout puts the refund on hold.",
			"An override, a screening hold or an amount at or above `high_value_from` requires operator approval. The response returns 202 with `awaiting_approval` and a pending `refund.transfer` request. The amount stays reserved and the refund counts as in progress.",
		],
		"reports.revenue": [
			"Each row reports payments, refunds, net revenue and VAT for one period and currency. Amounts use that currency’s minor units.",
			"`invoiced` totals invoices finalized during the period. `voided` counts the uncredited part of finalized invoices voided during that period. `credit_notes` totals credits issued less credits voided.",
			"Subtract `voided` and `credit_notes` from `invoiced` to get `net_invoiced`. The `uncollectible` field totals balances due on invoices marked uncollectible during the period.",
		],
		"subscriptions.create": [
			"A subscription needs at least one item with a recurring price. Pass `items` for a regular plan, or `phases` for a sequence such as a trial followed by introductory and regular prices.",
			"The first phase starts immediately. For multiple phases, the result includes the schedule that applies later phases at renewal.",
			"Retrying with the same idempotency key and input returns the original result. Changing the input with the same key returns 422 IDEMPOTENCY_KEY_REUSE.",
		],
		"testClocks.delete": [
			"Deleting a clock removes its customers, cancels their subscriptions and voids draft and open invoices. It also cancels unsent payment intents and pending refunds and payouts. Each change produces an event.",
			"An advancing clock returns 409 TEST_CLOCK_ADVANCING. A payment intent in `PROCESSING` or `REQUIRES_ACTION` blocks deletion with 409 PAYMENT_IN_PROGRESS. The same applies to a processing refund or payout and a partly paid draft or open invoice.",
			lostAdvance + " Deletion can then proceed.",
		],
		"testClocks.advance": [
			"Pass either `to` in Unix seconds or `next_event: true`. The response shows `ADVANCING`, and the `test_clock.ready` event signals completion.",
			"The next event can be a renewal, trial end, resume, incomplete subscription expiry, payment retry or invoice finalization. The clock processes the earliest one and stops. Reminders and payment status checks run along the way.",
			"Both options look ahead up to two billing periods of the shortest subscription on the clock, or two years without subscriptions.",
			lostAdvance + " The next advance starts at the clock’s current time.",
		],
	}),
);

export function operationDescription(
	method: string,
	fallback: string,
): string[] {
	return descriptions.get(method) ?? [fallback];
}
