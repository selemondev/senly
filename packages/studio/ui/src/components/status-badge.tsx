import { Badge } from "@senly/ui/react/badge";
import type { ReactElement, ReactNode } from "react";

import type { StatusTone } from "../lib/domain-format";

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
		<Badge
			variant="secondary"
			className="domain-status domain-http-method"
			data-tone={HTTP_METHOD_TONES.get(upper) ?? "neutral"}
		>
			{upper}
		</Badge>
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

export const StatusBadge = ({
	tone,
	title,
	children,
}: {
	tone: StatusTone;
	title?: string | undefined;
	children: ReactNode;
}): ReactElement => (
	<Badge
		variant="secondary"
		className="domain-status"
		data-tone={tone}
		title={title}
	>
		{children}
	</Badge>
);
