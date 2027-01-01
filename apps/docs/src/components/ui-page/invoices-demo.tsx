"use client";

import {
	InvoiceDetail,
	InvoiceList,
	type InvoiceDocument,
	type InvoiceSummary,
} from "@senly/react";
import { useMemo, useState } from "react";

import { useLandingPrices } from "../landing/use-landing-prices";

const ignore = () => {};

const BILLED_TO = { name: "Ada Lovelace", email: "ada@acme.dev" };

function invoiceData({
	label,
	plan,
	seats,
	subtotal,
	discount,
}: ReturnType<typeof useLandingPrices>) {
	const PLAN_LINE = {
		label: "Acme Pro",
		quantity: 1,
		amount: label(plan) + " / 20 USDC",
	};

	const DOCUMENTS = {
		"inv-0042": {
			number: "ACME-0042",
			status: "open",
			issuedOn: "Oct 1, 2026",
			dueOn: "Oct 15, 2026",
			billedTo: BILLED_TO,
			lines: [
				PLAN_LINE,
				{
					label: "Extra seats",
					quantity: 2,
					amount: label(seats) + " / 8 USDC",
				},
			],
			total: label(subtotal) + " / 28 USDC",
			amountDue: label(subtotal) + " / 28 USDC",
		},
		"inv-0041": {
			number: "ACME-0041",
			status: "overdue",
			issuedOn: "Sep 1, 2026",
			dueOn: "Sep 15, 2026",
			billedTo: BILLED_TO,
			lines: [
				PLAN_LINE,
				{
					label: "Extra seats",
					quantity: 2,
					amount: label(seats) + " / 8 USDC",
				},
			],
			subtotal: label(subtotal) + " / 28 USDC",
			discount: {
				label: "LAUNCH20 (20% off)",
				amount: "-" + label(discount) + " / -5.60 USDC",
			},
			total: label(subtotal - discount) + " / 22.40 USDC",
			amountDue: label(subtotal - discount) + " / 22.40 USDC",
		},
		"inv-0040": {
			number: "ACME-0040",
			status: "paid",
			issuedOn: "Aug 1, 2026",
			dueOn: "Aug 15, 2026",
			billedTo: BILLED_TO,
			lines: [PLAN_LINE],
			total: label(plan) + " / 20 USDC",
			amountDue: label(0) + " / 0 USDC",
		},
		"inv-0039": {
			number: "ACME-0039",
			status: "paid",
			issuedOn: "Jul 1, 2026",
			dueOn: "Jul 15, 2026",
			billedTo: BILLED_TO,
			lines: [PLAN_LINE],
			total: label(plan) + " / 20 USDC",
			amountDue: label(0) + " / 0 USDC",
		},
		"inv-0038": {
			number: "ACME-0038",
			status: "paid",
			issuedOn: "Jun 1, 2026",
			dueOn: "Jun 15, 2026",
			billedTo: BILLED_TO,
			lines: [PLAN_LINE],
			total: label(plan) + " / 20 USDC",
			amountDue: label(0) + " / 0 USDC",
		},
		"inv-0037": {
			number: "ACME-0037",
			status: "void",
			issuedOn: "May 1, 2026",
			dueOn: "May 15, 2026",
			billedTo: BILLED_TO,
			lines: [PLAN_LINE],
			total: label(plan) + " / 20 USDC",
			amountDue: label(0) + " / 0 USDC",
		},
	} satisfies Record<string, InvoiceDocument>;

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

	return { documents: DOCUMENTS, summaries: SUMMARIES };
}
type InvoiceId = keyof ReturnType<typeof invoiceData>["documents"];
export function InvoicesDemo() {
	const prices = useLandingPrices("KES");
	const { documents, summaries } = useMemo(() => invoiceData(prices), [prices]);
	const isInvoiceId = (id: string): id is InvoiceId =>
		Object.hasOwn(documents, id);

	const [selectedId, setSelectedId] = useState<InvoiceId>("inv-0041");

	return (
		<div className="@container w-full">
			<div className="mx-auto grid w-full max-w-xl gap-4 @4xl:max-w-none @4xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
				<InvoiceList
					invoices={summaries}
					selectedId={selectedId}
					onSelect={(id) => {
						if (isInvoiceId(id)) setSelectedId(id);
					}}
				/>
				<InvoiceDetail
					merchant={{ name: "Acme" }}
					invoice={documents[selectedId]}
					onPay={ignore}
					onDownload={ignore}
				/>
			</div>
		</div>
	);
}
