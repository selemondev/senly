import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { Field, FieldLabel } from "@senly/ui/react/field";
import { Input } from "@senly/ui/react/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { toast } from "@senly/ui/react/toast";
import { useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";

import {
	DOMAIN_LIST_LIMIT_MAX,
	operatorActorSchema,
	paymentAttemptIdSchema,
} from "../../../../src/lanes/domain/contract";
import type {
	ReceiptCandidateAttempt,
	ReceiptDetail,
	ReceiptResolutionAction,
} from "../../../../src/lanes/domain/contract";
import { CustomerSelect } from "../../components/catalog-pickers";
import { SheetError } from "../../components/sheet-error";
import { disabledActionLabel } from "../../lib/detail-copy";
import { formatMoney } from "../../lib/domain-format";
import {
	useInvoiceList,
	useReassignReceiptCredit,
	useResolveReceipt,
} from "../../lib/queries";
import { useDomainClient } from "../customers/client";

const NO_INVOICE = "__none";
const IRREVERSIBLE_NOTICE =
	"Resolving a receipt cannot be undone. Double-check the target, actor, and audit note before submitting.";

type ReceiptResolvePayloadDraft = {
	actor: string;
	action: ReceiptResolutionAction;
	note: string;
	paymentAttemptId?: string;
	customerId?: string;
	invoiceId?: string;
	overrideScreening?: boolean;
	confirmCompetingHints?: boolean;
	transferPredatesAttempt?: boolean;
};

const ACTION_ENTRIES: ReadonlyArray<
	readonly [ReceiptResolutionAction, string]
> = [
	["apply_to_attempt", "Apply to payment attempt"],
	["credit_customer", "Credit customer balance"],
	["ignore", "Ignore receipt"],
];

const ACTION_LABELS: Record<ReceiptResolutionAction, string> = {
	apply_to_attempt: "Apply to payment attempt",
	credit_customer: "Credit customer balance",
	ignore: "Ignore receipt",
};

const makeIdempotencyKey = (prefix: string): string => {
	const uuid = globalThis.crypto?.randomUUID?.();
	if (uuid) {
		return `${prefix}-${uuid}`;
	}
	return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
};

const formatShortfallText = (
	candidate: ReceiptCandidateAttempt,
): string | null =>
	candidate.shortfallDisplay === null
		? null
		: `Short by ${candidate.shortfallDisplay} ${candidate.assetSymbol}`;

const InvoicePicker = ({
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
	const items = {
		[NO_INVOICE]: "Keep as customer balance",
		...Object.fromEntries(
			(invoices ?? []).map((invoice) => [
				invoice.id,
				`${invoice.number} · ${formatMoney(invoice.amountDue, invoice.currency)} due`,
			]),
		),
	};

	return (
		<Field name="apply_to_invoice">
			<FieldLabel id={labelId}>Apply balance to invoice (optional)</FieldLabel>
			{invoices === undefined ? (
				<p className="receipt-credit__notice" aria-busy="true">
					Loading open invoices…
				</p>
			) : invoices.length === 0 ? (
				<p className="receipt-credit__notice">
					No open or uncollectible invoices for this customer.
				</p>
			) : (
				<Select
					items={items}
					value={value ?? NO_INVOICE}
					disabled={disabled}
					onValueChange={(next: string | null) => {
						const id = next ?? NO_INVOICE;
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

export const RESOLVE_ANCHOR = "resolve-receipt";

export const ReceiptResolveCard = ({
	detail,
	selectedAttemptId,
	onSelectAttempt,
	readOnly,
}: {
	detail: ReceiptDetail;
	selectedAttemptId: string;
	onSelectAttempt: (attemptId: string) => void;
	readOnly: string | null;
}): ReactElement => {
	const { receipt, hintingAttempts, suggestedMatches } = detail;
	const client = useDomainClient();
	const resolve = useResolveReceipt(client, receipt.id, "inline");
	const actionLabelId = useId();
	const attemptLabelId = useId();

	const allCandidates = useMemo(() => {
		const seen = new Set<string>();
		const list: ReceiptCandidateAttempt[] = [];
		for (const item of [
			...hintingAttempts,
			...suggestedMatches.short,
			...suggestedMatches.late,
		]) {
			if (seen.has(item.attemptId)) continue;
			seen.add(item.attemptId);
			list.push(item);
		}
		return list;
	}, [hintingAttempts, suggestedMatches.late, suggestedMatches.short]);

	const [action, setAction] = useState<ReceiptResolutionAction>(
		allCandidates.length > 0 ? "apply_to_attempt" : "credit_customer",
	);
	const [actor, setActor] = useState("");
	const [note, setNote] = useState("");
	const [customerId, setCustomerId] = useState<string | null>(null);
	const [invoiceId, setInvoiceId] = useState<string | null>(null);
	const [overrideScreening, setOverrideScreening] = useState(false);
	const [confirmCompetingHints, setConfirmCompetingHints] = useState(false);
	const [transferPredatesAttempt, setTransferPredatesAttempt] = useState(false);
	const [fieldError, setFieldError] = useState<string | null>(null);

	const idempotencyRef = useRef<{ signature: string; key: string }>({
		signature: "",
		key: makeIdempotencyKey("resolve"),
	});

	const selectedCandidate = allCandidates.find(
		(candidate) => candidate.attemptId === selectedAttemptId,
	);
	const hasCompetingHints = hintingAttempts.length >= 2;
	const screeningBlocked = receipt.screening?.status === "blocked";
	const predatesTarget =
		action === "apply_to_attempt" &&
		selectedCandidate?.predatesAttempt === true;

	const pending = resolve.isPending;
	const blocked = readOnly;
	const amount = formatMoney(receipt.amount, receipt.currency);

	const candidateItems: Record<string, string> = useMemo(
		() =>
			Object.fromEntries(
				allCandidates.map((candidate) => {
					const shortfall = formatShortfallText(candidate);
					const parts = [
						candidate.attemptId,
						formatMoney(candidate.amount, candidate.currency),
						shortfall,
					].filter((part): part is string => part !== null);
					return [candidate.attemptId, parts.join(" · ")];
				}),
			),
		[allCandidates],
	);

	const submit = (): void => {
		if (pending || blocked !== null) return;
		const actorCheck = operatorActorSchema.safeParse(actor);
		if (!actorCheck.success) {
			setFieldError(
				`Operator actor: ${actorCheck.error.issues[0]?.message ?? "Enter a valid operator actor."}`,
			);
			return;
		}
		if (note.trim() === "") {
			setFieldError("Enter a resolution note explaining this decision.");
			return;
		}
		if (action === "apply_to_attempt") {
			if (!paymentAttemptIdSchema.safeParse(selectedAttemptId.trim()).success) {
				setFieldError("Select or enter a valid payment attempt id (pat_...).");
				return;
			}
		}
		if (action === "credit_customer" && customerId === null) {
			setFieldError("Choose a customer to credit.");
			return;
		}
		setFieldError(null);

		const payload: ReceiptResolvePayloadDraft = {
			actor: actorCheck.data,
			action,
			note: note.trim(),
		};
		if (action === "apply_to_attempt") {
			payload.paymentAttemptId = selectedAttemptId.trim();
		}
		if (action === "credit_customer" && customerId !== null) {
			payload.customerId = customerId;
			if (invoiceId !== null) {
				payload.invoiceId = invoiceId;
			}
		}
		if (overrideScreening) {
			payload.overrideScreening = true;
		}
		if (confirmCompetingHints) {
			payload.confirmCompetingHints = true;
		}
		if (transferPredatesAttempt) {
			payload.transferPredatesAttempt = true;
		}
		const signature = JSON.stringify(payload);
		if (idempotencyRef.current.signature !== signature) {
			idempotencyRef.current = {
				signature,
				key: makeIdempotencyKey("resolve"),
			};
		}

		resolve.mutate(
			{
				...payload,
				idempotencyKey: idempotencyRef.current.key,
			},
			{
				onSuccess: () => {
					toast.success({
						title: "Receipt resolved",
						description: `${ACTION_LABELS[action]} (${amount})`,
					});
				},
			},
		);
	};

	return (
		<Card
			id={RESOLVE_ANCHOR}
			className="domain-card"
			data-testid="receipt-resolve-card"
		>
			<h2 className="domain-card__title">Resolve receipt</h2>
			<div className="receipt-credit">
				<p
					className="receipt-resolve__irreversible"
					role="note"
					data-testid="receipt-irreversible-notice"
				>
					{IRREVERSIBLE_NOTICE}
				</p>
				{blocked === null ? null : (
					<p className="domain-related__summary">{blocked}</p>
				)}
				<div className="customer-sheet__section">
					<Field name="action">
						<FieldLabel id={actionLabelId}>Action</FieldLabel>
						<Select
							items={ACTION_LABELS}
							value={action}
							disabled={pending || blocked !== null}
							onValueChange={(next: ReceiptResolutionAction | null) => {
								if (next === null) return;
								if (resolve.error !== null) resolve.reset();
								setFieldError(null);
								setAction(next);
							}}
						>
							<SelectTrigger aria-labelledby={actionLabelId}>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{ACTION_ENTRIES.map(([key, label]) => (
									<SelectItem key={key} value={key}>
										{label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</Field>

					{action === "apply_to_attempt" ? (
						<Field name="payment_attempt">
							<FieldLabel id={attemptLabelId}>Payment attempt</FieldLabel>
							{allCandidates.length > 0 ? (
								<Select
									items={candidateItems}
									value={
										allCandidates.some(
											(item) => item.attemptId === selectedAttemptId,
										)
											? selectedAttemptId
											: ""
									}
									disabled={pending || blocked !== null}
									onValueChange={(next: string | null) => {
										if (resolve.error !== null) resolve.reset();
										setFieldError(null);
										onSelectAttempt(next ?? "");
									}}
								>
									<SelectTrigger aria-labelledby={attemptLabelId}>
										<SelectValue placeholder="Choose a suggested attempt" />
									</SelectTrigger>
									<SelectContent>
										{Object.entries(candidateItems).map(([id, label]) => (
											<SelectItem key={id} value={id}>
												{label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							) : null}
							<Input
								aria-label="Payment attempt ID"
								placeholder="pat_..."
								value={selectedAttemptId}
								disabled={pending || blocked !== null}
								onChange={(event: ChangeEvent<HTMLInputElement>) => {
									if (resolve.error !== null) resolve.reset();
									setFieldError(null);
									onSelectAttempt(event.target.value);
								}}
							/>
						</Field>
					) : null}

					{action === "credit_customer" ? (
						<>
							<Field name="customer">
								<FieldLabel>Customer</FieldLabel>
								<CustomerSelect
									name="customer"
									label="Customer"
									placeholder="Search by name, email or phone"
									value={customerId}
									invalid={fieldError !== null && customerId === null}
									disabled={pending || blocked !== null}
									onValueChange={(id) => {
										if (resolve.error !== null) resolve.reset();
										setFieldError(null);
										setCustomerId(id);
										setInvoiceId(null);
									}}
								/>
							</Field>
							{customerId === null ? null : (
								<InvoicePicker
									customerId={customerId}
									value={invoiceId}
									disabled={pending || blocked !== null}
									onChange={(id) => {
										if (resolve.error !== null) resolve.reset();
										setInvoiceId(id);
									}}
								/>
							)}
						</>
					) : null}

					<Field name="actor">
						<FieldLabel>Operator actor</FieldLabel>
						<Input
							aria-label="Operator actor"
							placeholder="ops@company.example"
							maxLength={64}
							value={actor}
							disabled={pending || blocked !== null}
							onChange={(event: ChangeEvent<HTMLInputElement>) => {
								if (resolve.error !== null) resolve.reset();
								setFieldError(null);
								setActor(event.target.value);
							}}
						/>
					</Field>

					<Field name="note">
						<FieldLabel>Audit note</FieldLabel>
						<Input
							aria-label="Audit note"
							placeholder="Explain why this resolution is correct"
							maxLength={1000}
							value={note}
							disabled={pending || blocked !== null}
							onChange={(event: ChangeEvent<HTMLInputElement>) => {
								if (resolve.error !== null) resolve.reset();
								setFieldError(null);
								setNote(event.target.value);
							}}
						/>
					</Field>

					{hasCompetingHints ? (
						<label className="receipt-resolve__checkbox">
							<input
								type="checkbox"
								checked={confirmCompetingHints}
								disabled={pending || blocked !== null}
								onChange={(event) =>
									setConfirmCompetingHints(event.target.checked)
								}
							/>
							<span>
								Confirm resolution despite {hintingAttempts.length} competing
								hinting attempts
							</span>
						</label>
					) : null}

					{screeningBlocked && action !== "ignore" ? (
						<label className="receipt-resolve__checkbox">
							<input
								type="checkbox"
								checked={overrideScreening}
								disabled={pending || blocked !== null}
								onChange={(event) => setOverrideScreening(event.target.checked)}
							/>
							<span>Override failed screening check</span>
						</label>
					) : null}

					{predatesTarget ? (
						<label className="receipt-resolve__checkbox">
							<input
								type="checkbox"
								checked={transferPredatesAttempt}
								disabled={pending || blocked !== null}
								onChange={(event) =>
									setTransferPredatesAttempt(event.target.checked)
								}
							/>
							<span>
								Confirm applying a transfer that occurred before attempt
								creation
							</span>
						</label>
					) : null}

					{fieldError !== null ? (
						<p className="receipt-resolve__error" role="alert">
							{fieldError}
						</p>
					) : null}
				</div>
				<SheetError error={resolve.error} />
				<div className="receipt-credit__actions">
					<Button
						size="sm"
						pending={pending}
						disabled={blocked !== null}
						focusableWhenDisabled
						aria-label={
							blocked === null
								? undefined
								: disabledActionLabel(ACTION_LABELS[action], blocked)
						}
						onClick={submit}
					>
						{ACTION_LABELS[action]}
					</Button>
				</div>
			</div>
		</Card>
	);
};

export const ReceiptReassignCard = ({
	receipt,
	readOnly,
}: {
	receipt: ReceiptDetail["receipt"];
	readOnly: string | null;
}): ReactElement => {
	const client = useDomainClient();
	const reassign = useReassignReceiptCredit(client, receipt.id, "inline");
	const [customerId, setCustomerId] = useState<string | null>(null);
	const [actor, setActor] = useState("");
	const [note, setNote] = useState("");
	const [fieldError, setFieldError] = useState<string | null>(null);
	const idempotencyRef = useRef<{ signature: string; key: string }>({
		signature: "",
		key: makeIdempotencyKey("reassign"),
	});

	const pending = reassign.isPending;
	const blocked = readOnly;
	const amount = formatMoney(receipt.amount, receipt.currency);

	const submit = (): void => {
		if (pending || blocked !== null) return;
		if (customerId === null) {
			setFieldError("Pick the target customer to receive this credit.");
			return;
		}
		const actorCheck = operatorActorSchema.safeParse(actor);
		if (!actorCheck.success) {
			setFieldError(
				`Operator actor: ${actorCheck.error.issues[0]?.message ?? "Enter a valid operator actor."}`,
			);
			return;
		}
		if (note.trim() === "") {
			setFieldError("Enter a note explaining the credit reassignment.");
			return;
		}
		setFieldError(null);
		const payload = {
			customerId,
			actor: actorCheck.data,
			note: note.trim(),
		};
		const signature = JSON.stringify(payload);
		if (idempotencyRef.current.signature !== signature) {
			idempotencyRef.current = {
				signature,
				key: makeIdempotencyKey("reassign"),
			};
		}
		reassign.mutate(
			{
				...payload,
				idempotencyKey: idempotencyRef.current.key,
			},
			{
				onSuccess: () => {
					toast.success({
						title: "Credit reassigned",
						description: `${amount} moved to the selected customer`,
					});
				},
			},
		);
	};

	return (
		<Card className="domain-card" data-testid="receipt-reassign-card">
			<h2 className="domain-card__title">Reassign customer credit</h2>
			<div className="receipt-credit">
				<p className="receipt-credit__notice">
					Moves this receipt&apos;s balance credit to another customer and posts
					a resolution correction entry so inflow reconciliation stays balanced.
				</p>
				{blocked === null ? null : (
					<p className="domain-related__summary">{blocked}</p>
				)}
				<div className="customer-sheet__section">
					<Field name="target_customer">
						<FieldLabel>Target customer</FieldLabel>
						<CustomerSelect
							name="target_customer"
							label="Target customer"
							placeholder="Search by name, email or phone"
							value={customerId}
							invalid={fieldError !== null && customerId === null}
							disabled={pending || blocked !== null}
							onValueChange={(id) => {
								if (reassign.error !== null) reassign.reset();
								setFieldError(null);
								setCustomerId(id);
							}}
						/>
					</Field>
					<Field name="reassign_actor">
						<FieldLabel>Operator actor</FieldLabel>
						<Input
							aria-label="Reassign operator actor"
							placeholder="ops@company.example"
							maxLength={64}
							value={actor}
							disabled={pending || blocked !== null}
							onChange={(event: ChangeEvent<HTMLInputElement>) => {
								if (reassign.error !== null) reassign.reset();
								setFieldError(null);
								setActor(event.target.value);
							}}
						/>
					</Field>
					<Field name="reassign_note">
						<FieldLabel>Audit note</FieldLabel>
						<Input
							aria-label="Reassign audit note"
							placeholder="Explain why the credit is being moved"
							maxLength={1000}
							value={note}
							disabled={pending || blocked !== null}
							onChange={(event: ChangeEvent<HTMLInputElement>) => {
								if (reassign.error !== null) reassign.reset();
								setFieldError(null);
								setNote(event.target.value);
							}}
						/>
					</Field>
					{fieldError !== null ? (
						<p className="receipt-resolve__error" role="alert">
							{fieldError}
						</p>
					) : null}
				</div>
				<SheetError error={reassign.error} />
				<div className="receipt-credit__actions">
					<Button
						size="sm"
						pending={pending}
						disabled={blocked !== null}
						focusableWhenDisabled
						aria-label={
							blocked === null
								? undefined
								: disabledActionLabel("Reassign credit", blocked)
						}
						onClick={submit}
					>
						Reassign credit
					</Button>
				</div>
			</div>
		</Card>
	);
};
