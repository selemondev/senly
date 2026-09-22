import { Alert, AlertDescription, AlertTitle } from "@senly/ui/alert";
import { Button } from "@senly/ui/button";
import { TriangleAlert } from "lucide-react";
import type { ReactElement, ReactNode } from "react";

import { DomainLaneError } from "../../lib/domain-client";
import { explainDomainError } from "../../lib/domain-errors";

export const DomainErrorPanel = ({
	error,
	onRetry,
	children,
}: {
	error: Error;
	onRetry?: () => void;
	children?: ReactNode;
}): ReactElement => {
	const copy = explainDomainError(error);
	const code = error instanceof DomainLaneError ? error.code : null;

	return (
		<Alert variant="destructive" className="domain-error">
			<TriangleAlert aria-hidden="true" />
			<AlertTitle className="domain-error__head">
				<h2 className="domain-error__title">{copy.title}</h2>
				{code === null ? null : (
					<code className="domain-error__code" translate="no">
						{code}
					</code>
				)}
			</AlertTitle>
			<AlertDescription>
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
			</AlertDescription>
		</Alert>
	);
};
