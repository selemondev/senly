import type { Variants } from "motion/react";
import { motion, useAnimation } from "motion/react";
import type { HTMLAttributes } from "react";
import { forwardRef, useCallback, useImperativeHandle, useRef } from "react";

export interface PhoneIncomingHandle {
	startAnimation: () => void;
	stopAnimation: () => void;
}

interface PhoneIncomingProps extends HTMLAttributes<HTMLSpanElement> {
	size?: number;
}

const ARROW_VARIANTS: Variants = {
	normal: {
		x: 0,
		y: 0,
		transition: { duration: 0.3, ease: "easeOut" },
	},
	animate: {
		x: [0, 2, -1, 0],
		y: [0, -2, 1, 0],
		transition: { duration: 0.6, ease: "easeInOut" },
	},
};

const PhoneIncomingIcon = forwardRef<PhoneIncomingHandle, PhoneIncomingProps>(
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
					<motion.g animate={controls} variants={ARROW_VARIANTS}>
						<path d="M16 2v6h6" />
						<path d="m22 2-6 6" />
					</motion.g>
					<path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" />
				</svg>
			</span>
		);
	},
);

PhoneIncomingIcon.displayName = "PhoneIncomingIcon";

export { PhoneIncomingIcon };
