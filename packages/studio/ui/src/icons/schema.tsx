import { Network } from "lucide-react";
import { forwardRef, useImperativeHandle, useState } from "react";
import type { HTMLAttributes } from "react";

import type { NavIconHandle } from "../shell/nav";

export const SchemaIcon = forwardRef<
	NavIconHandle,
	HTMLAttributes<HTMLDivElement> & { size?: number }
>(({ size, ...props }, ref) => {
	const [active, setActive] = useState(false);
	useImperativeHandle(
		ref,
		() => ({
			startAnimation: () => setActive(true),
			stopAnimation: () => setActive(false),
		}),
		[],
	);
	return (
		<div {...props}>
			<Network size={size} strokeWidth={active ? 2.5 : 2} aria-hidden="true" />
		</div>
	);
});
