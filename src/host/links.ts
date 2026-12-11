// Links in what components draw: a click on one never navigates buche's window. An http(s)
// link is announced instead, as a `buche-open` event (bubbling, composed: out of the shadow
// roots), from the link: `detail: {url, background}`, background for a middle click or a
// Mod+click (Cmd on macOS, Ctrl elsewhere). The page opens it (a webpage tab, by the cell the
// link is in: src/page/main.ts); without a page to, nothing happens. Other links (mailto:,
// relative...) do nothing.

export interface OpenDetail {
    url: string;
    background: boolean;
}

/** The URL an `href` opens, if it's the web's (http, https). */
export function webUrl(href: string | null | undefined): string | null {
    if (!href) return null;
    try {
        const u = new URL(href);
        return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
    } catch {
        return null;
    }
}

/** Ask the page to open `url`, from `from` (the cell it's in decides where). */
export function announceOpen(from: Element, url: string, background: boolean): void {
    from.dispatchEvent(new CustomEvent<OpenDetail>("buche-open", { detail: { url, background }, bubbles: true, composed: true }));
}

/** Links under `container` (in shadow roots too) announced, not followed. */
export function catchLinks(container: HTMLElement): void {
    const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
    const onClick = (e: MouseEvent) => {
        if (e.type === "auxclick" && e.button !== 1) return;
        const a = e.composedPath().find((n): n is HTMLAnchorElement | SVGAElement => n instanceof Element && n.localName === "a" && n.hasAttribute("href"));
        if (!a) return;
        e.preventDefault();
        const url = webUrl(a.getAttribute("href"));
        if (url) announceOpen(a, url, e.button === 1 || (isMac ? e.metaKey : e.ctrlKey));
    };
    container.addEventListener("click", onClick, true);
    container.addEventListener("auxclick", onClick, true);
    // (A middle press would start the browser's autoscroll over a link.)
    container.addEventListener("mousedown", (e) => {
        if (e.button === 1 && e.composedPath().some((n) => n instanceof Element && n.localName === "a" && n.hasAttribute("href"))) e.preventDefault();
    }, true);
}
