"use client";

import type { SharedProps } from "fumadocs-ui/contexts/search";
import { lazy, Suspense, useEffect, useState } from "react";

const SenlySearchDialogPanel = lazy(() =>
	import("./search-dialog-panel").then((module) => ({
		default: module.SenlySearchDialogPanel,
	})),
);

export function SenlySearchDialog(props: SharedProps) {
	const [activated, setActivated] = useState(props.open);

	useEffect(() => {
		if (props.open) setActivated(true);
	}, [props.open]);

	if (!activated && !props.open) return null;

	return (
		<Suspense fallback={null}>
			<SenlySearchDialogPanel {...props} />
		</Suspense>
	);
}
