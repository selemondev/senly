import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import { Button, buttonVariants } from "@senly/ui/button";
import { Link } from "@tanstack/react-router";
import { TriangleAlert } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import type { DomainErrorCode } from "../../../../src/lanes/domain/contract";
import { DomainLaneError } from "../../lib/domain-client";
import { explainDomainError } from "../../lib/domain-errors";
import { initialCheckoutSessionsSearch } from "../checkout-sessions/search";
import { initialDiscountsSearch } from "../discounts/search";
import { initialEventsSearch } from "../events/search";
import { initialInvoicesSearch } from "../invoices/search";
import { initialMetersSearch } from "../meters/search";
import { initialPaymentIntentsSearch } from "../payment-intents/search";
import { initialPricesSearch } from "../prices/search";
import { initialProductsSearch } from "../products/search";
import { initialSubscriptionsSearch } from "../subscriptions/search";
import { initialTransactionsSearch } from "../transactions/search";
import { initialWebhooksSearch } from "../webhooks/search";
import { initialCustomersSearch } from "./search";

const LINK_CLASS = buttonVariants({ variant: "outline", size: "sm" });

/**
 * A record that does not exist will not exist on a second read either, so a
 * not-found answer offers the list the record would live in instead of a
 * retry. `null` for every other code: those can pass on their own, and keep
 * "Try again". A concrete `to` per branch because TanStack derives each
 * route's search shape from the literal.
 */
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
		default:
			return null;
	}
};

export const DomainErrorPanel = ({
	error,
	onRetry,
	children,
}: {
	error: Error;
	onRetry?: () => void;
	children?: ReactNode;
}): ReactElement => {
	const copy = explainDomainError(error);
	const code = error instanceof DomainLaneError ? error.code : null;
	const back = backToList(code);
	const retry = back === null ? onRetry : undefined;

	return (
		<Alert variant="destructive" className="domain-error">
			<TriangleAlert aria-hidden="true" />
			<AlertTitle className="domain-error__head">
				<h2 className="domain-error__title">{copy.title}</h2>
				{code === null ? null : (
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
					// One row for every way out of this screen: a retry (or, for a
					// record that does not exist, its list) and whatever the page
					// adds (clearing a search that found nothing to read).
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
