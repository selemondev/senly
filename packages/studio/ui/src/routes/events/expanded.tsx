import { Skeleton } from "@senly/ui/react/skeleton";
import type { ReactElement } from "react";

import { JsonCode } from "../../components/json-code";
import { jsonText } from "../../lib/detail-copy";
import { explainDomainError } from "../../lib/domain-errors";
import { useEvent } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

export const EventPayload = ({ id }: { id: string }): ReactElement => {
	const client = useDomainClient();
	const detail = useEvent(client, id);
	if (detail.error !== null) {
		return (
			<p className="domain-note" role="alert">
				{explainDomainError(detail.error).body}
			</p>
		);
	}
	if (detail.data === undefined) return <Skeleton className="domain-line" />;
	const text = jsonText(detail.data.event.data);
	if (text === null) {
		return <p className="domain-note">The payload was redacted.</p>;
	}
	return (
		<pre className="domain-json">
			<JsonCode value={text} />
		</pre>
	);
};
