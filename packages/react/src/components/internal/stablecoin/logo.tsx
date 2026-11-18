import { type NetworkLogo, scopeNetworkLogo } from "@senly/billing-core";
import { type SVGProps, useId } from "react";

type LogoMarkProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
	logo: NetworkLogo;
	size?: number;
};

export function LogoMark({ logo, size, ...props }: LogoMarkProps) {
	const scoped = scopeNetworkLogo(logo, useId());
	return (
		<svg
			aria-hidden="true"
			focusable="false"
			viewBox={scoped.viewBox}
			width={size}
			height={size}
			{...props}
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
			{scoped.paths.map((path, index) => (
				<path
					key={index}
					d={path.d}
					fill={path.fill}
					fillRule={path.fillRule}
					stroke={path.stroke}
					strokeWidth={path.strokeWidth}
				/>
			))}
		</svg>
	);
}
