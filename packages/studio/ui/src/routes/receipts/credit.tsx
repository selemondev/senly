import { Button } from "@senly/ui/button";
import { Card } from "@senly/ui/card";
import { Field, FieldError, FieldLabel } from "@senly/ui/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { toast } from "@senly/ui/toast";
import { useId, useState } from "react";
import type { ReactElement } from "react";

import { DOMAIN_LIST_LIMIT_MAX } from "../../../../src/lanes/domain/contract";
import type { ReceiptDetail } from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { SheetError } from "../../components/sheet-error";
import { disabledActionLabel } from "../../lib/detail-copy";
import { formatMoney } from "../../lib/domain-format";
import { useCreditReceipt, useInvoiceList } from "../../lib/queries";
import { useDomainClient } from "../customers/client";

const NO_INVOICE = "__none";

const PICK_CUSTOMER = "Pick a customer.";

const UNVERIFIED_REASON = "Safaricom has not confirmed this payment yet.";

const InvoiceField = ({
	customerId,
	value,
	disabled,
	onChange,
}: {
	customerId: string;
	value: string | null;
	disabled: boolean;
	onChange: (invoiceId: string | null) => void;
}): ReactElement => {
	const client = useDomainClient();
	const labelId = useId();
	const open = useInvoiceList(client, {
		customer: customerId,
		status: "OPEN",
		limit: DOMAIN_LIST_LIMIT_MAX,
	});
	const uncollectible = useInvoiceList(client, {
		customer: customerId,
		status: "UNCOLLECTIBLE",
		limit: DOMAIN_LIST_LIMIT_MAX,
	});
	const failed = open.error ?? uncollectible.error;
	const openRows = open.isPlaceholderData ? undefined : open.data?.data;
	const uncollectibleRows = uncollectible.isPlaceholderData
		? undefined
		: uncollectible.data?.data;
	const invoices =
		openRows === undefined || uncollectibleRows === undefined
			? undefined
			: [...openRows, ...uncollectibleRows].sort((a, b) =>
					a.createdAt.localeCompare(b.createdAt),
				);
	const items: Record<string, string> = {
		[NO_INVOICE]: "Keep as balance",
		...Object.fromEntries(
			(invoices ?? []).map((invoice) => [
				invoice.id,
				`${invoice.number} · ${formatMoney(invoice.amountDue, invoice.currency)} due`,
			]),
		),
	};

	return (
		<Field name="invoice">
			<FieldLabel id={labelId}>Apply to invoice</FieldLabel>
			{failed !== null ? (
				<div className="price-sheet__notice" role="status">
					<span>Couldn't load this customer's open invoices.</span>
					<Button
						variant="outline"
						size="sm"
						onClick={() => {
							void open.refetch();
							void uncollectible.refetch();
						}}
					>
						Retry
					</Button>
				</div>
			) : invoices === undefined ? (
				<p className="price-sheet__notice" aria-busy="true">
					Loading open invoices…
				</p>
			) : invoices.length === 0 ? (
				<p className="price-sheet__notice">
					This customer has no open or uncollectible invoices.
				</p>
			) : (
				<Select
					items={items}
					value={value ?? NO_INVOICE}
					disabled={disabled}
					onValueChange={(next: unknown) => {
						const id = String(next);
						onChange(id === NO_INVOICE ? null : id);
					}}
				>
					<SelectTrigger aria-labelledby={labelId}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{Object.entries(items).map(([id, label]) => (
							<SelectItem key={id} value={id}>
								{label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			)}
		</Field>
	);
};

export const ReceiptCreditCard = ({
	receipt,
	readOnly,
}: {
	receipt: ReceiptDetail["receipt"];
	readOnly: string | null;
}): ReactElement => {
	const client = useDomainClient();
	const credit = useCreditReceipt(client, receipt.id, "inline");
	const [customerId, setCustomerId] = useState<string | null>(null);
	const [customerName, setCustomerName] = useState<string | null>(null);
	const [invoiceId, setInvoiceId] = useState<string | null>(null);
	const [customerError, setCustomerError] = useState<string | undefined>();

	const unverified = receipt.match === "unverified";
	const blocked = unverified ? UNVERIFIED_REASON : readOnly;
	const pending = credit.isPending;
	const amount = formatMoney(receipt.amount, receipt.currency);

	const submit = (): void => {
		if (pending || blocked !== null) return;
		if (customerId === null) {
			setCustomerError(PICK_CUSTOMER);
			return;
		}
		setCustomerError(undefined);
		credit.mutate(
			invoiceId === null ? { customerId } : { customerId, invoiceId },
			{
				onSuccess: () => {
					toast.success({
						title: "Receipt credited",
						description:
							customerName === null ? amount : `${amount} to ${customerName}`,
					});
				},
			},
		);
	};

	return (
		<Card className="domain-card">
			<h2 className="domain-card__title">Credit to customer</h2>
			<div className="receipt-credit">
				{blocked === null ? null : (
					<p className="domain-related__summary">{blocked}</p>
				)}
				<div className="customer-sheet__section">
					<Field name="customer" invalid={customerError !== undefined}>
						<FieldLabel>Customer</FieldLabel>
						<CustomerSelect
							name="customer"
							label="Customer"
							placeholder="Search by name, email or phone"
							value={customerId}
							invalid={customerError !== undefined}
							disabled={pending || blocked !== null}
							onValueChange={(id, label) => {
								if (credit.error !== null) credit.reset();
								setCustomerId(id);
								setCustomerName(label);
								setInvoiceId(null);
								if (id !== null) setCustomerError(undefined);
							}}
						/>
						<FieldError match={customerError !== undefined}>
							{customerError}
						</FieldError>
					</Field>
					{customerId === null ? null : (
						<InvoiceField
							customerId={customerId}
							value={invoiceId}
							disabled={pending || blocked !== null}
							onChange={(id) => {
								if (credit.error !== null) credit.reset();
								setInvoiceId(id);
							}}
						/>
					)}
				</div>
				<SheetError error={credit.error} />
				<div className="receipt-credit__actions">
					<Button
						size="sm"
						pending={pending}
						disabled={blocked !== null}
						focusableWhenDisabled
						aria-label={
							blocked === null
								? undefined
								: disabledActionLabel(`Credit ${amount}`, blocked)
						}
						onClick={submit}
					>
						{`Credit ${amount}`}
					</Button>
				</div>
			</div>
		</Card>
	);
};
