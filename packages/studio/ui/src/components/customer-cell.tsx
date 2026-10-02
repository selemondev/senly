import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";

import { shortId } from "../lib/domain-format";
import { useCustomer } from "../lib/queries";
import { useDomainClient } from "../routes/customers/client";
import { customerName } from "../routes/customers/format";

/** `lead` gives the name foreground weight when it is the row's first fact. */
export const CustomerCell = ({
	id,
	name,
	email,
	lead = false,
}: {
	id: string | null;
	name: string | null;
	email?: string | null | undefined;
	lead?: boolean;
}): ReactElement => {
	if (id === null) return <span className="domain-cell--muted">—</span>;
	const title = [name, email, id]
		.filter((part) => part !== null && part !== undefined)
		.join(" · ");
	return (
		<Link
			to="/customers/$id"
			params={{ id }}
			className={
				lead ? "domain-row-link domain-row-link--lead" : "domain-row-link"
			}
			title={title}
		>
			{name === null ? (
				<span className="domain-row-link__id" translate="no">
					{shortId(id)}
				</span>
			) : (
				<span className="domain-cell__clip">{name}</span>
			)}
		</Link>
	);
};

/** Labels a customer filter by name so chips never show a raw `cus_…` id; the short id shows while it loads. */
export const useCustomerLabel = (id: string | undefined): string | null => {
	const client = useDomainClient();
	const detail = useCustomer(client, id ?? "", id !== undefined);
	if (id === undefined) return null;
	return detail.data === undefined
		? shortId(id)
		: customerName(detail.data.customer);
};
