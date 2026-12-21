import { useReducedMotion } from "motion/react";
import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { preload } from "react-dom";
import { useTranslation } from "react-i18next";
import otterTexture from "./assets/creation-hero-otter-texture.webp";

export function CreationHeroStage({ isTyping, busy, canvasHome, hasViewSwitcher, trailingAction }: { isTyping: boolean; busy: boolean; canvasHome?: boolean; hasViewSwitcher?: boolean; trailingAction?: ReactNode }) {
    preload(otterTexture, { as: "image", fetchPriority: "high" });
    const { t } = useTranslation();
    const uid = useId().replace(/:/g, "");
    const reducedMotion = useReducedMotion();
    const mascotRef = useRef<HTMLButtonElement>(null);
    // 512x512 角色坐标系下的 3D 眼球虹膜位移量
    const [gaze, setGaze] = useState({ x: 0, y: 0 });
    const [blinking, setBlinking] = useState(false);
    const [cheering, setCheering] = useState(false);
    const cheerTimerRef = useRef<number | null>(null);
    const pointerIdleTimerRef = useRef<number | null>(null);
    const pointerActiveRef = useRef(false);

    useEffect(() => {
        if (reducedMotion) return;
        let rafId = 0;
        const onPointerMove = (event: PointerEvent) => {
            if (rafId) return;
            rafId = window.requestAnimationFrame(() => {
                rafId = 0;
                const el = mascotRef.current;
                if (!el) return;
                const rect = el.getBoundingClientRect();
                const cx = rect.left + rect.width * 0.47;
                const cy = rect.top + rect.height * 0.45;
                const dx = event.clientX - cx;
                const dy = event.clientY - cy;
                const dist = Math.hypot(dx, dy) || 1;
                const factor = Math.min(1, dist / 280);
                pointerActiveRef.current = true;
                if (pointerIdleTimerRef.current) window.clearTimeout(pointerIdleTimerRef.current);
                pointerIdleTimerRef.current = window.setTimeout(() => {
                    pointerActiveRef.current = false;
                }, 1800);
                setGaze({
                    x: Number(((dx / dist) * 7.8 * factor).toFixed(2)),
                    y: Number(((dy / dist) * 5.2 * factor).toFixed(2)),
                });
            });
        };
        window.addEventListener("pointermove", onPointerMove, { passive: true });
        return () => {
            if (rafId) window.cancelAnimationFrame(rafId);
            if (pointerIdleTimerRef.current) window.clearTimeout(pointerIdleTimerRef.current);
            window.removeEventListener("pointermove", onPointerMove);
        };
    }, [reducedMotion]);

    // 用户输入提示词且鼠标静止时，小源垂眸注视下方的输入框
    useEffect(() => {
        if (reducedMotion || pointerActiveRef.current) return;
        if (isTyping) setGaze({ x: 0, y: 5.0 });
        else setGaze({ x: 0, y: 0 });
    }, [isTyping, reducedMotion]);

    useEffect(() => {
        if (reducedMotion) return;
        let blinkTimeout = 0;
        let openTimeout = 0;
        const scheduleBlink = () => {
            const delay = 2800 + Math.random() * 2600;
            blinkTimeout = window.setTimeout(() => {
                setBlinking(true);
                openTimeout = window.setTimeout(() => {
                    setBlinking(false);
                    scheduleBlink();
                }, 145);
            }, delay);
        };
        scheduleBlink();
        return () => {
            window.clearTimeout(blinkTimeout);
            window.clearTimeout(openTimeout);
        };
    }, [reducedMotion]);

    useEffect(
        () => () => {
            if (cheerTimerRef.current) window.clearTimeout(cheerTimerRef.current);
        },
        [],
    );

    const triggerCheer = useCallback(() => {
        setCheering(true);
        if (cheerTimerRef.current) window.clearTimeout(cheerTimerRef.current);
        cheerTimerRef.current = window.setTimeout(() => {
            setCheering(false);
        }, 760);
    }, []);

    // 切换「生成 / 画布」视图时，小源轻巧打板回应
    const prevCanvasHomeRef = useRef(canvasHome);
    useEffect(() => {
        if (prevCanvasHomeRef.current === canvasHome) return;
        prevCanvasHomeRef.current = canvasHome;
        if (!reducedMotion) triggerCheer();
    }, [canvasHome, reducedMotion, triggerCheer]);

    const leftCopy = t(canvasHome ? "create.heroStage.canvasLeft" : "create.heroStage.left");
    const rightCopy = t(canvasHome ? "create.heroStage.canvasRight" : "create.heroStage.right");
    const fullLabel = `${leftCopy}${rightCopy}`;
    const eyeSquint = cheering;
    const eyeClosed = blinking && !eyeSquint;

    const parallaxStyle = reducedMotion
        ? undefined
        : ({
              "--otter-tilt": `${(gaze.x * 0.22).toFixed(2)}deg`,
              "--otter-shift-x": `${(gaze.x * 0.14).toFixed(2)}px`,
          } as CSSProperties);

    return (
        <header className={`creation-start-heading is-hero-stage${canvasHome ? " is-canvas-home" : ""}${hasViewSwitcher ? " is-above-switcher" : ""}`}>
            {/* 柔和星云弥散微光（焦糖暖金 + 星夜紫双色柔化呼吸，无生硬圆盘） */}
            <div className="creation-hero-nebula" aria-hidden="true">
                <span className="creation-hero-nebula-violet" />
                <span className="creation-hero-nebula-amber" />
                <span className="creation-hero-stardust is-d1" />
                <span className="creation-hero-stardust is-d2" />
                <span className="creation-hero-stardust is-d3" />
                <span className="creation-hero-stardust is-d4" />
            </div>

            <h1 className="creation-hero-headline" aria-label={fullLabel}>
                <span key={canvasHome ? "canvas-l" : "gen-l"} className="creation-hero-phrase is-left" aria-hidden="true">
                    {leftCopy}
                </span>

                <button
                    ref={mascotRef}
                    type="button"
                    style={parallaxStyle}
                    className={`creation-hero-mascot${isTyping ? " is-typing" : ""}${busy ? " is-busy" : ""}${cheering ? " is-cheering" : ""}`}
                    onClick={triggerCheer}
                    aria-label={t("create.heroStage.mascotLabel")}
                    title={t("create.heroStage.mascotHint")}
                >
                    <span className="creation-hero-mascot-halo" aria-hidden="true" />
                    <svg className="creation-hero-mascot-svg" viewBox="0 0 512 512" fill="none" aria-hidden="true">
                        <defs>
                            {/* 纹理左半是身体，右半保留眼睛和场记板，所有切片沿用 512 × 512 坐标。 */}
                            <image id={`${uid}-otter-texture`} href={otterTexture} width="1024" height="512" />
                            <g id={`${uid}-otter-details`}>
                                <use href={`#${uid}-otter-texture`} x="-512" />
                            </g>
                            {/* 水獭主体与场记板下半部（排除右侧独立开合的 3D 场记板上拍条） */}
                            <clipPath id={`${uid}-otter-body-clip`}>
                                <path d="M0 0 H512 V374 L383 403 L383 419 L398 422 L496 403 L512 403 V512 H0 Z" />
                            </clipPath>
                            {/* 独立打板开合的 3D 金紫场记板上拍条 */}
                            <clipPath id={`${uid}-clapper-stick-clip`}>
                                <path d="M382 402 L494 373 L496 404 L398 422 L382 419 Z" />
                            </clipPath>
                            {/* 场记板黄铜铰链盖板（遮住拍条旋转接缝） */}
                            <clipPath id={`${uid}-clapper-hinge-clip`}>
                                <path d="M366 393 H388 V430 H366 Z" />
                            </clipPath>
                            {/* 左右 3D 眼窝裁剪区 */}
                            <clipPath id={`${uid}-left-socket`}>
                                <ellipse cx="141" cy="225" rx="30.4" ry="32.6" />
                            </clipPath>
                            <clipPath id={`${uid}-right-socket`}>
                                <ellipse cx="331.5" cy="225" rx="31.8" ry="33.2" />
                            </clipPath>
                            {/* 左右 3D 浓缩咖啡色虹膜提取区（不含外圈白眼仁） */}
                            <clipPath id={`${uid}-left-iris`}>
                                <ellipse cx="145.5" cy="226" rx="22.8" ry="25.4" />
                            </clipPath>
                            <clipPath id={`${uid}-right-iris`}>
                                <ellipse cx="325.5" cy="226" rx="22.8" ry="25.4" />
                            </clipPath>
                            {/* 3D 焦糖绒毛眼睑渐变（眨眼与笑眼时无缝融入水獭毛色） */}
                            <linearGradient id={`${uid}-otter-eyelid`} x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="#ca8c57" />
                                <stop offset="65%" stopColor="#c38450" />
                                <stop offset="100%" stopColor="#b57644" />
                            </linearGradient>
                            <radialGradient id={`${uid}-otter-floor-shadow`} cx="50%" cy="50%" r="50%">
                                <stop offset="0%" stopColor="rgba(18, 16, 36, 0.28)" />
                                <stop offset="62%" stopColor="rgba(18, 16, 36, 0.11)" />
                                <stop offset="100%" stopColor="rgba(18, 16, 36, 0)" />
                            </radialGradient>
                        </defs>

                        {hasViewSwitcher ? <ellipse className="otter-floor-shadow" cx="248" cy="507" rx="206" ry="13" fill={`url(#${uid}-otter-floor-shadow)`} /> : null}

                        {/* 以底部双爪为支点的柔和呼吸与微倾组 */}
                        <g className="otter-perch-group">
                            <g className="otter-sway-group">
                                <use href={`#${uid}-otter-texture`} clipPath={`url(#${uid}-otter-body-clip)`} />

                                {/* 实时跟随鼠标的 3D 立体虹膜与双高光 */}
                                <g clipPath={`url(#${uid}-left-socket)`}>
                                    <g style={{ transform: `translate(${gaze.x}px, ${gaze.y}px)`, transition: "transform 85ms ease-out" }}>
                                        <use href={`#${uid}-otter-details`} clipPath={`url(#${uid}-left-iris)`} />
                                    </g>
                                </g>
                                <g clipPath={`url(#${uid}-right-socket)`}>
                                    <g style={{ transform: `translate(${gaze.x}px, ${gaze.y}px)`, transition: "transform 85ms ease-out" }}>
                                        <use href={`#${uid}-otter-details`} clipPath={`url(#${uid}-right-iris)`} />
                                    </g>
                                </g>

                                {/* 自然眨眼 / 点击开心笑眼的 3D 焦糖毛绒眼睑 */}
                                {eyeSquint ? (
                                    <g>
                                        <ellipse cx="141" cy="225" rx="33.5" ry="35" fill={`url(#${uid}-otter-eyelid)`} />
                                        <ellipse cx="331.5" cy="225" rx="35" ry="35.5" fill={`url(#${uid}-otter-eyelid)`} />
                                        <path d="M119 231 Q141 209 163 231" stroke="#3f2013" strokeWidth="6.5" strokeLinecap="round" fill="none" />
                                        <path d="M309.5 231 Q331.5 209 353.5 231" stroke="#3f2013" strokeWidth="6.5" strokeLinecap="round" fill="none" />
                                    </g>
                                ) : eyeClosed ? (
                                    <g>
                                        <ellipse cx="141" cy="225" rx="33.5" ry="35" fill={`url(#${uid}-otter-eyelid)`} />
                                        <ellipse cx="331.5" cy="225" rx="35" ry="35.5" fill={`url(#${uid}-otter-eyelid)`} />
                                        <path d="M119 229 Q141 243 163 229" stroke="#3f2013" strokeWidth="5.8" strokeLinecap="round" fill="none" />
                                        <path d="M309.5 229 Q331.5 243 353.5 229" stroke="#3f2013" strokeWidth="5.8" strokeLinecap="round" fill="none" />
                                    </g>
                                ) : null}

                                {/* 独立打板开合的 3D 场记板上拍条 + 铰链前盖 */}
                                <g className="otter-clapper-stick">
                                    <use href={`#${uid}-otter-details`} clipPath={`url(#${uid}-clapper-stick-clip)`} />
                                </g>
                                <use href={`#${uid}-otter-details`} clipPath={`url(#${uid}-clapper-hinge-clip)`} />
                            </g>

                            {/* 悬停、打字或点击打板时的金色星芒微粒 */}
                            <g className="otter-sparkles">
                                <path className="otter-sparkle is-s1" d="M58 146 L63 159 L76 164 L63 169 L58 182 L53 169 L40 164 L53 159 Z" fill="#ffc966" />
                                <path className="otter-sparkle is-s2" d="M446 132 L450 142 L460 146 L450 150 L446 160 L442 150 L432 146 L442 142 Z" fill="#ffe08a" />
                                <path className="otter-sparkle is-s3" d="M466 346 L469 354 L477 357 L469 360 L466 368 L463 360 L455 357 L463 354 Z" fill="#ffd26e" />
                            </g>
                        </g>
                    </svg>
                </button>

                <span key={canvasHome ? "canvas-r" : "gen-r"} className="creation-hero-phrase is-right" aria-hidden="true">
                    {rightCopy}
                </span>
            </h1>

            {trailingAction ? <div className="creation-hero-trailing-action">{trailingAction}</div> : null}
        </header>
    );
}
