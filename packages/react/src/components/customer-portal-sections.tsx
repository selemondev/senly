"use client";

import {
	type CustomerPortalAccess,
	type CustomerPortalAccount,
	type CustomerPortalAccountErrors,
	type CustomerPortalAccountUpdate,
	type CustomerPortalAgentOrder as CoreCustomerPortalAgentOrder,
	type CustomerPortalLabels,
	type CustomerPortalSeats,
	type CustomerPortalStablecoinLines,
	type CustomerPortalTone,
	type CustomerPortalUsageAlert,
	type CustomerPortalUsageAlertInput,
	defaultCustomerPortalLabels,
	fill,
	parsePortalAlertPercent,
	portalActivationsLine,
	portalAgentOrderGroups,
	portalAgentOrderStatus,
	portalSeatInitials,
	portalSeatsLine,
	validatePortalAccount,
} from "@senly/billing-core";
import { cn } from "@senly/ui/react";
import { Badge } from "@senly/ui/react/badge";
import { Button, buttonVariants } from "@senly/ui/react/button";
import { CopyButton } from "@senly/ui/react/copy-button";
import type { ReactNode } from "react";
import { useEffect, useId, useRef, useState } from "react";

import {
	AgentIcon,
	DownloadIcon,
	KeyIcon,
	LinkIcon,
	PencilIcon,
} from "./customer-portal-icons";
import { PortalConfirmation } from "./portal-confirmation";
import type { UsageMeter } from "./usage-meters";

type CustomerPortalAgentOrder = CoreCustomerPortalAgentOrder<ReactNode>;

type Action = (id: string) => void | Promise<void>;

export function StatusPill({
	tone,
	children,
}: {
	tone: CustomerPortalTone;
	children: ReactNode;
}) {
	return (
		<Badge
			variant="outline"
			className={cn(
				"senly-customer-portal__status",
				`senly-customer-portal__status--${tone}`,
			)}
		>
			{children}
		</Badge>
	);
}

function useBusy() {
	const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
	const run = async (key: string, task: () => void | Promise<void>) => {
		setBusy((current) => new Set(current).add(key));
		try {
			await task();
		} finally {
			setBusy((current) => {
				const next = new Set(current);
				next.delete(key);
				return next;
			});
		}
	};
	return { busy, run };
}

function Row({
	icon,
	title,
	detail,
	children,
}: {
	icon?: ReactNode;
	title: ReactNode;
	detail?: ReactNode;
	children?: ReactNode;
}) {
	return (
		<li className="senly-customer-portal__method">
			{icon ? (
				<span className="senly-customer-portal__method-icon">{icon}</span>
			) : null}
			<span className="senly-customer-portal__method-text">
				<span className="senly-customer-portal__method-label">{title}</span>
				{detail ? (
					<span className="senly-customer-portal__muted">{detail}</span>
				) : null}
			</span>
			{children ? (
				<div className="senly-customer-portal__method-actions">{children}</div>
			) : null}
		</li>
	);
}

function Section({
	title,
	aside,
	children,
}: {
	title: ReactNode;
	aside?: ReactNode;
	children: ReactNode;
}) {
	const id = useId();
	return (
		<section className="senly-customer-portal__section" aria-labelledby={id}>
			<div className="senly-customer-portal__section-head">
				<h4 id={id} className="senly-customer-portal__label">
					{title}
				</h4>
				{aside}
			</div>
			{children}
		</section>
	);
}

export function PortalAccessView({
	access,
	labels,
}: {
	access: CustomerPortalAccess;
	labels: CustomerPortalLabels;
}) {
	const linkClass = buttonVariants({ variant: "secondary", size: "sm" });
	return (
		<>
			{access.licenseKeys?.length ? (
				<Section title={labels.licenseKeys}>
					<ul className="senly-customer-portal__methods">
						{access.licenseKeys.map((key) => (
							<Row
								key={key.id}
								icon={<KeyIcon />}
								title={key.name}
								detail={
									<>
										<span className="senly-customer-portal__key">
											{key.key}
										</span>
										{" · "}
										{portalActivationsLine(key, labels)}
									</>
								}
							>
								<CopyButton
									value={key.copyValue ?? key.key}
									subject={`${key.name} license key`}
									variant="secondary"
									size="sm"
								>
									{labels.copyKey}
								</CopyButton>
							</Row>
						))}
					</ul>
				</Section>
			) : null}
			{access.downloads?.length ? (
				<Section title={labels.downloads}>
					<ul className="senly-customer-portal__methods">
						{access.downloads.map((file) => (
							<Row
								key={file.id}
								icon={<DownloadIcon />}
								title={file.name}
								detail={file.detail}
							>
								<a
									className={linkClass}
									href={file.href}
									download
									aria-label={`${labels.download} ${file.name}`}
								>
									{labels.download}
								</a>
							</Row>
						))}
					</ul>
				</Section>
			) : null}
			{access.communities?.length ? (
				<Section title={labels.communities}>
					<ul className="senly-customer-portal__methods">
						{access.communities.map((community) => (
							<Row
								key={community.id}
								icon={<LinkIcon />}
								title={community.name}
								detail={
									community.account
										? fill(labels.connectedAs, { account: community.account })
										: community.detail
								}
							>
								{!community.account && community.connectUrl ? (
									<a
										className={linkClass}
										href={community.connectUrl}
										aria-label={`${labels.connect} ${community.name}`}
									>
										{labels.connect}
									</a>
								) : null}
							</Row>
						))}
					</ul>
				</Section>
			) : null}
		</>
	);
}

function RejectForm({
	labels,
	busy,
	onSubmit,
	onCancel,
}: {
	labels: CustomerPortalLabels;
	busy: boolean;
	onSubmit: (reason: string) => void;
	onCancel: () => void;
}) {
	const [reason, setReason] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);
	useEffect(() => inputRef.current?.focus({ preventScroll: true }), []);
	return (
		<form
			className="senly-customer-portal__inline-form"
			onSubmit={(event) => {
				event.preventDefault();
				if (reason.trim()) onSubmit(reason.trim());
			}}
		>
			<label className="senly-customer-portal__field">
				<span className="senly-customer-portal__label">
					{labels.rejectReason}
				</span>
				<input
					ref={inputRef}
					className="senly-customer-portal__add-method-input"
					value={reason}
					maxLength={1000}
					required
					onChange={(event) => setReason(event.target.value)}
				/>
			</label>
			<div className="senly-customer-portal__form-actions">
				<Button type="button" size="sm" variant="secondary" onClick={onCancel}>
					{labels.cancelLabel}
				</Button>
				<Button
					type="submit"
					size="sm"
					variant="destructive"
					pending={busy}
					disabled={!reason.trim()}
				>
					{labels.rejectOrder}
				</Button>
			</div>
		</form>
	);
}

export function PortalAgentsView({
	orders,
	labels,
	money,
	onApprove,
	onReject,
}: {
	orders: CustomerPortalAgentOrder[];
	labels: CustomerPortalLabels;
	money: (value: ReactNode) => ReactNode;
	onApprove?: Action;
	onReject?: (id: string, reason: string) => void | Promise<void>;
}) {
	const { waiting, rest } = portalAgentOrderGroups(orders);
	const { busy, run } = useBusy();
	const [rejecting, setRejecting] = useState<string | null>(null);
	return (
		<>
			{waiting.length > 0 ? (
				<Section title={labels.agentOrdersWaiting}>
					<ul className="senly-customer-portal__approvals">
						{waiting.map((order) => (
							<li key={order.id} className="senly-customer-portal__approval">
								<div className="senly-customer-portal__approval-main">
									<span className="senly-customer-portal__method-label">
										{order.agentName}
									</span>
									<span className="senly-customer-portal__approval-amount">
										{money(order.amount)}
									</span>
									<span className="senly-customer-portal__approval-detail">
										{[
											order.description,
											order.limit
												? fill(labels.agentOverLimit, { limit: order.limit })
												: null,
											order.approveBy
												? fill(labels.agentApproveBy, { date: order.approveBy })
												: null,
										]
											.filter(Boolean)
											.join(" · ")}
									</span>
								</div>
								{rejecting === order.id && onReject ? (
									<RejectForm
										labels={labels}
										busy={busy.has(`reject:${order.id}`)}
										onCancel={() => setRejecting(null)}
										onSubmit={(reason) =>
											void run(`reject:${order.id}`, async () => {
												await onReject(order.id, reason);
												setRejecting(null);
											})
										}
									/>
								) : onApprove || onReject ? (
									<div className="senly-customer-portal__form-actions">
										{onReject ? (
											<Button
												size="sm"
												variant="destructive-outline"
												onClick={() => setRejecting(order.id)}
											>
												{labels.reject}
											</Button>
										) : null}
										{onApprove ? (
											<Button
												size="sm"
												pending={busy.has(`approve:${order.id}`)}
												onClick={() =>
													void run(`approve:${order.id}`, () =>
														onApprove(order.id),
													)
												}
											>
												{labels.approve}
											</Button>
										) : null}
									</div>
								) : null}
							</li>
						))}
					</ul>
				</Section>
			) : null}
			<Section title={labels.agentOrders}>
				{rest.length > 0 ? (
					<ul className="senly-customer-portal__methods">
						{rest.map((order) => {
							const status = portalAgentOrderStatus[order.status];
							return (
								<Row
									key={order.id}
									icon={<AgentIcon />}
									title={order.agentName}
									detail={`${order.description} · ${order.date}`}
								>
									<StatusPill tone={status.tone}>{status.label}</StatusPill>
									<span className="senly-customer-portal__row-amount">
										{money(order.amount)}
									</span>
								</Row>
							);
						})}
					</ul>
				) : (
					<p className="senly-customer-portal__empty">{labels.noAgentOrders}</p>
				)}
				<p className="senly-customer-portal__note">{labels.agentsNote}</p>
			</Section>
		</>
	);
}

export function PortalStablecoinSection({
	lines,
	labels,
}: {
	lines: CustomerPortalStablecoinLines;
	labels: CustomerPortalLabels;
}) {
	return (
		<section
			className="senly-customer-portal__section"
			aria-label={labels.stablecoins}
		>
			<h4 className="senly-customer-portal__group-title">
				{labels.stablecoins}
				<span className="senly-customer-portal__muted">USD</span>
			</h4>
			<ul className="senly-customer-portal__methods">
				<Row title={lines.assets} detail={lines.wallet} />
			</ul>
		</section>
	);
}

export function PortalSeatsSection({
	seats,
	labels,
	onRemove,
}: {
	seats: CustomerPortalSeats;
	labels: CustomerPortalLabels;
	onRemove?: Action;
}) {
	return (
		<Section
			title={labels.seats}
			aside={
				<span className="senly-customer-portal__muted">
					{portalSeatsLine(seats, labels)}
				</span>
			}
		>
			<ul className="senly-customer-portal__methods">
				{seats.holders.map((holder) => (
					<Row
						key={holder.id}
						icon={
							<span
								className="senly-customer-portal__initials"
								aria-hidden="true"
							>
								{portalSeatInitials(holder.name)}
							</span>
						}
						title={holder.name}
						detail={holder.detail}
					>
						{onRemove && holder.removable !== false ? (
							<PortalConfirmation
								label={labels.removeSeat}
								target={holder.name}
								description={
									labels.removeSeatDescription ??
									defaultCustomerPortalLabels.removeSeatDescription
								}
								dismiss={labels.cancelLabel}
								onConfirm={() => void onRemove(holder.id)}
							/>
						) : null}
					</Row>
				))}
			</ul>
		</Section>
	);
}

function AlertForm({
	labels,
	meters,
	initial,
	busy,
	onSubmit,
	onCancel,
}: {
	labels: CustomerPortalLabels;
	meters: UsageMeter[];
	initial?: CustomerPortalUsageAlertInput;
	busy: boolean;
	onSubmit: (input: CustomerPortalUsageAlertInput) => void;
	onCancel: () => void;
}) {
	const id = useId();
	const [meterId, setMeterId] = useState(initial?.meterId ?? meters[0]?.id);
	const [percent, setPercent] = useState(
		initial ? String(initial.percent) : "80",
	);
	const [error, setError] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const errorId = `${id}-error`;
	return (
		<form
			className="senly-customer-portal__inline-form"
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				const value = parsePortalAlertPercent(percent);
				if (value === null || !meterId) {
					setError(labels.alertPercentInvalid);
					inputRef.current?.focus({ preventScroll: true });
					return;
				}
				setError(null);
				onSubmit({ meterId, percent: value });
			}}
		>
			<div className="senly-customer-portal__fields">
				<label className="senly-customer-portal__field">
					<span className="senly-customer-portal__label">
						{labels.alertMeter}
					</span>
					<select
						className="senly-customer-portal__add-method-input"
						value={meterId}
						disabled={initial !== undefined}
						onChange={(event) => setMeterId(event.target.value)}
					>
						{meters.map((meter) => (
							<option key={meter.id} value={meter.id}>
								{meter.name}
							</option>
						))}
					</select>
				</label>
				<label className="senly-customer-portal__field">
					<span className="senly-customer-portal__label">
						{labels.alertPercent}
					</span>
					<input
						ref={inputRef}
						className="senly-customer-portal__add-method-input"
						inputMode="numeric"
						value={percent}
						aria-invalid={error ? true : undefined}
						aria-describedby={error ? errorId : undefined}
						onChange={(event) => setPercent(event.target.value)}
					/>
				</label>
			</div>
			{error ? (
				<p id={errorId} className="senly-customer-portal__add-method-error">
					{error}
				</p>
			) : null}
			<div className="senly-customer-portal__form-actions">
				<Button type="button" size="sm" variant="secondary" onClick={onCancel}>
					{labels.cancelLabel}
				</Button>
				<Button type="submit" size="sm" pending={busy}>
					{labels.saveAlert}
				</Button>
			</div>
		</form>
	);
}

export function PortalAlertsSection({
	alerts,
	meters,
	email,
	labels,
	onAdd,
	onUpdate,
	onDelete,
}: {
	alerts: CustomerPortalUsageAlert[];
	meters: UsageMeter[];
	email?: string;
	labels: CustomerPortalLabels;
	onAdd?: (input: CustomerPortalUsageAlertInput) => void | Promise<void>;
	onUpdate?: (id: string, percent: number) => void | Promise<void>;
	onDelete?: Action;
}) {
	const limited = meters.filter((meter) => meter.limit !== undefined);
	const names = new Map(meters.map((meter) => [meter.id, meter.name]));
	const [editing, setEditing] = useState<string | null>(null);
	const { busy, run } = useBusy();
	const close = () => setEditing(null);
	return (
		<Section
			title={labels.usageAlerts}
			aside={
				onAdd && limited.length > 0 && editing !== "new" ? (
					<Button size="sm" onClick={() => setEditing("new")}>
						{labels.addAlert}
					</Button>
				) : null
			}
		>
			{alerts.length > 0 ? (
				<ul className="senly-customer-portal__methods">
					{alerts.map((alert) =>
						editing === alert.id && onUpdate ? (
							<li key={alert.id} className="senly-customer-portal__method">
								<AlertForm
									labels={labels}
									meters={meters}
									initial={alert}
									busy={busy.has(alert.id)}
									onCancel={close}
									onSubmit={({ percent }) =>
										void run(alert.id, async () => {
											await onUpdate(alert.id, percent);
											close();
										})
									}
								/>
							</li>
						) : (
							<Row
								key={alert.id}
								title={fill(labels.alertAt, {
									meter: names.get(alert.meterId) ?? alert.meterId,
									percent: alert.percent,
								})}
								detail={email ? fill(labels.alertEmail, { email }) : undefined}
							>
								{onUpdate ? (
									<Button
										size="sm"
										variant="info"
										aria-label={
											labels.editAlert +
											" " +
											(names.get(alert.meterId) ?? alert.meterId)
										}
										onClick={() => setEditing(alert.id)}
									>
										<PencilIcon />
										{labels.editAlert}
									</Button>
								) : null}
								{onDelete ? (
									<Button
										size="sm"
										variant="destructive-outline"
										pending={busy.has(`delete:${alert.id}`)}
										onClick={() =>
											void run(`delete:${alert.id}`, () => onDelete(alert.id))
										}
									>
										{labels.deleteAlert}
									</Button>
								) : null}
							</Row>
						),
					)}
				</ul>
			) : editing !== "new" ? (
				<p className="senly-customer-portal__empty">{labels.noAlerts}</p>
			) : null}
			{editing === "new" && onAdd ? (
				<div className="senly-customer-portal__card senly-customer-portal__form-card">
					<AlertForm
						labels={labels}
						meters={limited}
						busy={busy.has("new")}
						onCancel={close}
						onSubmit={(input) =>
							void run("new", async () => {
								await onAdd(input);
								close();
							})
						}
					/>
				</div>
			) : null}
		</Section>
	);
}

export function PortalAccountView({
	account,
	labels,
	onSave,
}: {
	account: CustomerPortalAccount;
	labels: CustomerPortalLabels;
	onSave?: (update: CustomerPortalAccountUpdate) => void | Promise<void>;
}) {
	const id = useId();
	const initial: CustomerPortalAccountUpdate = {
		firstName: account.firstName,
		lastName: account.lastName,
		phone: account.phone ?? "",
	};
	const [draft, setDraft] = useState(initial);
	const [errors, setErrors] = useState<CustomerPortalAccountErrors>({});
	const [saving, setSaving] = useState(false);
	const [saved, setSaved] = useState(false);
	useEffect(() => {
		setDraft({
			firstName: account.firstName,
			lastName: account.lastName,
			phone: account.phone ?? "",
		});
	}, [account.firstName, account.lastName, account.phone]);
	const dirty =
		draft.firstName !== initial.firstName ||
		draft.lastName !== initial.lastName ||
		draft.phone !== initial.phone;
	const set = (key: keyof CustomerPortalAccountUpdate, value: string) => {
		setSaved(false);
		setDraft((current) => ({ ...current, [key]: value }));
	};
	const field = (
		key: keyof CustomerPortalAccountUpdate,
		label: string,
		type: "text" | "tel",
		autoComplete: string,
	) => {
		const error = key === "lastName" ? undefined : errors[key];
		const errorId = `${id}-${key}-error`;
		return (
			<label className="senly-customer-portal__field">
				<span className="senly-customer-portal__label">{label}</span>
				<input
					className="senly-customer-portal__add-method-input"
					type={type}
					autoComplete={autoComplete}
					value={draft[key]}
					readOnly={!onSave}
					aria-invalid={error ? true : undefined}
					aria-describedby={error ? errorId : undefined}
					onChange={(event) => set(key, event.target.value)}
				/>
				{error ? (
					<span
						id={errorId}
						className="senly-customer-portal__add-method-error"
					>
						{error}
					</span>
				) : null}
			</label>
		);
	};
	return (
		<form
			className="senly-customer-portal__section senly-customer-portal__account"
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (!onSave || !dirty || saving) return;
				const next = validatePortalAccount(draft, labels);
				setErrors(next);
				if (Object.keys(next).length > 0) return;
				setSaving(true);
				void Promise.resolve(onSave(draft))
					.then(() => setSaved(true))
					.finally(() => setSaving(false));
			}}
		>
			<div className="senly-customer-portal__fields">
				{field("firstName", labels.firstName, "text", "given-name")}
				{field("lastName", labels.lastName, "text", "family-name")}
			</div>
			{field("phone", labels.billingPhone, "tel", "tel")}
			<div className="senly-customer-portal__field">
				<span className="senly-customer-portal__label">
					{labels.billingEmail}
				</span>
				<span className="senly-customer-portal__readonly">{account.email}</span>
				<span className="senly-customer-portal__muted">
					{labels.accountEmailNote}
				</span>
			</div>
			{onSave ? (
				<div className="senly-customer-portal__form-actions">
					{saved && !dirty ? (
						<span role="status" className="senly-customer-portal__muted">
							{labels.detailsSaved}
						</span>
					) : null}
					<Button
						type="button"
						size="sm"
						variant="secondary"
						disabled={!dirty || saving}
						onClick={() => {
							setDraft(initial);
							setErrors({});
						}}
					>
						{labels.discardChanges}
					</Button>
					<Button type="submit" size="sm" disabled={!dirty} pending={saving}>
						{labels.saveDetails}
					</Button>
				</div>
			) : null}
		</form>
	);
}
