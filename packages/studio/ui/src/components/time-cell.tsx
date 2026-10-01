import type { ReactElement } from "react";

import {
	formatListDate,
	formatListTime,
	listTimeTitle,
} from "../lib/domain-format";

/** Every list time: one format, the full local instant one hover away. */
export const TimeCell = ({
	iso,
	format = "datetime",
	prefix,
}: {
	iso: string | null;
	format?: "datetime" | "date";
	/** A word naming what the time is: "Due", "Renews", "Retry". */
	prefix?: string;
}): ReactElement => {
	if (iso === null) return <span className="domain-cell--muted">—</span>;
	const text = format === "date" ? formatListDate(iso) : formatListTime(iso);
	return (
		<time dateTime={iso} title={listTimeTitle(iso)}>
			{prefix === undefined ? text : `${prefix} ${text}`}
		</time>
	);
};
