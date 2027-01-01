"use client";

import { Checkout } from "@senly/react";
import { useState } from "react";

import { useExampleCurrency } from "../docs/example-currency";

import "./checkout-demo.css";
import {
	createDemoCheckout,
	DEMO_PLAN_PRICE,
	DEMO_SEAT_PRICE,
	type DemoCurrency,
} from "./stablecoin-demo-client";

const DISCOUNT_CODE = "LAUNCH20";
const REJECTED = "This code isn't valid";

function AcmeProArt() {
	return (
		<svg
			viewBox="0 0 40 40"
			aria-hidden="true"
			style={{ color: "var(--senly-color-muted-foreground)" }}
		>
			<rect width="40" height="40" fill="var(--senly-color-muted)" />
			<rect
				x="8.5"
				y="10.5"
				width="23"
				height="19"
				rx="3"
				fill="var(--senly-color-card)"
				stroke="currentColor"
				strokeOpacity="0.2"
			/>
			<path d="M8.5 15.5h23" stroke="currentColor" strokeOpacity="0.14" />
			<circle cx="11.5" cy="13" r="0.75" fill="currentColor" opacity="0.4" />
			<circle cx="14" cy="13" r="0.75" fill="currentColor" opacity="0.4" />
			<rect
				x="12"
				y="23"
				width="2.5"
				height="3.5"
				rx="0.75"
				fill="currentColor"
				opacity="0.3"
			/>
			<rect
				x="16"
				y="21"
				width="2.5"
				height="5.5"
				rx="0.75"
				fill="currentColor"
				opacity="0.3"
			/>
			<rect
				x="20"
				y="19.5"
				width="2.5"
				height="7"
				rx="0.75"
				fill="currentColor"
				opacity="0.3"
			/>
			<rect
				x="24"
				y="18"
				width="2.5"
				height="8.5"
				rx="0.75"
				fill="var(--senly-color-brand)"
			/>
		</svg>
	);
}

function ExtraSeatArt() {
	return (
		<svg
			viewBox="0 0 40 40"
			aria-hidden="true"
			style={{ color: "var(--senly-color-muted-foreground)" }}
		>
			<rect width="40" height="40" fill="var(--senly-color-muted)" />
			<rect
				x="12.5"
				y="8.5"
				width="20"
				height="14"
				rx="2.5"
				fill="var(--senly-color-card)"
				stroke="currentColor"
				strokeOpacity="0.14"
			/>
			<rect
				x="7.5"
				y="14.5"
				width="22"
				height="16"
				rx="2.5"
				fill="var(--senly-color-card)"
				stroke="currentColor"
				strokeOpacity="0.22"
			/>
			<rect
				x="10.5"
				y="19"
				width="5"
				height="4"
				rx="1"
				fill="currentColor"
				opacity="0.3"
			/>
			<rect
				x="18"
				y="19.5"
				width="8"
				height="1.5"
				rx="0.75"
				fill="currentColor"
				opacity="0.3"
			/>
			<rect
				x="18"
				y="22.5"
				width="5.5"
				height="1.5"
				rx="0.75"
				fill="currentColor"
				opacity="0.2"
			/>
			<circle cx="26" cy="27" r="1.25" fill="var(--senly-color-brand)" />
		</svg>
	);
}

const LINE_ITEM_IMAGES = {
	[DEMO_PLAN_PRICE]: <AcmeProArt />,
	[DEMO_SEAT_PRICE]: <ExtraSeatArt />,
};

export function CheckoutDemo() {
	const primary = useExampleCurrency("KES");
	const [discounted, setDiscounted] = useState(true);
	const [discountError, setDiscountError] = useState<string>();
	const [run, setRun] = useState(0);
	const [currency, setCurrency] = useState<DemoCurrency>(primary);
	const [demo, setDemo] = useState(() =>
		createDemoCheckout({ currency: primary, discounted: true }),
	);

	const restart = (next: { currency: DemoCurrency; discounted: boolean }) => {
		demo.client.destroy();
		setDemo(createDemoCheckout({ ...next, primary }));
	};

	return (
		<div className="flex w-full min-w-0 justify-center">
			<Checkout
				key={run}
				className="ui-checkout-demo"
				merchant={{ name: "Acme" }}
				product={{ name: "Acme Pro" }}
				mode="subscription"
				client={demo.client}
				wallets={demo.wallets}
				onCurrencyChange={(next) => {
					if (next === primary || next === "USD") setCurrency(next);
				}}
				priceNote="per month"
				lineItemImages={LINE_ITEM_IMAGES}
				discount={
					discounted ? { code: DISCOUNT_CODE, label: "20% off" } : undefined
				}
				defaultDiscountCode={DISCOUNT_CODE}
				onDiscountCodeChange={() => setDiscountError(undefined)}
				discountError={discountError}
				onApplyDiscount={(code) => {
					if (code.trim().toUpperCase() === DISCOUNT_CODE) {
						setDiscounted(true);
						setDiscountError(undefined);
						restart({ currency, discounted: true });
					} else {
						setDiscountError(REJECTED);
					}
				}}
				onRemoveDiscount={() => {
					setDiscounted(false);
					restart({ currency, discounted: false });
				}}
				locales="en-US"
				defaultEmail="ada@acme.dev"
				defaultFirstName="Lucas"
				defaultLastName="Meyer"
				defaultPhoneNumber="0712 345 678"
				allowBusiness
				onContinue={() => {
					restart({ currency: primary, discounted });
					setCurrency(primary);
					setRun((count) => count + 1);
				}}
			/>
		</div>
	);
}
