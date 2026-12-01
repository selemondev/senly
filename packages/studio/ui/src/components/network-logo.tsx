import {
	NETWORK_LOGOS,
	scopeNetworkLogo,
	stablecoinNetworkLogo,
} from "@senly/billing-core";
import type { NetworkLogo as Logo } from "@senly/billing-core";
import { useId } from "react";
import type { ReactElement } from "react";

import "./network-logo.css";

const MOBILE_MONEY_LOGOS: ReadonlyMap<string, Logo> = new Map(
	Object.entries(NETWORK_LOGOS),
);

export const networkLogo = (network: {
	id: string;
	slug: string;
}): Logo | null =>
	MOBILE_MONEY_LOGOS.get(network.slug) ??
	stablecoinNetworkLogo(network.id) ??
	stablecoinNetworkLogo(network.id.split(":")[0] ?? network.id);

export const NetworkLogo = ({ logo }: { logo: Logo }): ReactElement => {
	const scoped = scopeNetworkLogo(logo, useId());
	const [, , width = 1, height = 1] = scoped.viewBox
		.split(/[\s,]+/)
		.map(Number);
	return (
		<svg
			className="network-logo"
			data-wide={width / height > 1.5 ? "" : undefined}
			aria-hidden="true"
			focusable="false"
			viewBox={scoped.viewBox}
		>
			{scoped.gradients?.length ? (
				<defs>
					{scoped.gradients.map((gradient) => (
						<linearGradient
							key={gradient.id}
							id={gradient.id}
							x1={gradient.x1}
							y1={gradient.y1}
							x2={gradient.x2}
							y2={gradient.y2}
							gradientUnits="userSpaceOnUse"
						>
							{gradient.stops.map((stop) => (
								<stop
									key={stop.offset}
									offset={stop.offset}
									stopColor={stop.color}
								/>
							))}
						</linearGradient>
					))}
				</defs>
			) : null}
			{scoped.paths.map((path) => (
				<path
					key={path.d}
					d={path.d}
					fill={path.fill}
					fillRule={path.fillRule}
					stroke={path.stroke}
					strokeWidth={path.strokeWidth}
				/>
			))}
		</svg>
	);
};
