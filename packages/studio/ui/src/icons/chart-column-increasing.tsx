import type { Variants } from "motion/react";
import { motion, useAnimation } from "motion/react";
import type { HTMLAttributes } from "react";
import { forwardRef, useCallback, useImperativeHandle, useRef } from "react";

export interface ChartColumnIncreasingIconHandle {
	startAnimation: () => void;
	stopAnimation: () => void;
}

interface ChartColumnIncreasingIconProps extends HTMLAttributes<HTMLSpanElement> {
	size?: number;
}

const BAR_VARIANTS: Variants = {
	normal: { pathLength: 1, opacity: 1 },
	animate: (index: number) => ({
		pathLength: [0, 1],
		opacity: [0, 1],
		transition: { delay: index * 0.1, duration: 0.3, ease: "easeOut" },
	}),
};

const BARS = ["M8 17v-3", "M13 17V9", "M18 17V5"] as const;

const ChartColumnIncreasingIcon = forwardRef<
	ChartColumnIncreasingIconHandle,
	ChartColumnIncreasingIconProps
>(({ onMouseEnter, onMouseLeave, className, size = 28, ...props }, ref) => {
	const controls = useAnimation();
	const isControlledRef = useRef(false);

	useImperativeHandle(ref, () => {
		isControlledRef.current = true;

		return {
			startAnimation: () => controls.start("animate"),
			stopAnimation: () => controls.start("normal"),
		};
	});

	const handleMouseEnter = useCallback(
		(e: React.MouseEvent<HTMLSpanElement>) => {
			if (isControlledRef.current) {
				onMouseEnter?.(e);
			} else {
				controls.start("animate");
			}
		},
		[controls, onMouseEnter],
	);

	const handleMouseLeave = useCallback(
		(e: React.MouseEvent<HTMLSpanElement>) => {
			if (isControlledRef.current) {
				onMouseLeave?.(e);
			} else {
				controls.start("normal");
			}
		},
		[controls, onMouseLeave],
	);

	return (
		<span
			className={className}
			onMouseEnter={handleMouseEnter}
			onMouseLeave={handleMouseLeave}
			{...props}
		>
			<svg
				fill="none"
				height={size}
				stroke="currentColor"
				strokeLinecap="round"
				strokeLinejoin="round"
				strokeWidth="2"
				viewBox="0 0 24 24"
				width={size}
				xmlns="http://www.w3.org/2000/svg"
			>
				<path d="M3 3v16a2 2 0 0 0 2 2h16" />
				{BARS.map((d, index) => (
					<motion.path
						animate={controls}
						custom={index}
						d={d}
						initial="normal"
						key={d}
						variants={BAR_VARIANTS}
					/>
				))}
			</svg>
		</span>
	);
});

ChartColumnIncreasingIcon.displayName = "ChartColumnIncreasingIcon";

export { ChartColumnIncreasingIcon };
