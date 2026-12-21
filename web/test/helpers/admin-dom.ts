import { afterAll } from "bun:test";
import { Window } from "happy-dom";

export function installAdminDom(url: string) {
    const dom = new Window({ url });
    const globals = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries({
        window: dom,
        document: dom.document,
        navigator: dom.navigator,
        location: dom.location,
        localStorage: dom.localStorage,
        HTMLElement: dom.HTMLElement,
        HTMLAnchorElement: dom.HTMLAnchorElement,
        HTMLInputElement: dom.HTMLInputElement,
        HTMLTextAreaElement: dom.HTMLTextAreaElement,
        HTMLBodyElement: dom.HTMLBodyElement,
        HTMLHtmlElement: dom.HTMLHtmlElement,
        Element: dom.Element,
        Node: dom.Node,
        SVGElement: dom.SVGElement,
        ShadowRoot: dom.ShadowRoot,
        Event: dom.Event,
        MouseEvent: dom.MouseEvent,
        MutationObserver: dom.MutationObserver,
        ResizeObserver: dom.ResizeObserver,
        getComputedStyle: dom.getComputedStyle.bind(dom),
        requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
        cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
        matchMedia: dom.matchMedia.bind(dom),
        IS_REACT_ACT_ENVIRONMENT: true,
    })) {
        globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }

    afterAll(() => {
        dom.happyDOM.abort();
        for (const [key, descriptor] of globals) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    });
}
