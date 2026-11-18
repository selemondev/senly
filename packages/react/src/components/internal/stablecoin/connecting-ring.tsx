import type { NetworkLogo } from "@senly/billing-core";

import { WalletIcon } from "./wallet-row";

export function ConnectingRing({
	icon,
	name,
	logo,
}: {
	icon: string | null;
	name: string;
	logo?: NetworkLogo | null;
}) {
	return (
		<div className="senly-checkout__connecting" aria-hidden="true">
			<svg
				className="senly-checkout__connecting-ring"
				viewBox="0 0 88 88"
				fill="none"
				focusable="false"
			>
				<circle
					className="senly-checkout__connecting-track"
					cx="44"
					cy="44"
					r="42"
					strokeWidth="2.5"
				/>
				<circle
					className="senly-checkout__connecting-arc"
					cx="44"
					cy="44"
					r="42"
					strokeWidth="2.5"
					strokeLinecap="round"
					pathLength="100"
					strokeDasharray="22 78"
				/>
			</svg>
			<span className="senly-checkout__connecting-icon">
				<WalletIcon icon={icon} name={name} logo={logo} />
			</span>
		</div>
	);
}
