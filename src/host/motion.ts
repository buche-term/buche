// Watching what moves, cheaply. Components have no timers: the only work that
// goes on without input is CSS animations and transitions, declared in their
// style sheets and `style` attributes. So:
//
// - Each style sheet is read once, when it's made (`profileSheet`): its size,
//   its keyframes and what they animate, infinite animations, transitions,
//   expensive properties. Boundaries whose sheet or styles can animate are
//   *watched*; the others cost nothing.
// - Watched boundaries are looked at every second (`getAnimations()` on their
//   shadow root: a few µs each; the document's doesn't see into shadow roots).
// - Infinite animations of anything but transform/opacity (layout or paint on
//   every frame, forever) only run while their boundary is visible; with
//   `prefers-reduced-motion`, nothing animates; and when frames go long in
//   style and layout (Long Animation Frames), the heavy ones are paused a while.
//   Pausing is a style sheet added to the boundary's shadow root (dom.ts).

export interface SheetProfile {
    bytes: number;
    rules: number;
    /** Keyframes, by name: the properties they animate. */
    keyframes: Record<string, string[]>;
    /** Some rule runs an animation (and one runs forever). */
    animates: boolean;
    infinite: boolean;
    transitions: boolean;
    /** Keyframes animate more than transform/opacity (layout, paint). */
    heavy: boolean;
    /** Expensive properties used (filter, backdrop-filter, box-shadow...). */
    expensive: string[];
}

const COMPOSITED = new Set(["transform", "opacity", "translate", "rotate", "scale", "offset", "composite", "easing", "computedOffset"]);
const EXPENSIVE = ["filter", "backdrop-filter", "box-shadow", "mix-blend-mode", "will-change"];

export function profileSheet(sheet: CSSStyleSheet, bytes: number): SheetProfile {
    const p: SheetProfile = { bytes, rules: 0, keyframes: {}, animates: false, infinite: false, transitions: false, heavy: false, expensive: [] };
    const walk = (rules: CSSRuleList) => {
        for (const rule of rules) {
            p.rules++;
            if (rule instanceof CSSKeyframesRule) {
                const props = new Set<string>();
                for (const frame of rule.cssRules) {
                    const style = (frame as CSSKeyframeRule).style;
                    for (let i = 0; i < style.length; i++) {
                        props.add(style[i]!);
                    }
                }
                p.keyframes[rule.name] = [...props];
                if ([...props].some((x) => !COMPOSITED.has(x))) {
                    p.heavy = true;
                }
            } else if (rule instanceof CSSStyleRule) {
                const s = rule.style;
                const name = s.getPropertyValue("animation-name");
                if (name && name !== "none") {
                    p.animates = true;
                    if (s.getPropertyValue("animation-iteration-count").includes("infinite")) {
                        p.infinite = true;
                    }
                }
                const duration = s.getPropertyValue("transition-duration");
                if (duration && duration.split(",").some((d) => parseFloat(d) > 0)) {
                    p.transitions = true;
                }
                for (const x of EXPENSIVE) {
                    const v = s.getPropertyValue(x);
                    if (v && v !== "none" && v !== "auto" && !p.expensive.includes(x)) {
                        p.expensive.push(x);
                    }
                }
            }
            if ("cssRules" in rule && !(rule instanceof CSSKeyframesRule)) {
                walk((rule as CSSGroupingRule).cssRules);
            }
        }
    };
    walk(sheet.cssRules);
    return p;
}

/** Whether a sheet (or inline styles) can make things move. */
export function moves(p: SheetProfile | undefined): boolean {
    return !!p && (p.animates || p.transitions);
}

export const MOVING_STYLE = /animation|transition/i;

export interface Watched {
    host: HTMLElement;
    shadow: ShadowRoot;
    /** Put the pause sheet on, or take it off. */
    setPaused(paused: boolean): void;
}

export interface MotionReport {
    running: number;
    /** Infinite animations of layout or paint properties. */
    heavy: number;
    props: string[];
    visible: boolean;
    paused: boolean;
}

export class Motion {
    private watched = new Map<string, { w: Watched; visible: boolean; report: MotionReport }>();
    private io: IntersectionObserver;
    private reduced = matchMedia("(prefers-reduced-motion: reduce)");
    private longFrames: number[] = [];
    private throttledUntil = 0;
    private timer: ReturnType<typeof setInterval>;
    private byHost = new Map<Element, string>();

    constructor(everyMs = 1000) {
        this.io = new IntersectionObserver((entries) => {
            for (const e of entries) {
                const id = this.byHost.get(e.target);
                const rec = id === undefined ? undefined : this.watched.get(id);
                if (rec) {
                    rec.visible = e.isIntersecting;
                }
            }
            this.check();
        });
        if (PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) {
            new PerformanceObserver((list) => {
                for (const e of list.getEntries() as (PerformanceEntry & { styleAndLayoutStart: number })[]) {
                    const styleLayout = e.startTime + e.duration - e.styleAndLayoutStart;
                    if (styleLayout > 30) {
                        this.longFrames.push(performance.now());
                    }
                }
                const now = performance.now();
                this.longFrames = this.longFrames.filter((t) => now - t < 5000);
                if (this.longFrames.length >= 3) {
                    this.throttledUntil = now + 10000;
                    this.longFrames = [];
                    this.check();
                }
            }).observe({ type: "long-animation-frame", buffered: false });
        }
        this.timer = setInterval(() => this.check(), everyMs);
    }

    watch(id: string, w: Watched): void {
        if (this.watched.has(id)) {
            return;
        }
        this.watched.set(id, { w, visible: true, report: { running: 0, heavy: 0, props: [], visible: true, paused: false } });
        this.byHost.set(w.host, id);
        this.io.observe(w.host);
    }

    unwatch(id: string): void {
        const rec = this.watched.get(id);
        if (rec) {
            this.io.unobserve(rec.w.host);
            this.byHost.delete(rec.w.host);
            this.watched.delete(id);
        }
    }

    /** (Tests: as if frames had gone long.) */
    throttle(ms = 10000): void {
        this.throttledUntil = performance.now() + ms;
        this.check();
    }

    check(): void {
        const throttled = performance.now() < this.throttledUntil;
        for (const rec of this.watched.values()) {
            const anims = rec.w.shadow.getAnimations();
            const heavy = anims.filter((a) => {
                const effect = a.effect as KeyframeEffect | null;
                if (!effect || effect.getTiming().iterations !== Infinity) {
                    return false;
                }
                return effect.getKeyframes().some((k) => Object.keys(k).some((x) => !COMPOSITED.has(x)));
            });
            const props = [
                ...new Set(
                    anims.flatMap((a) => ((a.effect as KeyframeEffect | null)?.getKeyframes() ?? []).flatMap((k) => Object.keys(k).filter((x) => !["offset", "easing", "composite", "computedOffset"].includes(x)))),
                ),
            ];
            // (Paused animations are still listed, as paused: the reason to pause stays visible.)
            const pause = this.reduced.matches ? anims.length > 0 : heavy.length > 0 && (!rec.visible || throttled);
            if (pause !== rec.report.paused) {
                rec.w.setPaused(pause);
            }
            rec.report = { running: anims.length, heavy: heavy.length, props, visible: rec.visible, paused: pause };
        }
    }

    reports(): Record<string, MotionReport> {
        return Object.fromEntries([...this.watched].map(([id, r]) => [id, r.report]));
    }

    dispose(): void {
        clearInterval(this.timer);
        this.io.disconnect();
    }
}
