"use client";

import {
	InvoiceDetail,
	InvoiceList,
	type InvoiceDocument,
	type InvoiceSummary,
} from "@senly/react";
import { useState } from "react";

const ignore = () => {};

const KES = new Intl.NumberFormat("en-KE", {
	style: "currency",
	currency: "KES",
	currencyDisplay: "code",
	maximumFractionDigits: 0,
});

const BILLED_TO = { name: "Ada Lovelace", email: "ada@acme.dev" };

const PLAN_LINE = { label: "Acme Pro", quantity: 1, amount: KES.format(2500) };

const DOCUMENTS = {
	"inv-0042": {
		number: "ACME-0042",
		status: "open",
		issuedOn: "Oct 1, 2026",
		dueOn: "Oct 15, 2026",
		billedTo: BILLED_TO,
		lines: [
			PLAN_LINE,
			{ label: "Extra seats", quantity: 2, amount: KES.format(1000) },
		],
		total: KES.format(3500),
		amountDue: KES.format(3500),
	},
	"inv-0041": {
		number: "ACME-0041",
		status: "overdue",
		issuedOn: "Sep 1, 2026",
		dueOn: "Sep 15, 2026",
		billedTo: BILLED_TO,
		lines: [
			PLAN_LINE,
			{ label: "Extra seats", quantity: 2, amount: KES.format(1000) },
		],
		subtotal: KES.format(3500),
		discount: { label: "LAUNCH20 (20% off)", amount: KES.format(-700) },
		total: KES.format(2800),
		amountDue: KES.format(2800),
	},
	"inv-0040": {
		number: "ACME-0040",
		status: "paid",
		issuedOn: "Aug 1, 2026",
		dueOn: "Aug 15, 2026",
		billedTo: BILLED_TO,
		lines: [PLAN_LINE],
		total: KES.format(2500),
		amountDue: KES.format(0),
	},
	"inv-0039": {
		number: "ACME-0039",
		status: "paid",
		issuedOn: "Jul 1, 2026",
		dueOn: "Jul 15, 2026",
		billedTo: BILLED_TO,
		lines: [PLAN_LINE],
		total: KES.format(2500),
		amountDue: KES.format(0),
	},
	"inv-0038": {
		number: "ACME-0038",
		status: "paid",
		issuedOn: "Jun 1, 2026",
		dueOn: "Jun 15, 2026",
		billedTo: BILLED_TO,
		lines: [PLAN_LINE],
		total: KES.format(2500),
		amountDue: KES.format(0),
	},
	"inv-0037": {
		number: "ACME-0037",
		status: "void",
		issuedOn: "May 1, 2026",
		dueOn: "May 15, 2026",
		billedTo: BILLED_TO,
		lines: [PLAN_LINE],
		total: KES.format(2500),
		amountDue: KES.format(0),
	},
} satisfies Record<string, InvoiceDocument>;

type InvoiceId = keyof typeof DOCUMENTS;

const isInvoiceId = (id: string): id is InvoiceId => id in DOCUMENTS;

// The list drops the year to stay narrow on phones; the detail keeps the full date.
const YEAR_SUFFIX = /, \d{4}$/;

const SUMMARIES: InvoiceSummary[] = Object.entries(DOCUMENTS).map(
	([id, document]) => ({
		id,
		number: document.number,
		date: document.issuedOn.replace(YEAR_SUFFIX, ""),
		dueDate: document.dueOn.replace(YEAR_SUFFIX, ""),
		amount: document.total,
		status: document.status,
	}),
);

export function InvoicesDemo() {
	const [selectedId, setSelectedId] = useState<InvoiceId>("inv-0041");

	return (
		<div className="@container w-full">
			<div className="mx-auto grid w-full max-w-xl gap-4 @4xl:max-w-none @4xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
				<InvoiceList
					invoices={SUMMARIES}
					selectedId={selectedId}
					onSelect={(id) => {
						if (isInvoiceId(id)) setSelectedId(id);
					}}
				/>
				<InvoiceDetail
					merchant={{ name: "Acme" }}
					invoice={DOCUMENTS[selectedId]}
					onPay={ignore}
					onDownload={ignore}
				/>
			</div>
		</div>
	);
}
