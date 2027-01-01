"use client";

import { createContext, useContext, type ReactNode } from "react";

import type { Example } from "../../lib/regional-examples";

const Currency = createContext<Example["currency"] | undefined>(undefined);

export function ExampleCurrencyProvider({
	exampleCurrency,
	children,
}: {
	exampleCurrency: Example["currency"];
	children: ReactNode;
}) {
	return (
		<Currency.Provider value={exampleCurrency}>{children}</Currency.Provider>
	);
}

export function useExampleCurrency(fallback: Example["currency"] = "USD") {
	return useContext(Currency) ?? fallback;
}

export function CurrencyCode({ secondary = false }: { secondary?: boolean }) {
	const currency = useExampleCurrency();
	return secondary ? (currency === "USD" ? "EUR" : "USD") : currency;
}
