import type { ReactNode } from "react";

import { ChapterHeader, type ChapterHeaderProps } from "./chapter-header";
import { cn } from "./cn";

export type SectionProps = ChapterHeaderProps & {
	id: string;
	children?: ReactNode;
	wide?: boolean;
	/** Places the header inside a custom layout (e.g. beside the visual) instead of above `children`. */
	compose?: (header: ReactNode) => ReactNode;
};

export function Section({
	id,
	children,
	wide,
	compose,
	...headerProps
}: SectionProps) {
	const header = <ChapterHeader id={id} {...headerProps} />;
	return (
		<section
			id={id}
			data-playback-scope=""
			aria-labelledby={`${id}-title`}
			className="scroll-mt-16 py-12 md:py-24"
		>
			<div
				className={cn(
					"mx-auto flex w-full flex-col gap-8 md:gap-12",
					wide ? "max-w-7xl" : "max-w-5xl",
				)}
			>
				{compose ? (
					compose(header)
				) : (
					<>
						{header}
						<div className="min-w-0">{children}</div>
					</>
				)}
			</div>
		</section>
	);
}
