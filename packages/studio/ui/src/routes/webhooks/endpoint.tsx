import { webhookEndpointHealth } from "@senly/machines";
import { Button } from "@senly/ui/react/button";
import { useCopy } from "@senly/ui/react/copy-button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@senly/ui/react/dialog";
import { Field, FieldDescription, FieldLabel } from "@senly/ui/react/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@senly/ui/react/select";
import { toast } from "@senly/ui/react/toast";
import { Copy, Eye, EyeOff } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { FormEvent, ReactElement } from "react";
import * as z from "zod";

import { WEBHOOK_SECRET_EXPIRY_DEFAULT_HOURS } from "../../../../src/lanes/domain/contract";
import type {
	WebhookEndpointFull,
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
	"isActive" | "disabledReason" | "failingSince" | "throttledUntil"
>;

export type EndpointStatus = { label: string; tone: StatusTone };

export const endpointStatus = (
	endpoint: EndpointHealth,
	form: "list" | "detail",
	now: Date,
): EndpointStatus => {
	const health = webhookEndpointHealth(
		{
			deleted: false,
			isActive: endpoint.isActive,
			disabledReason: endpoint.disabledReason,
			failingSince:
				endpoint.failingSince === null ? null : new Date(endpoint.failingSince),
			throttledUntil:
				endpoint.throttledUntil === null
					? null
					: new Date(endpoint.throttledUntil),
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
	const secret = useWebhookEndpointSecret(client, endpoint.id, revealed);
	const copy = useCopy();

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

const rotationKey = (): string => crypto.randomUUID();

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
	const [key, setKey] = useState(rotationKey);

	useEffect(() => {
		if (!open) return;
		setExpiry(DEFAULT_EXPIRY);
		setKey(rotationKey());
	}, [open]);

	const submit = (event: FormEvent<HTMLFormElement>): void => {
		event.preventDefault();
		if (rotate.isPending) return;
		rotate.mutate(
			{
				id: endpoint.id,
				input: {
					expiresInHours: EXPIRY_HOURS[expiry],
					idempotencyKey: key,
				},
			},
			{
				onSuccess: (result) => {
					toast.success({
						title: "Signing secret rotated",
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

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Rotate signing secret</DialogTitle>
					<DialogDescription>
						Generates a new signing secret for this endpoint. Until the previous
						secret expires, deliveries also carry a signature from it.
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
								setKey(rotationKey());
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
					<Button
						type="submit"
						form={formId}
						variant="default"
						size="sm"
						pending={rotate.isPending}
					>
						Rotate secret
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
