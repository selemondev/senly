import type { ReactNode, Ref } from "react";

type StepHeaderProps = {
	title: ReactNode;
	onBack?: () => void;
	backLabel: string;
	titleRef?: Ref<HTMLHeadingElement>;
};

export function StepHeader({
	title,
	onBack,
	backLabel,
	titleRef,
}: StepHeaderProps) {
	return (
		<div className="senly-checkout__stablecoin-head">
			{onBack ? (
				<button
					type="button"
					className="senly-checkout__stablecoin-back"
					aria-label={backLabel}
					onClick={onBack}
				>
					<svg
						viewBox="0 0 16 16"
						width="16"
						height="16"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
						strokeLinecap="round"
						strokeLinejoin="round"
						aria-hidden="true"
						focusable="false"
					>
						<path d="M10 3.5 5.5 8l4.5 4.5" />
					</svg>
				</button>
			) : null}
			<h3
				ref={titleRef}
				className="senly-checkout__stablecoin-title"
				tabIndex={-1}
			>
				{title}
			</h3>
		</div>
	);
}
