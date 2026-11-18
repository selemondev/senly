"use client";

import {
	Checkout,
	type AnimatedNumberFormat,
	type CheckoutStatus,
} from "@senly/react";
import { useEffect, useRef, useState } from "react";

import "./checkout-demo.css";
import { createDemoCheckout } from "./stablecoin-demo-client";

const KES_FORMAT: AnimatedNumberFormat = {
	style: "currency",
	currency: "KES",
	currencyDisplay: "code",
	maximumFractionDigits: 0,
};

const USD_FORMAT: AnimatedNumberFormat = {
	style: "currency",
	currency: "USD",
	currencyDisplay: "code",
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
};

const PRICES = {
	KES: {
		format: KES_FORMAT,
		plan: 2500,
		seat: 1000,
		subtotal: 3500,
		discount: -700,
	},
	USD: {
		format: USD_FORMAT,
		plan: 19.25,
		seat: 7.7,
		subtotal: 26.95,
		discount: -5.39,
	},
} as const;

type DemoCurrency = keyof typeof PRICES;

const DISCOUNT_CODE = "LAUNCH20";
const PROMPT_MS = 1800;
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

export function CheckoutDemo() {
	const [discounted, setDiscounted] = useState(true);
	const [discountError, setDiscountError] = useState<string>();
	const [status, setStatus] = useState<CheckoutStatus>("idle");
	const [currency, setCurrency] = useState<DemoCurrency>("KES");
	const prices = PRICES[currency];
	const total =
		Math.round(
			(discounted ? prices.subtotal + prices.discount : prices.subtotal) * 100,
		) / 100;
	const usdCentsRef = useRef(0);
	usdCentsRef.current = Math.round(
		(discounted
			? PRICES.USD.subtotal + PRICES.USD.discount
			: PRICES.USD.subtotal) * 100,
	);
	const [demo] = useState(() => createDemoCheckout(() => usdCentsRef.current));
	useEffect(() => {
		if (status !== "processing") return;
		const timer = window.setTimeout(() => setStatus("succeeded"), PROMPT_MS);
		return () => window.clearTimeout(timer);
	}, [status]);

	return (
		<div className="flex w-full min-w-0 justify-center">
			<Checkout
				className="ui-checkout-demo"
				merchant={{ name: "Acme" }}
				product={{ name: "Acme Pro" }}
				mode="subscription"
				client={demo.client}
				wallets={demo.wallets}
				onCurrencyChange={(next) => {
					if (next === "KES" || next === "USD") setCurrency(next);
				}}
				price={prices.plan}
				priceNote="per month"
				items={[
					{
						name: "Acme Pro",
						description: "Billed monthly",
						image: <AcmeProArt />,
						amount: prices.plan,
					},
					{
						name: "Extra seat",
						description: "Billed monthly",
						quantity: 2,
						image: <ExtraSeatArt />,
						amount: prices.seat,
					},
				]}
				summary={[
					{ label: "Subtotal", value: prices.subtotal },
					{ label: "Taxes", value: 0 },
					{ label: "Total due today", value: total, emphasis: true },
				]}
				discount={
					discounted
						? { code: DISCOUNT_CODE, label: "20% off", amount: prices.discount }
						: undefined
				}
				defaultDiscountCode={DISCOUNT_CODE}
				onDiscountCodeChange={() => setDiscountError(undefined)}
				discountError={discountError}
				onApplyDiscount={(code) => {
					if (code.trim().toUpperCase() === DISCOUNT_CODE) {
						setDiscounted(true);
						setDiscountError(undefined);
					} else {
						setDiscountError(REJECTED);
					}
				}}
				onRemoveDiscount={() => setDiscounted(false)}
				total={total}
				format={prices.format}
				locales="en-KE"
				status={status}
				defaultEmail="ada@acme.dev"
				defaultFirstName="Amani"
				defaultLastName="Otieno"
				defaultPhoneNumber="0712 345 678"
				allowBusiness
				onPay={() => setStatus("processing")}
				reference="ACME-7F3K2Q"
				onContinue={() => setStatus("idle")}
			/>
		</div>
	);
}
