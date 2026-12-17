import { Badge, type BadgeProps } from "@senly/ui/react/badge";
import type { ReactElement } from "react";

import type { StatusTone } from "../lib/domain-format";

export const StatusBadge = ({
	tone,
	className,
	...props
}: Omit<BadgeProps, "variant"> & { tone: StatusTone }): ReactElement => (
	<Badge
		{...props}
		variant="secondary"
		className={className ? `domain-status ${className}` : "domain-status"}
		data-tone={tone}
	/>
);

const HTTP_METHOD_TONES: ReadonlyMap<string, StatusTone> = new Map([
	["GET", "info"],
	["HEAD", "info"],
	["POST", "positive"],
	["PUT", "warning"],
	["PATCH", "warning"],
	["DELETE", "negative"],
]);

export const HttpMethodBadge = ({
	method,
}: {
	method: string;
}): ReactElement => {
	const upper = method.toUpperCase();
	return (
		<StatusBadge
			className="domain-http-method"
			tone={HTTP_METHOD_TONES.get(upper) ?? "neutral"}
		>
			{upper}
		</StatusBadge>
	);
};

export const HttpRoute = ({
	method,
	url,
}: {
	method: string;
	url: string;
}): ReactElement => (
	<span className="domain-http-route" translate="no">
		<HttpMethodBadge method={method} />
		<span className="domain-http-route__url">{url}</span>
	</span>
);
