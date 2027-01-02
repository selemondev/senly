import {
	carryIcon,
	type IconRect,
	type NetworkLogo,
} from "@senly/billing-core";
import { useLayoutEffect, useRef } from "react";

import { useWalletAccent, WalletIcon } from "./wallet-row";

export function ConnectingRing({
	icon,
	name,
	logo,
	from = null,
}: {
	icon: string | null;
	name: string;
	logo?: NetworkLogo | null;
	from?: IconRect | null;
}) {
	const style = useWalletAccent(name, icon, logo);
	const iconRef = useRef<HTMLSpanElement>(null);
	const carried = useRef(from);
	useLayoutEffect(() => {
		if (!iconRef.current) return;
		const animation = carryIcon(iconRef.current, carried.current);
		return () => animation?.cancel();
	}, []);
	return (
		<div
			style={style}
			className="senly-checkout__connecting"
			aria-hidden="true"
		>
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
			<span
				ref={iconRef}
				className="senly-checkout__connecting-icon"
				data-carried={from ? "" : undefined}
			>
				<WalletIcon icon={icon} name={name} logo={logo} />
			</span>
		</div>
	);
}
