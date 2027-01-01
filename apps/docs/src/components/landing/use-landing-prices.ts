"use client";

import { useMemo } from "react";

import { landingPrices, type LandingCurrency } from "../../lib/landing-prices";
import { useExampleCurrency } from "../docs/example-currency";

export function useLandingPrices(fallback: LandingCurrency = "USD") {
	const currency = useExampleCurrency(fallback);
	return useMemo(() => landingPrices(currency), [currency]);
}
