import type { ReactElement } from "react";

import { DomainErrorPanel } from "../routes/customers/errors";

const revealError = (node: HTMLDivElement | null): void => {
	node?.scrollIntoView({ block: "nearest" });
};

export const SheetError = ({
	error,
}: {
	error: Error | null;
}): ReactElement | null =>
	error === null ? null : (
		<div ref={revealError}>
			<DomainErrorPanel error={error} showBack={false} />
		</div>
	);
