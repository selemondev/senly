import { Button } from "@senly/ui/react/button";
import { Card } from "@senly/ui/react/card";
import { Checkbox } from "@senly/ui/react/checkbox";
import {
	Field,
	FieldLabel,
	FieldControl,
	FieldError,
} from "@senly/ui/react/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { toast } from "@senly/ui/react/toast";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { WriteForm } from "../../components/write-form";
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
	currency,
	value,
	disabled,
	onChange,
}: {
	customerId: string;
	currency: string;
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
			: [...openRows, ...uncollectibleRows]
					.filter((invoice) => invoice.currency === currency)
					.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
	const unavailable = open.isError || uncollectible.isError;
	const stale =
		value !== null &&
		(unavailable ||
			(invoices !== undefined &&
				!invoices.some((invoice) => invoice.id === value)));
	useLayoutEffect(() => {
		if (stale) onChange(null);
	}, [stale, onChange]);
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
			{unavailable ? (
				<p role="alert" className="receipt-credit__notice">
					Invoices failed to load. The credit will stay on the customer balance.
				</p>
			) : invoices === undefined ? (
				<p className="receipt-credit__notice" aria-busy="true">
					Loading open invoices…
				</p>
			) : invoices.length === 0 ? (
				<p className="receipt-credit__notice">
					No open or uncollectible invoices in {currency}.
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
	const [attempted, setAttempted] = useState(false);

	const idempotencyRef = useRef<{ signature: string; key: string }>({
		signature: "",
		key: makeIdempotencyKey("resolve"),
	});

	const attemptId = selectedAttemptId.trim();
	const hintIds = hintingAttempts
		.map((item) => item.attemptId)
		.sort()
		.join(",");
	const selectedCandidate = allCandidates.find(
		(candidate) => candidate.attemptId === attemptId,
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

	useLayoutEffect(() => {
		setConfirmCompetingHints(false);
		setOverrideScreening(false);
		setTransferPredatesAttempt(false);
	}, [
		receipt.id,
		action,
		attemptId,
		customerId,
		invoiceId,
		screeningBlocked,
		hintIds,
		predatesTarget,
	]);

	const actorCheck = operatorActorSchema.safeParse(actor);
	const actorError =
		attempted && !actorCheck.success
			? actorCheck.error.issues[0]?.message
			: undefined;
	const noteError =
		attempted && !note.trim()
			? "Enter a resolution note explaining this decision."
			: undefined;
	const invalidAttempt =
		action === "apply_to_attempt" &&
		!paymentAttemptIdSchema.safeParse(attemptId).success;
	const needsCustomer = action === "credit_customer" && customerId === null;
	const needsOverride = screeningBlocked && action !== "ignore";
	const competingError = hasCompetingHints && !confirmCompetingHints;
	const screeningError = needsOverride && !overrideScreening;
	const predatesError = predatesTarget && !transferPredatesAttempt;
	const submit = (): void => {
		if (pending || blocked !== null) return;
		setAttempted(true);
		if (
			!actorCheck.success ||
			!note.trim() ||
			invalidAttempt ||
			needsCustomer ||
			competingError ||
			screeningError ||
			predatesError
		)
			return;

		const payload: ReceiptResolvePayloadDraft = {
			actor: actorCheck.data,
			action,
			note: note.trim(),
		};
		if (action === "apply_to_attempt") {
			payload.paymentAttemptId = attemptId;
		}
		if (action === "credit_customer" && customerId !== null) {
			payload.customerId = customerId;
			if (invoiceId !== null) {
				payload.invoiceId = invoiceId;
			}
		}
		if (needsOverride && overrideScreening) {
			payload.overrideScreening = true;
		}
		if (hasCompetingHints && confirmCompetingHints) {
			payload.confirmCompetingHints = true;
		}
		if (predatesTarget && transferPredatesAttempt) {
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
			<WriteForm submit={submit} explicit className="receipt-credit">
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
						<Field
							name="payment_attempt"
							required
							invalid={attempted && invalidAttempt}
						>
							<FieldLabel id={attemptLabelId}>Payment attempt</FieldLabel>
							{allCandidates.length > 0 ? (
								<Select
									items={candidateItems}
									value={selectedCandidate?.attemptId ?? null}
									disabled={pending || blocked !== null}
									onValueChange={(next: string | null) => {
										if (resolve.error !== null) resolve.reset();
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
							<FieldControl
								autoComplete="off"
								spellCheck={false}
								aria-label="Payment attempt ID"
								placeholder="pat_..."
								value={selectedAttemptId}
								disabled={pending || blocked !== null}
								onChange={(event: ChangeEvent<HTMLInputElement>) => {
									if (resolve.error !== null) resolve.reset();
									onSelectAttempt(event.target.value);
								}}
							/>
							<FieldError match={attempted && invalidAttempt}>
								Choose a payment attempt or enter its ID starting with pat_.
							</FieldError>
						</Field>
					) : null}

					{action === "credit_customer" ? (
						<>
							<Field
								name="customer"
								required
								invalid={attempted && needsCustomer}
							>
								<FieldLabel>Customer</FieldLabel>
								<CustomerSelect
									name="customer"
									label="Customer"
									placeholder="Search by name, email or phone"
									value={customerId}
									invalid={attempted && needsCustomer}
									disabled={pending || blocked !== null}
									onValueChange={(id) => {
										if (resolve.error !== null) resolve.reset();
										setCustomerId(id);
										setInvoiceId(null);
									}}
								/>
								<FieldError match={attempted && needsCustomer}>
									Choose a customer to credit.
								</FieldError>
							</Field>
							{customerId === null ? null : (
								<InvoicePicker
									currency={receipt.currency}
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

					<Field name="actor" required invalid={actorError !== undefined}>
						<FieldLabel>Operator actor</FieldLabel>
						<FieldControl
							autoComplete="off"
							spellCheck={false}
							aria-label="Operator actor"
							placeholder="ops@company.example"
							maxLength={64}
							value={actor}
							disabled={pending || blocked !== null}
							onChange={(event: ChangeEvent<HTMLInputElement>) => {
								if (resolve.error !== null) resolve.reset();
								setActor(event.target.value);
							}}
						/>
						<FieldError match={actorError !== undefined}>
							{actorError}
						</FieldError>
					</Field>

					<Field name="note" required invalid={noteError !== undefined}>
						<FieldLabel>Audit note</FieldLabel>
						<FieldControl
							autoComplete="off"
							spellCheck={false}
							aria-label="Audit note"
							placeholder="Explain why this resolution is correct"
							maxLength={1000}
							value={note}
							disabled={pending || blocked !== null}
							onChange={(event: ChangeEvent<HTMLInputElement>) => {
								if (resolve.error !== null) resolve.reset();
								setNote(event.target.value);
							}}
						/>
						<FieldError match={noteError !== undefined}>{noteError}</FieldError>
					</Field>

					{hasCompetingHints ? (
						<Field required invalid={attempted && competingError}>
							<FieldLabel className="receipt-resolve__checkbox">
								<Checkbox
									checked={confirmCompetingHints}
									disabled={pending || blocked !== null}
									onCheckedChange={setConfirmCompetingHints}
									aria-required="true"
									aria-invalid={(attempted && competingError) || undefined}
								/>
								<span>
									Confirm resolution despite {hintingAttempts.length} competing
									payment attempts
								</span>
							</FieldLabel>
							<FieldError match={attempted && competingError}>
								Review the competing attempts before confirming.
							</FieldError>
						</Field>
					) : null}

					{needsOverride ? (
						<Field required invalid={attempted && screeningError}>
							<FieldLabel className="receipt-resolve__checkbox">
								<Checkbox
									checked={overrideScreening}
									disabled={pending || blocked !== null}
									onCheckedChange={setOverrideScreening}
									aria-required="true"
									aria-invalid={(attempted && screeningError) || undefined}
								/>
								<span>Override failed screening check</span>
							</FieldLabel>
							<FieldError match={attempted && screeningError}>
								Confirm the screening override to continue.
							</FieldError>
						</Field>
					) : null}

					{predatesTarget ? (
						<Field required invalid={attempted && predatesError}>
							<FieldLabel className="receipt-resolve__checkbox">
								<Checkbox
									checked={transferPredatesAttempt}
									disabled={pending || blocked !== null}
									onCheckedChange={setTransferPredatesAttempt}
									aria-required="true"
									aria-invalid={(attempted && predatesError) || undefined}
								/>
								<span>
									Confirm the transfer arrived before the payment attempt
								</span>
							</FieldLabel>
							<FieldError match={attempted && predatesError}>
								Confirm the transfer date to continue.
							</FieldError>
						</Field>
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
						type="submit"
					>
						{ACTION_LABELS[action]}
					</Button>
				</div>
			</WriteForm>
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
	const [attempted, setAttempted] = useState(false);
	const idempotencyRef = useRef<{ signature: string; key: string }>({
		signature: "",
		key: makeIdempotencyKey("reassign"),
	});

	const pending = reassign.isPending;
	const blocked = readOnly;
	const amount = formatMoney(receipt.amount, receipt.currency);

	const actorCheck = operatorActorSchema.safeParse(actor);
	const actorError =
		attempted && !actorCheck.success
			? actorCheck.error.issues[0]?.message
			: undefined;
	const noteError =
		attempted && !note.trim()
			? "Enter a note explaining the credit reassignment."
			: undefined;
	const sameCustomer =
		receipt.match === "credited" &&
		customerId !== null &&
		customerId === receipt.customerId;
	const needsCustomer = customerId === null || sameCustomer;
	const submit = (): void => {
		if (pending || blocked !== null) return;
		setAttempted(true);
		if (
			customerId === null ||
			sameCustomer ||
			!actorCheck.success ||
			!note.trim()
		)
			return;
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
			<WriteForm submit={submit} explicit className="receipt-credit">
				<p className="receipt-credit__notice">
					Moves this receipt&apos;s balance credit to another customer and posts
					a resolution correction entry so inflow reconciliation stays balanced.
				</p>
				{blocked === null ? null : (
					<p className="domain-related__summary">{blocked}</p>
				)}
				<div className="customer-sheet__section">
					<Field
						name="target_customer"
						required
						invalid={attempted && needsCustomer}
					>
						<FieldLabel>Target customer</FieldLabel>
						<CustomerSelect
							name="target_customer"
							label="Target customer"
							placeholder="Search by name, email or phone"
							value={customerId}
							invalid={attempted && needsCustomer}
							disabled={pending || blocked !== null}
							onValueChange={(id) => {
								if (reassign.error !== null) reassign.reset();
								setCustomerId(id);
							}}
						/>
						<FieldError match={attempted && needsCustomer}>
							{sameCustomer
								? "Choose a different customer to move this receipt's balance credit to."
								: "Choose the customer who should receive this credit."}
						</FieldError>
					</Field>
					<Field
						name="reassign_actor"
						required
						invalid={actorError !== undefined}
					>
						<FieldLabel>Operator actor</FieldLabel>
						<FieldControl
							autoComplete="off"
							spellCheck={false}
							aria-label="Reassign operator actor"
							placeholder="ops@company.example"
							maxLength={64}
							value={actor}
							disabled={pending || blocked !== null}
							onChange={(event: ChangeEvent<HTMLInputElement>) => {
								if (reassign.error !== null) reassign.reset();
								setActor(event.target.value);
							}}
						/>
						<FieldError match={actorError !== undefined}>
							{actorError}
						</FieldError>
					</Field>
					<Field
						name="reassign_note"
						required
						invalid={noteError !== undefined}
					>
						<FieldLabel>Audit note</FieldLabel>
						<FieldControl
							autoComplete="off"
							spellCheck={false}
							aria-label="Reassign audit note"
							placeholder="Explain why the credit is being moved"
							maxLength={1000}
							value={note}
							disabled={pending || blocked !== null}
							onChange={(event: ChangeEvent<HTMLInputElement>) => {
								if (reassign.error !== null) reassign.reset();
								setNote(event.target.value);
							}}
						/>
						<FieldError match={noteError !== undefined}>{noteError}</FieldError>
					</Field>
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
						type="submit"
					>
						Reassign credit
					</Button>
				</div>
			</WriteForm>
		</Card>
	);
};
