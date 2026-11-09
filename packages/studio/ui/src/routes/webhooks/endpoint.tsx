import { webhookEndpointHealth } from "@senly/machines";
import { Button } from "@senly/ui/button";
import { useCopy } from "@senly/ui/copy-button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@senly/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@senly/ui/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/select";
import { toast } from "@senly/ui/toast";
import { Copy, Eye, EyeOff } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { FormEvent, ReactElement } from "react";
import * as z from "zod";

import { WEBHOOK_SECRET_EXPIRY_DEFAULT_HOURS } from "../../../../src/lanes/domain/contract";
import type {
	WebhookEndpointFull,
	WebhookEndpointSecretRotation,
	WebhookEndpointSummary,
} from "../../../../src/lanes/domain/contract";
import { StatusBadge } from "../../components/status-badge";
import type { DomainClient } from "../../lib/domain-client";
import { explainDomainError, toastDomainError } from "../../lib/domain-errors";
import { formatDate, formatDateTime } from "../../lib/domain-format";
import type { StatusTone } from "../../lib/domain-format";
import {
	useRotateWebhookEndpointSecret,
	useWebhookEndpointSecret,
} from "../../lib/queries";

type EndpointHealth = Pick<
	WebhookEndpointSummary,
	"isActive" | "disabledReason" | "failingSince"
> &
	Partial<Pick<WebhookEndpointFull, "throttledUntil">>;

export const endpointStatus = (
	endpoint: EndpointHealth,
	form: "list" | "detail",
	now: Date,
): { label: string; tone: StatusTone } => {
	const health = webhookEndpointHealth(
		{
			deleted: false,
			isActive: endpoint.isActive,
			disabledReason: endpoint.disabledReason,
			failingSince:
				endpoint.failingSince === null ? null : new Date(endpoint.failingSince),
			throttledUntil: endpoint.throttledUntil
				? new Date(endpoint.throttledUntil)
				: null,
		},
		now,
	);
	switch (health.status) {
		case "healthy":
			return { label: "Active", tone: "positive" };
		case "failing":
			return {
				label:
					form === "detail"
						? `Active · failing since ${formatDate(health.since.toISOString())}`
						: "Active · failing",
				tone: "warning",
			};
		case "throttled":
			return {
				label:
					form === "detail"
						? `Active · throttled until ${formatDateTime(health.until.toISOString())}`
						: "Active · throttled",
				tone: "warning",
			};
		case "deleted":
			return { label: "Deleted", tone: "neutral" };
		case "disabled":
			switch (health.reason) {
				case "gone":
					return {
						label:
							form === "detail"
								? "Disabled · returned 410 Gone"
								: "Disabled · 410 Gone",
						tone: "negative",
					};
				case "failing":
					return {
						label:
							form === "detail" && endpoint.failingSince !== null
								? `Disabled · failing since ${formatDate(endpoint.failingSince)}`
								: "Disabled · failing",
						tone: "negative",
					};
				case "manual":
				case null:
					return { label: "Inactive", tone: "neutral" };
			}
	}
};

export const EndpointStatusBadge = ({
	endpoint,
	form,
	now,
}: {
	endpoint: EndpointHealth;
	form: "list" | "detail";
	now?: Date;
}): ReactElement => {
	const status = endpointStatus(endpoint, form, now ?? new Date());
	return <StatusBadge tone={status.tone}>{status.label}</StatusBadge>;
};

const MASKED_SECRET = "whsec_••••••••••••••••••••••••";

const SECRET_SUBJECT = "signing secret";

export const SigningSecretValue = ({
	client,
	endpoint,
}: {
	client: DomainClient;
	endpoint: WebhookEndpointFull;
}): ReactElement => {
	const [revealed, setRevealed] = useState(false);
	const [copying, setCopying] = useState(false);
	const secret = useWebhookEndpointSecret(
		client,
		endpoint.id,
		revealed && !endpoint.sharedSecret,
	);
	const copy = useCopy();

	if (endpoint.sharedSecret) {
		return (
			<span>
				Instance secret (
				<span className="domain-field__value--mono" translate="no">
					SENLY_WEBHOOK_SECRET
				</span>
				)
			</span>
		);
	}

	const copySecret = async (): Promise<void> => {
		if (copying) return;
		setCopying(true);
		try {
			const known =
				secret.data ?? (await secret.refetch({ throwOnError: true })).data;
			if (known !== undefined) {
				copy({ text: known.secret, subject: SECRET_SUBJECT });
			}
		} catch (error) {
			if (error instanceof Error) toastDomainError(error);
		} finally {
			setCopying(false);
		}
	};

	const visible = revealed ? secret.data?.secret : undefined;
	return (
		<span className="webhook-secret">
			<span className="webhook-secret__row">
				<span
					className="webhook-secret__value domain-field__value--mono"
					translate="no"
				>
					{visible ?? MASKED_SECRET}
				</span>
				<Button
					variant="ghost"
					size="xs"
					aria-label={
						revealed ? "Hide signing secret" : "Reveal signing secret"
					}
					pending={revealed && secret.isFetching && secret.data === undefined}
					onClick={() => setRevealed(!revealed)}
				>
					{revealed ? (
						<EyeOff aria-hidden="true" data-icon="inline-start" />
					) : (
						<Eye aria-hidden="true" data-icon="inline-start" />
					)}
					{revealed ? "Hide" : "Reveal"}
				</Button>
				<Button
					variant="ghost"
					size="xs"
					aria-label="Copy signing secret"
					pending={copying}
					onClick={() => void copySecret()}
				>
					<Copy aria-hidden="true" data-icon="inline-start" />
					Copy
				</Button>
			</span>
			{revealed && secret.error !== null ? (
				<span className="webhook-secret__error" role="alert">
					{explainDomainError(secret.error).body}
				</span>
			) : null}
		</span>
	);
};

const expirySchema = z.enum(["0", "1", "24", "168"]);
type Expiry = z.infer<typeof expirySchema>;

const EXPIRY_OPTIONS: Record<Expiry, string> = {
	"0": "Now",
	"1": "In 1 hour",
	"24": "In 24 hours",
	"168": "In 7 days",
};

const EXPIRY_HOURS = { "0": 0, "1": 1, "24": 24, "168": 168 } as const;

const EXPIRY_OVERLAP: Record<Exclude<Expiry, "0">, string> = {
	"1": "Deliveries carry both signatures for 1 hour.",
	"24": "Deliveries carry both signatures for 24 hours.",
	"168": "Deliveries carry both signatures for 7 days.",
};

const DEFAULT_EXPIRY = expirySchema.parse(
	String(WEBHOOK_SECRET_EXPIRY_DEFAULT_HOURS),
);

const rotationKeys = (): { own: string; shared: string } => ({
	own: crypto.randomUUID(),
	shared: crypto.randomUUID(),
});

const rotatedTitle = (
	wasShared: boolean,
	result: WebhookEndpointSecretRotation,
): string => {
	if (result.shared) return "Endpoint returned to the instance secret";
	return wasShared ? "Endpoint secret generated" : "Signing secret rotated";
};

export const RotateSecretDialog = ({
	client,
	endpoint,
	open,
	onOpenChange,
}: {
	client: DomainClient;
	endpoint: WebhookEndpointFull;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}): ReactElement => {
	const rotate = useRotateWebhookEndpointSecret(client);
	const formId = useId();
	const [expiry, setExpiry] = useState<Expiry>(DEFAULT_EXPIRY);
	const [keys, setKeys] = useState(rotationKeys);

	useEffect(() => {
		if (!open) return;
		setExpiry(DEFAULT_EXPIRY);
		setKeys(rotationKeys());
	}, [open]);

	const wasShared = endpoint.sharedSecret;
	const pendingShared =
		rotate.isPending && rotate.variables?.input.shared === true;
	const pendingOwn = rotate.isPending && !pendingShared;

	const run = (shared: boolean): void => {
		if (rotate.isPending) return;
		rotate.mutate(
			{
				id: endpoint.id,
				input: {
					expiresInHours: EXPIRY_HOURS[expiry],
					idempotencyKey: shared ? keys.shared : keys.own,
					...(shared ? { shared: true as const } : {}),
				},
			},
			{
				onSuccess: (result) => {
					toast.success({
						title: rotatedTitle(wasShared, result),
						description:
							result.previousSecretExpiresAt === null
								? "The previous secret no longer signs deliveries."
								: `The previous secret signs deliveries until ${formatDateTime(result.previousSecretExpiresAt)}.`,
					});
					onOpenChange(false);
				},
			},
		);
	};

	const submit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		run(false);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{wasShared ? "Use own signing secret" : "Rotate signing secret"}
					</DialogTitle>
					<DialogDescription>
						{wasShared
							? "Generates a signing secret for this endpoint only. Until the previous secret expires, deliveries also carry a signature from SENLY_WEBHOOK_SECRET."
							: "Generates a new signing secret for this endpoint. Until the previous secret expires, deliveries also carry a signature from it."}
					</DialogDescription>
				</DialogHeader>
				<form id={formId} onSubmit={submit}>
					<Field name="expires_in_hours">
						<FieldLabel>Previous secret expires</FieldLabel>
						<Select
							items={EXPIRY_OPTIONS}
							value={expiry}
							disabled={rotate.isPending}
							onValueChange={(next: unknown) => {
								const parsed = expirySchema.safeParse(next);
								if (!parsed.success) return;
								setExpiry(parsed.data);
								setKeys(rotationKeys());
							}}
						>
							<SelectTrigger aria-label="Previous secret expires">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{expirySchema.options.map((value) => (
									<SelectItem key={value} value={value}>
										{EXPIRY_OPTIONS[value]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<FieldDescription>
							{expiry === "0"
								? "Deliveries stop carrying the previous signature at once."
								: EXPIRY_OVERLAP[expiry]}
						</FieldDescription>
					</Field>
				</form>
				<DialogFooter className="webhook-secret-dialog__footer">
					<DialogClose render={<Button variant="outline" size="sm" />}>
						Cancel
					</DialogClose>
					{wasShared ? null : (
						<Button
							variant="outline"
							size="sm"
							pending={pendingShared}
							disabled={pendingOwn}
							onClick={() => run(true)}
						>
							Return to instance secret
						</Button>
					)}
					<Button
						type="submit"
						form={formId}
						variant="default"
						size="sm"
						pending={pendingOwn}
						disabled={pendingShared}
					>
						{wasShared ? "Generate secret" : "Rotate secret"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
