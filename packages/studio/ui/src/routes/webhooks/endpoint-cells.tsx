import { Button } from "@senly/ui/button";
import { useCopy } from "@senly/ui/copy-button";
import { toast } from "@senly/ui/toast";
import { Link } from "@tanstack/react-router";
import { Copy, Send } from "lucide-react";
import { useState } from "react";
import type { ReactElement } from "react";

import type { WebhookEndpointListRow } from "../../../../src/lanes/domain/contract";
import { EmptyCell } from "../../components/cells";
import {
	DeliveryStatusBadge,
	responseCodeTone,
} from "../../components/delivery-columns";
import { StatusBadge } from "../../components/status-badge";
import { TimeCell } from "../../components/time-cell";
import { toastDomainError } from "../../lib/domain-errors";
import { deliveryStatusLabel } from "../../lib/domain-labels";
import {
	useSendWebhookEndpointTest,
	useWebhookEndpointSecret,
} from "../../lib/queries";
import { useConnection } from "../../shell/connection";
import { useDomainClient } from "../customers/client";

const MASKED_SECRET = "whsec_••••••••";

export const LastDeliveryCell = ({
	endpoint,
}: {
	endpoint: WebhookEndpointListRow;
}): ReactElement => {
	const last = endpoint.lastDelivery;
	if (last === null) return <EmptyCell />;
	return (
		<span className="domain-time">
			<Link
				to="/webhook-deliveries/$id"
				params={{ id: last.id }}
				className="domain-row-link"
				title={`Delivery ${deliveryStatusLabel(last.status)}`}
			>
				{last.statusCode === null ? (
					<DeliveryStatusBadge status={last.status} />
				) : (
					<StatusBadge tone={responseCodeTone(last.statusCode)}>
						{String(last.statusCode)}
					</StatusBadge>
				)}
			</Link>
			<TimeCell iso={last.at} />
		</span>
	);
};

export const SigningSecretCell = ({
	endpoint,
}: {
	endpoint: WebhookEndpointListRow;
}): ReactElement => {
	const client = useDomainClient();
	const secret = useWebhookEndpointSecret(client, endpoint.id, false);
	const copy = useCopy();
	const [copying, setCopying] = useState(false);

	if (endpoint.sharedSecret) {
		return (
			<StatusBadge
				tone="warning"
				title="Signs with SENLY_WEBHOOK_SECRET. Rotate the secret to give the endpoint its own."
			>
				Instance secret
			</StatusBadge>
		);
	}

	const copySecret = async (): Promise<void> => {
		if (copying) return;
		setCopying(true);
		try {
			const known =
				secret.data ?? (await secret.refetch({ throwOnError: true })).data;
			if (known !== undefined) {
				copy({ text: known.secret, subject: "signing secret" });
			}
		} catch (error) {
			if (error instanceof Error) toastDomainError(error);
		} finally {
			setCopying(false);
		}
	};

	return (
		<Button
			variant="ghost"
			size="xs"
			className="domain-id"
			aria-label="Copy signing secret"
			pending={copying}
			onClick={() => void copySecret()}
		>
			<span className="domain-id__text" translate="no">
				{MASKED_SECRET}
			</span>
			<Copy aria-hidden="true" data-icon="inline-end" />
		</Button>
	);
};

export const SendTestEventButton = ({
	endpoint,
}: {
	endpoint: Pick<WebhookEndpointListRow, "id" | "isActive">;
}): ReactElement => {
	const client = useDomainClient();
	const { handshake } = useConnection();
	const send = useSendWebhookEndpointTest(client);
	const blocked = handshake.readOnly || !endpoint.isActive;
	return (
		<Button
			variant="ghost"
			size="xs"
			disabled={blocked}
			pending={send.isPending}
			title={
				handshake.readOnly
					? "Read-only connection"
					: endpoint.isActive
						? undefined
						: "Enable the endpoint to send a test event"
			}
			onClick={() =>
				send.mutate(endpoint.id, {
					onSuccess: (delivery) =>
						toast.success({
							title: "Test event sent",
							description: `Delivery ${deliveryStatusLabel(delivery.status)}`,
						}),
				})
			}
		>
			<Send aria-hidden="true" data-icon="inline-start" />
			Send test
		</Button>
	);
};
