import type { NetworkLogo } from "@senly/billing-core";
import type { SVGProps } from "react";

type LogoMarkProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
	logo: NetworkLogo;
	size?: number;
};

export function LogoMark({ logo, size, ...props }: LogoMarkProps) {
	return (
		<svg
			aria-hidden="true"
			focusable="false"
			viewBox={logo.viewBox}
			width={size}
			height={size}
			{...props}
		>
			{logo.paths.map((path, index) => (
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
