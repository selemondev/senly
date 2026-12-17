import { Badge } from "@senly/ui/react/badge";
import { Button } from "@senly/ui/react/button";
import { X } from "lucide-react";
import type { ReactElement } from "react";

import { formatListTime, listTimeTitle } from "../lib/domain-format";

export const CreatedBeforeChip = ({
	iso,
	onClear,
}: {
	iso: string;
	onClear: () => void;
}): ReactElement => (
	<div className="domain-chip-group domain-chip-group--filter">
		<Badge variant="outline" className="domain-chip" title={listTimeTitle(iso)}>
			<span className="domain-chip__value domain-chip__value--name">
				Created before <time dateTime={iso}>{formatListTime(iso)}</time>
			</span>
		</Badge>
		<Button
			variant="ghost"
			size="icon-xs"
			aria-label="Clear created before filter"
			onClick={onClear}
		>
			<X aria-hidden="true" />
		</Button>
	</div>
);
