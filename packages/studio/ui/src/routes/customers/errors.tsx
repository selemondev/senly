import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import { Button, buttonVariants } from "@senly/ui/button";
import { Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import type { DomainErrorCode } from "../../../../src/lanes/domain/contract";
import { DomainLaneError } from "../../lib/domain-client";
import { explainDomainError } from "../../lib/domain-errors";
import { initialBenefitGrantsSearch } from "../benefit-grants/search";
import { initialBenefitsSearch } from "../benefits/search";
import { initialCallbacksSearch } from "../callbacks/search";
import { initialCheckoutSessionsSearch } from "../checkout-sessions/search";
import { initialCreditNotesSearch } from "../credit-notes/search";
import { initialDiscountsSearch } from "../discounts/search";
import { initialEventsSearch } from "../events/search";
import { initialInvoicesSearch } from "../invoices/search";
import { initialMetersSearch } from "../meters/search";
import { initialPaymentIntentsSearch } from "../payment-intents/search";
import { initialPaymentMethodsSearch } from "../payment-methods/search";
import { initialPayoutsSearch } from "../payouts/search";
import { initialPricesSearch } from "../prices/search";
import { initialProductsSearch } from "../products/search";
import { initialReceiptsSearch } from "../receipts/search";
import { initialSubscriptionsSearch } from "../subscriptions/search";
import { initialTransactionsSearch } from "../transactions/search";
import { initialWebhooksSearch } from "../webhooks/search";
import { initialX402PaymentsSearch } from "../x402-payments/format";
import { initialCustomersSearch } from "./search";

const LINK_CLASS = buttonVariants({ variant: "outline", size: "sm" });

const backToList = (code: DomainErrorCode | null): ReactNode => {
	switch (code) {
		case "unknown_customer":
			return (
				<Link
					to="/customers"
					search={initialCustomersSearch}
					className={LINK_CLASS}
				>
					Back to customers
				</Link>
			);
		case "unknown_payment_intent":
			return (
				<Link
					to="/payment-intents"
					search={initialPaymentIntentsSearch}
					className={LINK_CLASS}
				>
					Back to payment intents
				</Link>
			);
		case "unknown_transaction":
			return (
				<Link
					to="/transactions"
					search={initialTransactionsSearch}
					className={LINK_CLASS}
				>
					Back to transactions
				</Link>
			);
		case "unknown_receipt":
			return (
				<Link
					to="/receipts"
					search={initialReceiptsSearch}
					className={LINK_CLASS}
				>
					Back to receipts
				</Link>
			);
		case "unknown_refund":
			return (
				<Link
					to="/payment-intents"
					search={initialPaymentIntentsSearch}
					className={LINK_CLASS}
				>
					Back to payment intents
				</Link>
			);
		case "unknown_provider_callback":
			return (
				<Link
					to="/callbacks"
					search={initialCallbacksSearch}
					className={LINK_CLASS}
				>
					Back to callbacks
				</Link>
			);
		case "unknown_payment_method":
			return (
				<Link
					to="/payment-methods"
					search={initialPaymentMethodsSearch}
					className={LINK_CLASS}
				>
					Back to payment methods
				</Link>
			);
		case "unknown_benefit":
			return (
				<Link
					to="/benefits"
					search={initialBenefitsSearch}
					className={LINK_CLASS}
				>
					Back to benefits
				</Link>
			);
		case "unknown_benefit_grant":
			return (
				<Link
					to="/benefit-grants"
					search={initialBenefitGrantsSearch}
					className={LINK_CLASS}
				>
					Back to grants
				</Link>
			);
		case "unknown_event":
			return (
				<Link to="/events" search={initialEventsSearch} className={LINK_CLASS}>
					Back to events
				</Link>
			);
		case "unknown_webhook_endpoint":
		case "unknown_webhook_delivery":
			return (
				<Link
					to="/webhooks"
					search={initialWebhooksSearch}
					className={LINK_CLASS}
				>
					Back to webhooks
				</Link>
			);
		case "unknown_product":
			return (
				<Link
					to="/products"
					search={initialProductsSearch}
					className={LINK_CLASS}
				>
					Back to products
				</Link>
			);
		case "unknown_price":
			return (
				<Link to="/prices" search={initialPricesSearch} className={LINK_CLASS}>
					Back to prices
				</Link>
			);
		case "unknown_discount":
			return (
				<Link
					to="/discounts"
					search={initialDiscountsSearch}
					className={LINK_CLASS}
				>
					Back to discounts
				</Link>
			);
		case "unknown_invoice":
			return (
				<Link
					to="/invoices"
					search={initialInvoicesSearch}
					className={LINK_CLASS}
				>
					Back to invoices
				</Link>
			);
		case "unknown_subscription":
			return (
				<Link
					to="/subscriptions"
					search={initialSubscriptionsSearch}
					className={LINK_CLASS}
				>
					Back to subscriptions
				</Link>
			);
		case "unknown_checkout_session":
			return (
				<Link
					to="/checkout-sessions"
					search={initialCheckoutSessionsSearch}
					className={LINK_CLASS}
				>
					Back to checkout sessions
				</Link>
			);
		case "unknown_meter":
			return (
				<Link to="/meters" search={initialMetersSearch} className={LINK_CLASS}>
					Back to meters
				</Link>
			);
		case "unknown_test_clock":
			return (
				<Link to="/test-clocks" className={LINK_CLASS}>
					Back to test clocks
				</Link>
			);
		case "unknown_credit_note":
			return (
				<Link
					to="/credit-notes"
					search={initialCreditNotesSearch}
					className={LINK_CLASS}
				>
					Back to credit notes
				</Link>
			);
		case "unknown_payout":
			return (
				<Link
					to="/payouts"
					search={initialPayoutsSearch}
					className={LINK_CLASS}
				>
					Back to payouts
				</Link>
			);
		case "unknown_x402_payment":
			return (
				<Link
					to="/x402-payments"
					search={initialX402PaymentsSearch}
					className={LINK_CLASS}
				>
					Back to x402 payments
				</Link>
			);
		default:
			return null;
	}
};

export const isRecordNotFound = (error: Error): boolean =>
	error instanceof DomainLaneError && error.code.startsWith("unknown_");

export const DomainErrorPanel = ({
	error,
	onRetry,
	headingLevel = 2,
	showBack = true,
	children,
}: {
	error: Error;
	onRetry?: () => void;
	headingLevel?: 1 | 2;
	showBack?: boolean;
	children?: ReactNode;
}): ReactElement => {
	const copy = explainDomainError(error);
	const code = error instanceof DomainLaneError ? error.code : null;
	const listLink = backToList(code);
	const back = showBack ? listLink : null;
	const retry = listLink === null ? onRetry : undefined;
	const Heading = headingLevel === 1 ? "h1" : "h2";

	return (
		<Alert variant="destructive" className="domain-error">
			<TriangleAlert aria-hidden="true" />
			<AlertTitle className="domain-error__head">
				<Heading
					className="domain-error__title"
					tabIndex={headingLevel === 1 ? -1 : undefined}
					data-landing={headingLevel === 1 ? "" : undefined}
				>
					{copy.title}
				</Heading>
				{code === null || code === "invalid_input" ? null : (
					<code className="domain-error__code" translate="no">
						{code}
					</code>
				)}
			</AlertTitle>
			<AlertDescription>
				<p className="domain-error__body">{copy.body}</p>

				{code === null ? (
					<p className="domain-error__detail">{error.message}</p>
				) : null}

				{retry === undefined &&
				back === null &&
				children === undefined ? null : (
					<div className="domain-error__actions">
						{back}
						{retry === undefined ? null : (
							<Button variant="outline" size="sm" onClick={retry}>
								Try again
							</Button>
						)}
						{children}
					</div>
				)}
			</AlertDescription>
		</Alert>
	);
};
