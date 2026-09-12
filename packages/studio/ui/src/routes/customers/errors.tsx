import { Button } from "@senly/ui/button";
import { TriangleAlert } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import type { DomainErrorCode } from "../../../../src/lanes/domain/contract";
import { ConnectorError } from "../../lib/connector";
import { DomainLaneError } from "../../lib/domain-client";

type LaneCopy = { title: string; body: string };

/**
 * Every code the lane can name gets a sentence about what to do next: the
 * point of the typed envelope is that the screen explains the cause instead
 * of leaving the reader with a status number.
 */
const LANE_COPY: Record<DomainErrorCode, LaneCopy> = {
	unknown_customer: {
		title: "No such customer",
		body: "This instance has no customer with that id. It may have been deleted, or the id may belong to another environment.",
	},
	domain_unavailable: {
		title: "The domain lane cannot read this instance",
		body: "The connector reached the app but could not read its Senly context. Check that the instance finished booting, then try again.",
	},
	invalid_query: {
		title: "That request does not make sense",
		body: "The lane rejected these parameters. Clearing the filter and starting from the first page usually fixes a hand-edited URL.",
	},
	read_only: {
		title: "This connector is read-only",
		body: "Studio was started with --read-only, so it refuses every write before the instance is touched. Restart it without that flag to make changes.",
	},
	invalid_input: {
		title: "The instance refused this change",
		body: "One of the fields is not something this instance accepts. The sentence above comes from the API itself and names what to fix.",
	},
	write_failed: {
		title: "The write did not happen",
		body: "The connector reached the instance and the change was not made. The reason is in the connector's own output, in the terminal running studio.",
	},
};

const CONNECTOR_COPY: Record<string, LaneCopy> = {
	unreachable: {
		title: "The connector stopped answering",
		body: "Nothing is listening where the pairing points. Restart the app with SENLY_STUDIO=1 and open the pairing link it prints.",
	},
	unauthorized: {
		title: "The pairing token is stale",
		body: "The connector rotates its token every run. Open the pairing link the current run printed.",
	},
	forbidden: {
		title: "This origin is not allowed",
		body: "The connector refused this page's origin. Open Studio from the URL the connector printed.",
	},
	protocol: {
		title: "Unexpected connector response",
		body: "The connector answered with something the domain lane does not understand. It is likely a version mismatch between the app's Senly and this Studio build.",
	},
};

const explain = (error: Error): LaneCopy => {
	if (error instanceof DomainLaneError) return LANE_COPY[error.code];
	if (error instanceof ConnectorError) {
		return (
			CONNECTOR_COPY[error.kind] ?? {
				title: "The connector failed",
				body: error.message,
			}
		);
	}
	return { title: "Something went wrong", body: error.message };
};

export const DomainErrorPanel = ({
	error,
	onRetry,
	children,
}: {
	error: Error;
	onRetry?: () => void;
	children?: ReactNode;
}): ReactElement => {
	const copy = explain(error);
	const code = error instanceof DomainLaneError ? error.code : null;

	return (
		<div className="domain-error" role="alert">
			<div className="domain-error__head">
				<TriangleAlert size={16} aria-hidden="true" />
				<h2 className="domain-error__title">{copy.title}</h2>
				{code === null ? null : (
					<code className="domain-error__code">{code}</code>
				)}
			</div>
			<p className="domain-error__body">{copy.body}</p>

			{code === null ? (
				<p className="domain-error__detail">{error.message}</p>
			) : null}

			{onRetry === undefined && children === undefined ? null : (
				// One row for every way out of this screen: a retry and whatever
				// the page adds (clearing a search that found nothing to read).
				<div className="domain-error__actions">
					{onRetry === undefined ? null : (
						<Button variant="outline" size="sm" onClick={onRetry}>
							Try again
						</Button>
					)}
					{children}
				</div>
			)}
		</div>
	);
};
