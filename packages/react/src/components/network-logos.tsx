import {
	AIRTEL_MONEY_LOGO,
	MPESA_LOGO,
	type NetworkLogo,
} from "@senly/billing-core";
import type { SVGProps } from "react";

function LogoSvg({
	logo,
	...props
}: SVGProps<SVGSVGElement> & { logo: NetworkLogo }) {
	return (
		<svg aria-hidden="true" viewBox={logo.viewBox} {...props}>
			{logo.paths.map((path) => (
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
}

export function MpesaLogo(props: SVGProps<SVGSVGElement>) {
	return <LogoSvg logo={MPESA_LOGO} {...props} />;
}

export function AirtelMoneyLogo(props: SVGProps<SVGSVGElement>) {
	return <LogoSvg logo={AIRTEL_MONEY_LOGO} {...props} />;
}
