import { motion, useAnimation, type Variants } from "motion/react";
import type { HTMLAttributes } from "react";
import { forwardRef, useCallback, useImperativeHandle, useRef } from "react";
export interface BotIconHandle {
	startAnimation: () => void;
	stopAnimation: () => void;
}

interface BotIconProps extends HTMLAttributes<HTMLSpanElement> {
	size?: number;
}

const EYE_VARIANTS: Variants = {
	normal: { scaleY: 1, transition: { duration: 0.15 } },
	animate: { scaleY: [1, 0.1, 1], transition: { duration: 0.3 } },
};

const BotIcon = forwardRef<BotIconHandle, BotIconProps>(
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
					<path d="M12 8V4H8" />
					<rect height="12" rx="2" width="16" x="4" y="8" />
					<path d="M2 14h2" />
					<path d="M20 14h2" />
					<motion.path
						animate={controls}
						d="M15 13v2"
						initial="normal"
						style={{ originY: "14px" }}
						variants={EYE_VARIANTS}
					/>
					<motion.path
						animate={controls}
						d="M9 13v2"
						initial="normal"
						style={{ originY: "14px" }}
						variants={EYE_VARIANTS}
					/>
				</svg>
			</span>
		);
	},
);

BotIcon.displayName = "BotIcon";

export { BotIcon };
