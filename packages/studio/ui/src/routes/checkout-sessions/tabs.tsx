import { Tabs, TabsList, TabsTrigger } from "@senly/ui/react/tabs";
import { useNavigate } from "@tanstack/react-router";
import type { ReactElement } from "react";

import { initialPaymentLinksSearch } from "../payment-links/search";
import { initialPromotionCodesSearch } from "../promotion-codes/search";
import { initialCheckoutSessionsSearch } from "./search";

type CheckoutView = "sessions" | "links" | "codes";

export const CheckoutTabs = ({
	view,
}: {
	view: CheckoutView;
}): ReactElement => {
	const navigate = useNavigate();
	return (
		<>
			<h1 className="domain-list__title">Checkout</h1>
			<Tabs
				value={view}
				onValueChange={(next: CheckoutView) => {
					if (next === view) return;
					if (next === "sessions") {
						void navigate({
							to: "/checkout-sessions",
							search: initialCheckoutSessionsSearch,
							replace: true,
						});
					} else if (next === "links") {
						void navigate({
							to: "/payment-links",
							search: initialPaymentLinksSearch,
							replace: true,
						});
					} else {
						void navigate({
							to: "/promotion-codes",
							search: initialPromotionCodesSearch,
							replace: true,
						});
					}
				}}
			>
				<TabsList aria-label="Checkout views">
					<TabsTrigger value="sessions">Sessions</TabsTrigger>
					<TabsTrigger value="links">Payment links</TabsTrigger>
					<TabsTrigger value="codes">Promotion codes</TabsTrigger>
				</TabsList>
			</Tabs>
		</>
	);
};
