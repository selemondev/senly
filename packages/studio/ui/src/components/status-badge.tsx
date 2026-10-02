import { Badge } from "@senly/ui/badge";
import type { ReactElement, ReactNode } from "react";

import type { StatusTone } from "../lib/domain-format";

/** A status word in its tone; the tone layer is `.domain-status[data-tone]`. */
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

/** A status cell: its badge(s), and a muted note such as "Cancels Jan 24". */
export const StatusCell = ({
	children,
	note,
}: {
	children: ReactNode;
	note?: ReactNode;
}): ReactElement => (
	<span className="domain-status-cell">
		{children}
		{note === undefined || note === null ? null : (
			<span className="domain-note">{note}</span>
		)}
	</span>
);
