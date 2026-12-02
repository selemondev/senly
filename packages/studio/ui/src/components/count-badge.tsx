import { Badge } from "@senly/ui/react/badge";
import { Skeleton } from "@senly/ui/react/skeleton";
import type { ReactElement } from "react";

import "../routes/domain.css";

const COUNT = new Intl.NumberFormat("en-US");

export const CountBadge = ({
	count,
	variant = "secondary",
}: {
	count: number | undefined;
	variant?: "secondary" | "outline";
}): ReactElement =>
	count === undefined ? (
		<Skeleton
			className="domain-count domain-count--pending"
			aria-hidden="true"
		/>
	) : (
		<Badge variant={variant} className="domain-count">
			{COUNT.format(count)}
		</Badge>
	);

export const ListCountBadge = ({
	count,
	filtered,
}: {
	count: number | undefined;
	filtered: boolean;
}): ReactElement | null =>
	filtered && count === undefined ? null : <CountBadge count={count} />;
