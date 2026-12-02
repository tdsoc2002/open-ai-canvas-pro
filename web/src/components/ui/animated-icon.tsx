import type { DOMAttributes, ReactElement, RefCallback, SVGProps } from "react";
import UseAnimations, { type Animation, type EventProps, type Interaction } from "react-useanimations";
import infinity from "react-useanimations/lib/infinity";

import "./animated-icon.css";

export type IconProps = SVGProps<SVGSVGElement> & {
    size?: number | string;
    renderTrigger?: (icon: ReactElement, events?: EventProps) => ReactElement;
};

type AnimatedIconProps = IconProps & {
    animation: Animation | null;
    interaction?: Interaction;
    active?: boolean;
};

export function AnimatedIcon({ animation, active, interaction = "hover-replay", size = 24, width = size, height = size, color, stroke, fill, strokeWidth = 2, children, renderTrigger, ...props }: AnimatedIconProps) {
    const hidden = !(props["aria-label"] || props["aria-labelledby"] || children);
    if (!animation?.animationData) {
        const icon = (
            <svg aria-hidden={hidden || undefined} role={hidden ? undefined : "img"} focusable="false" width={width} height={height} color={color} stroke={stroke} fill={fill} strokeWidth={strokeWidth} data-icon-unavailable="" {...props}>
                {children}
            </svg>
        );
        return renderTrigger ? renderTrigger(icon) : icon;
    }
    const { nm: name, w: viewWidth, h: viewHeight } = animation.animationData as { nm: string; w: number; h: number };
    return (
        <UseAnimations
            animation={animation}
            active={active}
            interaction={interaction}
            strokeColor={stroke ?? color}
            fillColor={fill}
            render={(events, { ref, style }) => {
                const icon = (
                    <svg
                        {...(renderTrigger ? undefined : (events as unknown as DOMAttributes<SVGSVGElement>))}
                        aria-hidden={hidden || undefined}
                        role={hidden ? undefined : "img"}
                        focusable="false"
                        width={width}
                        height={height}
                        viewBox={`0 0 ${viewWidth} ${viewHeight}`}
                        strokeWidth={strokeWidth}
                        data-useanimations=""
                        data-icon={name}
                        data-icon-active={active}
                        {...props}
                    >
                        {children}
                        {/* The player only appends and removes its SVG from the mount element. */}
                        <g ref={ref as unknown as RefCallback<SVGGElement>} style={{ ...style, display: undefined, overflow: undefined, flexShrink: undefined, width: undefined, height: undefined }} />
                    </svg>
                );
                return renderTrigger ? renderTrigger(icon, events) : icon;
            }}
        />
    );
}

export function AnimatedBrandMark({ className, size = 18 }: { className?: string; size?: number | string }) {
    return <AnimatedIcon animation={infinity} size={size} className={className} />;
}

export function createAnimatedIcon(animation: Animation, options?: { active?: boolean; interaction?: Interaction }) {
    return function Icon(props: IconProps) {
        return <AnimatedIcon animation={animation} interaction={options?.interaction} active={options?.active} {...props} />;
    };
}
