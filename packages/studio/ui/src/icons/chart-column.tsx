import type { Variants } from "motion/react";
import { motion, useAnimation } from "motion/react";
import type { HTMLAttributes } from "react";
import { forwardRef, useCallback, useImperativeHandle, useRef } from "react";

export interface ChartColumnIconHandle {
	startAnimation: () => void;
	stopAnimation: () => void;
}

interface ChartColumnIconProps extends HTMLAttributes<HTMLSpanElement> {
	size?: number;
}

const barVariants = (delay: number): Variants => ({
	normal: { scaleY: 1 },
	animate: {
		scaleY: [1, 0.4, 1],
		transition: { duration: 0.5, ease: "easeInOut", delay },
	},
});

const BARS = [
	{ d: "M8 17v-3", delay: 0 },
	{ d: "M13 17V5", delay: 0.08 },
	{ d: "M18 17V9", delay: 0.16 },
] as const;

const ChartColumnIcon = forwardRef<ChartColumnIconHandle, ChartColumnIconProps>(
	({ onMouseEnter, onMouseLeave, className, size = 28, ...props }, ref) => {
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
					{BARS.map((bar) => (
						<motion.path
							key={bar.d}
							animate={controls}
							d={bar.d}
							initial="normal"
							style={{ originY: "17px" }}
							variants={barVariants(bar.delay)}
						/>
					))}
				</svg>
			</span>
		);
	},
);

ChartColumnIcon.displayName = "ChartColumnIcon";

export { ChartColumnIcon };
