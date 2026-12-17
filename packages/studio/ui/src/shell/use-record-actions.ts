import { useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";

import { CORRELATION_TERM_MIN } from "../../../src/lanes/domain/contract";
import type {
	CorrelationField,
	CorrelationHit,
	CorrelationHitType,
} from "../../../src/lanes/domain/contract";
import { createDomainClient } from "../lib/domain-client";
import { shortId } from "../lib/domain-format";
import { useCorrelationSearch } from "../lib/queries";
import { SEARCH_WAIT_MS } from "../lib/search-term";
import { recordRouteForId } from "../routes/events/search";
import type { StudioAction } from "./action-registry";
import { useSession } from "./session";

const RECORD_GROUP = "Provider records";

const HIT_LABELS: Record<CorrelationHitType, string> = {
	payment_intent: "Payment intent",
	transaction: "Transaction",
	receipt: "Receipt",
	payout: "Payout",
};

const FIELD_LABELS: Record<CorrelationField, string> = {
	checkout_request_id: "Request ID",
	conversation_id: "Conversation ID",
	provider_receipt: "Provider receipt",
	linked: "Linked record",
};

export type RecordSearchStatus = "idle" | "loading" | "empty" | "error";

export type RecordSearch = {
	actions: StudioAction[];
	status: RecordSearchStatus;
};

export const useRecordActions = (
	query: string,
	open: boolean,
): RecordSearch => {
	const { session } = useSession();
	const navigate = useNavigate();
	const client = useMemo(
		() =>
			session === null
				? null
				: createDomainClient(session.client, session.pairing),
		[session],
	);

	const typed = query.trim();
	const [settled, setSettled] = useState("");
	useEffect(() => {
		const timer = setTimeout(() => setSettled(typed), SEARCH_WAIT_MS);
		return () => clearTimeout(timer);
	}, [typed]);

	const direct = useMemo(() => recordRouteForId(typed), [typed]);
	const searchable =
		open &&
		client !== null &&
		direct === null &&
		typed.length >= CORRELATION_TERM_MIN &&
		!/\s/.test(typed);
	const found = useCorrelationSearch(
		client,
		searchable && settled === typed ? typed : "",
	);

	const actions = useMemo((): StudioAction[] => {
		if (direct !== null) {
			return [
				{
					id: `record-open-${direct.id}`,
					label: `Open ${direct.objectType.replaceAll("_", " ")} ${shortId(direct.id)}`,
					group: "Records",
					run: () => {
						void navigate({ to: direct.to, params: { id: direct.id } });
					},
				},
			];
		}
		const go = (hit: CorrelationHit): void => {
			switch (hit.type) {
				case "payment_intent":
					void navigate({ to: "/payment-intents/$id", params: { id: hit.id } });
					return;
				case "transaction":
					void navigate({ to: "/transactions/$id", params: { id: hit.id } });
					return;
				case "receipt":
					void navigate({ to: "/receipts/$id", params: { id: hit.id } });
					return;
				case "payout":
					void navigate({ to: "/payouts/$id", params: { id: hit.id } });
					return;
			}
		};
		return (found.data?.hits ?? []).map((hit): StudioAction => ({
			id: `record-${hit.type}-${hit.id}`,
			label: `${HIT_LABELS[hit.type]} ${shortId(hit.id)} · ${FIELD_LABELS[hit.matchedOn]}`,
			group: RECORD_GROUP,
			run: () => go(hit),
		}));
	}, [direct, found.data, navigate]);

	let status: RecordSearchStatus = "idle";
	if (searchable) {
		if (found.isError) status = "error";
		else if (settled !== typed || found.data === undefined) status = "loading";
		else if (found.data.hits.length === 0) status = "empty";
	}
	return { actions, status };
};
