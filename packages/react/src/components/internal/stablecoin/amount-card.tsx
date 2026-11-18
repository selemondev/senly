import type { NetworkLogo } from "@senly/billing-core";
import type { ReactNode } from "react";

import { LogoMark } from "./logo";

type AmountCardProps = {
	amount: string;
	asset: string;
	assetLogo?: NetworkLogo | null;
	fiat: ReactNode;
	countdown: string | null;
	countdownLabel: ReactNode;
	paused: boolean;
};

export function AmountCard({
	amount,
	asset,
	assetLogo,
	fiat,
	countdown,
	countdownLabel,
	paused,
}: AmountCardProps) {
	return (
		<div className="senly-checkout__amount-card">
			<p className="senly-checkout__amount-card-token" translate="no">
				{assetLogo ? (
					<LogoMark
						className="senly-checkout__amount-card-logo"
						logo={assetLogo}
					/>
				) : null}
				<span className="senly-checkout__amount-card-value">
					{amount} {asset}
				</span>
			</p>
			<p className="senly-checkout__amount-card-fiat">{fiat}</p>
			{countdown !== null ? (
				<p
					className="senly-checkout__pill senly-checkout__amount-card-countdown"
					data-paused={paused ? "" : undefined}
				>
					{countdownLabel}
				</p>
			) : null}
		</div>
	);
}
