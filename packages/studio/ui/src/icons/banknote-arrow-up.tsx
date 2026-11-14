import { motion, useAnimation } from "motion/react";
import type React from "react";
import type { HTMLAttributes } from "react";
import { forwardRef, useCallback, useImperativeHandle, useRef } from "react";

export interface BanknoteArrowUpIconHandle {
	startAnimation: () => void;
	stopAnimation: () => void;
}

interface BanknoteArrowUpIconProps extends HTMLAttributes<HTMLSpanElement> {
	size?: number;
}

const BANKNOTE_ARROW_UP = forwardRef<
	BanknoteArrowUpIconHandle,
	BanknoteArrowUpIconProps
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
			<motion.svg
				animate={controls}
				fill="none"
				height={size}
				initial="normal"
				stroke="currentColor"
				strokeLinecap="round"
				strokeLinejoin="round"
				strokeWidth="2"
				viewBox="0 0 24 24"
				width={size}
				xmlns="http://www.w3.org/2000/svg"
			>
				<path d="M12 18H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5" />
				<path d="M18 12h.01" />
				<path d="M6 12h.01" />
				<circle cx="12" cy="12" r="2" />
				<motion.g
					variants={{
						normal: { y: 0 },
						animate: {
							y: [0, -2, 0],
							transition: { duration: 0.5, ease: "easeOut" },
						},
					}}
				>
					<path d="M19 22v-6" />
					<path d="m22 19-3-3-3 3" />
				</motion.g>
			</motion.svg>
		</span>
	);
});

BANKNOTE_ARROW_UP.displayName = "BanknoteArrowUpIcon";

export { BANKNOTE_ARROW_UP as BanknoteArrowUpIcon };
