// The configuration: ~/.config/buche/config.yaml (or under $XDG_CONFIG_HOME), over the defaults
// below. Made, if it doesn't exist, as a copy of the defaults commented out. What it holds, for
// now: the shell, the program a window starts with, and the key bindings (see DEFAULTS).
//
// The command a window runs: -c, else $BUCHE_SHELL, else the configuration's `shell` (installed
// from its GitHub releases if it names a repository: src/server/tools.ts). Read by the Electron
// main process (electron/main.ts) and the web server (src/server/web.ts).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { resolveKeys, type WindowConfig } from "./bindings.ts";
import { prependPath, resolveShellCommand } from "./tools.ts";

/** The default configuration (YAML, the comments included: the user's file starts as a copy). */
export const DEFAULTS = `\
# The shell: the program a window starts with (unless given with -c, or
# $BUCHE_SHELL). Either a command line, run as is: a program's name, found on
# $PATH (nothing is installed), or a path to an executable:
#
#   shell: cq
#   shell: ~/bin/myshell --flag
#
# or a GitHub repository whose releases carry archives (or bare binaries) for
# each platform, named after it (aarch64-apple-darwin, x86_64-unknown-linux-
# musl, linux-amd64...). The latest release in \`version\` (a semver range) is
# installed under ~/.local/share/buche/tools (or $XDG_DATA_HOME), once: then
# that one is used, without going online, until \`buche --update\` looks for a
# newer one. All the executables in it are put first on PATH, for the shell
# and everything it runs. \`command\` defaults to the repository's name;
# \`assets\` picks the release's archives to install, by the name before the
# platform (default: all of them). A \`shell\` of yours replaces this one as a
# whole. (A GITHUB_TOKEN or GH_TOKEN in the environment is used, for private
# repositories and the API's rate limit.)
shell:
  command: cq
  github: buche-term/coquille
  # (coquille 0.0.3 and before speak the old protocol.)
  version: ">=0.0.4"

# Key bindings: a list of rules, as VS Code's keybindings. Yours come after
# these; for a key, the last rule wins (so yours do).
#
#   - { key: KEY, action: ACTION, when: mode == NAME, args: { ... } }
#
# key:    a chord: modifiers and a key, joined with "+" (ctrl+shift+tab); or,
#         in a mode, a prefix and a key, separated by a space (i enter: I,
#         then Enter).
#           Modifiers: ctrl (control), alt (option), shift, meta (cmd, super),
#                      and mod (cmd on macOS, ctrl elsewhere).
#           Keys:      a letter or digit (a, 7), a punctuation key (, . / ; ' \`
#                      [ ] \\ - =), left, right, up, down, enter, tab, space,
#                      escape, backspace, f1...; key codes too (KeyQ, Comma).
#                      Keys with Shift are written unshifted: shift+, not <.
#           (Quote a key with , [ ] { } in it: key: "shift+,".)
# action: what it does (see below). \`-ACTION\` removes the rules before it for
#         that action (and that key, and that condition, if given): e.g.
#         - { key: mod+w, action: -closeTab }
#         With a plain name, it removes all of the action's rules; with args,
#         or an old directional name (insertLeft), only the matching ones:
#         -insert removes them all, -insertLeft only those to the left.
# when:   when it applies (none: always): in a mode, mode == NAME; or with the
#         focus in a component, component == NAME (see below).
# args:   the action's arguments, e.g.
#         - { key: i left, action: insert, args: { target: left, into: true },
#             when: mode == nav }
#
# A key without ctrl, alt or cmd (or a function key) needs a mode: elsewhere,
# it would take the key away from typing.
#
# The mode: setMode, with args { mode: NAME, hold: MODIFIER }, enters it for
# as long as the modifier (the key's only one) is held. In it, the layout is
# in navigation mode, and the modifier is left out of keys:
# { key: left, ..., when: mode == nav } is Alt+Left, or Left. One mode only.
#
# A component's keys: with \`when: component == NAME\`, the key is the
# component's while the focus is in something it draws (the innermost such
# component, if they nest): its action and args go to it, whatever name and
# arguments the component understands. It handles them (\`onAction\`), or they
# go to its program, as a message: {"action": ACTION, "args": {...}}. E.g.
#         - { key: ctrl+l, action: clear, when: component == cq:prompt }
#         - { key: mod+s, action: save, when: component == buche:editor }
# Elsewhere, the key does what it does otherwise. (A key without a modifier
# is fine here: it is taken from typing in that component only.)
#
# Actions:
#   leaveMode, focusPrompt, kill (the cell's process, without closing it),
#   rerun (run the cell's process again, from the start), toggleCellLimit
#   carreau's: nextTab, prevTab, unexpand, parent, root, child, closeTab,
#   closePane, forceCloseTab, renameTab, namePane, removePaneName,
#   toggleStick, group, collapse, float, toggleMaximize, maximize, restore,
#   mark, moveMarked, clear, undo, redo
# These take arguments (args):
#   insert   a new cell. target: tab (default: into the focused pane), left,
#            right, up, down (a new pane on that side), float (a new
#            window); into: true (with a direction: a new tab in the pane on
#            that side, or in a new pane there if there is none)
#   move     the focused tab. target: left, right, up, down; into: as insert's
#   focus, expand, swap
#            target: left, right, up, down
#   resize   the focused cell. axis: width, height; by: grow, shrink
#   sendTo   the tab or pane. target: a direction, or a pane's name
# The old names still work, and mean the same: insertInto, insertFloat,
# insert{Left,Right,Up,Down}, insertInto{Left,...}, focus{Left,...},
# expand{Left,...}, swap{Left,...}, move{Left,...}, moveInto{Left,...},
# grow/shrink{Width,Height}.
bindings:
  # ── Global ──────────────────────────────────────────────────────────────────
  # Navigation mode: Alt+Q, as long as Alt is held.
  - { key: alt+q, action: setMode, args: { mode: nav, hold: alt } }
  - { key: mod+p, action: focusPrompt }
  # A new tab (an empty group, showing what can go in it), in the focused pane.
  - { key: mod+t, action: insert }
  # (In Electron, the menu leaves Cmd+W to the page; in a browser, it's the
  # browser's.)
  - { key: mod+w, action: closeTab }
  - { key: ctrl+tab, action: nextTab }
  - { key: ctrl+shift+tab, action: prevTab }
  - { key: mod+right, action: nextTab }
  - { key: mod+left, action: prevTab }

  # ── Navigation mode ─────────────────────────────────────────────────────────
  - { key: escape, action: leaveMode, when: mode == nav }

  # Focus, and widen the focus to the containing cells.
  - { key: left,          action: focusLeft, when: mode == nav }
  - { key: right,         action: focusRight, when: mode == nav }
  - { key: up,            action: focusUp, when: mode == nav }
  - { key: down,          action: focusDown, when: mode == nav }
  - { key: shift+left,    action: expandLeft, when: mode == nav }
  - { key: shift+right,   action: expandRight, when: mode == nav }
  - { key: shift+up,      action: expandUp, when: mode == nav }
  - { key: shift+down,    action: expandDown, when: mode == nav }
  - { key: u,             action: unexpand, when: mode == nav }
  - { key: "/",           action: root, when: mode == nav }
  - { key: "shift+,",     action: parent, when: mode == nav }
  - { key: "shift+.",     action: child, when: mode == nav }

  # Tabs and panes.
  - { key: ",",           action: prevTab, when: mode == nav }
  - { key: ".",           action: nextTab, when: mode == nav }
  - { key: n,             action: renameTab, when: mode == nav }
  - { key: shift+n,       action: namePane, when: mode == nav }
  - { key: w,             action: closeTab, when: mode == nav }
  # Close without waiting for the cell to agree (one that refuses, or hangs):
  # its process is killed.
  - { key: shift+w,       action: forceCloseTab, when: mode == nav }
  - { key: m,             action: toggleMaximize, when: mode == nav }
  - { key: f,             action: float, when: mode == nav }
  - { key: g,             action: group, when: mode == nav }
  - { key: shift+g,       action: collapse, when: mode == nav }
  - { key: x,             action: mark, when: mode == nav }
  - { key: v,             action: moveMarked, when: mode == nav }
  - { key: l,             action: clear, when: mode == nav }

  # Sizes.
  - { key: "]",           action: growHeight, when: mode == nav }
  - { key: "shift+]",     action: growWidth, when: mode == nav }
  - { key: "[",           action: shrinkHeight, when: mode == nav }
  - { key: "shift+[",     action: shrinkWidth, when: mode == nav }

  # History.
  - { key: z,             action: undo, when: mode == nav }
  - { key: shift+z,       action: redo, when: mode == nav }

  # Buche's own: kill the cell's process without closing it; run it again, in
  # the same cell (ending it first, if it still runs); focus a prompt.
  - { key: k,             action: kill, when: mode == nav }
  - { key: r,             action: rerun, when: mode == nav }
  - { key: p,             action: focusPrompt, when: mode == nav }

  # Insert a new tab (what goes in it, you then pick): I, then Enter, in the
  # focused cell's pane; a direction, in the pane on that side; Shift+direction,
  # in a new pane on that side; F, in a new floating window.
  - { key: i enter,       action: insert, when: mode == nav }
  - { key: i f,           action: insertFloat, when: mode == nav }
  - { key: i left,        action: insertIntoLeft, when: mode == nav }
  - { key: i right,       action: insertIntoRight, when: mode == nav }
  - { key: i up,          action: insertIntoUp, when: mode == nav }
  - { key: i down,        action: insertIntoDown, when: mode == nav }
  - { key: i shift+left,  action: insertLeft, when: mode == nav }
  - { key: i shift+right, action: insertRight, when: mode == nav }
  - { key: i shift+up,    action: insertUp, when: mode == nav }
  - { key: i shift+down,  action: insertDown, when: mode == nav }

  # Swap the focused cell with its neighbour: S, then a direction.
  - { key: s left,        action: swapLeft, when: mode == nav }
  - { key: s right,       action: swapRight, when: mode == nav }
  - { key: s up,          action: swapUp, when: mode == nav }
  - { key: s down,        action: swapDown, when: mode == nav }

  # Move the focused tab: A, then a direction, into the tabs of the cell on that
  # side; or Shift+direction, beside the focused cell.
  - { key: a left,        action: moveIntoLeft, when: mode == nav }
  - { key: a right,       action: moveIntoRight, when: mode == nav }
  - { key: a up,          action: moveIntoUp, when: mode == nav }
  - { key: a down,        action: moveIntoDown, when: mode == nav }
  - { key: a shift+left,  action: moveLeft, when: mode == nav }
  - { key: a shift+right, action: moveRight, when: mode == nav }
  - { key: a shift+up,    action: moveUp, when: mode == nav }
  - { key: a shift+down,  action: moveDown, when: mode == nav }
`;

/** The configuration, as parsed from YAML. */
export interface BucheConfig {
    shell?: unknown;
    bindings?: unknown;
}

/**
 * The shell. `command` is run as a command line: a name on PATH, or a path to an executable (`~/`
 * is the home directory). With `github`, the executables of the repository's latest release in
 * `version` (a semver range) for this platform are installed (see tools.ts) in a directory put
 * first on PATH; `command` then defaults to the repository's name. `assets`: the names of the
 * release's archives to install (their part before the platform, e.g. "coquille" for
 * coquille-aarch64-apple-darwin.tar.xz); default: all of them.
 */
export interface ShellConfig {
    command: string;
    github?: string;
    version?: string;
    assets?: string[];
}

/** Where the user's configuration is. */
export function userConfigPath(): string {
    const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
    return join(base, "buche", "config.yaml");
}

const USER_HEADER = `\
# Your buche configuration: it goes over the defaults, which are below,
# commented out, for reference. Your bindings come after them: for a key, the
# last binding wins, so yours do. Uncomment \`bindings:\` and add yours under
# it; \`action: -NAME\` removes the defaults' bindings for that action (e.g.
# \`- { key: mod+w, action: -closeTab }\`).
#
`;

/** The user's configuration file, made (the defaults, commented out) if it was missing. */
export function ensureUserConfig(log: (m: string) => void = defaultLog): string {
    const path = userConfigPath();
    if (!existsSync(path)) {
        mkdirSync(dirname(path), { recursive: true });
        const lines = DEFAULTS.split("\n").map((line) => (/^\s*(#|$)/.test(line) ? line : `# ${line}`));
        writeFileSync(path, USER_HEADER + lines.join("\n"));
        log(`created ${path} (the defaults, commented out)`);
    }
    return path;
}

function parseConfig(text: string): BucheConfig {
    const parsed = parseYaml(text) as unknown;
    if (parsed === null || parsed === undefined) return {};
    if (typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("expected a table at the top level");
    return parsed as BucheConfig;
}

/** The user's configuration (made if missing) and the defaults. If it can't be read: the defaults
 *  only, with a warning. */
export function loadConfig(log: (m: string) => void = defaultLog): { user: BucheConfig; defaults: BucheConfig } {
    const defaults = parseConfig(DEFAULTS);
    let path = userConfigPath();
    try {
        path = ensureUserConfig(log);
        return { user: parseConfig(readFileSync(path, "utf8")), defaults };
    } catch (e) {
        log(`${path}: ${(e as Error).message} (using the default configuration)`);
        return { user: {}, defaults };
    }
}

/**
 * Resolve configs' shell: the last layer that has one wins, as a whole (a user's `shell` is not
 * merged with the defaults'). `shell: CMD` is short for `shell: { command: CMD }`. What is wrong is
 * reported in `errors`, and the layer is skipped.
 */
export function resolveShell(layers: (BucheConfig | null | undefined)[]): { shell: ShellConfig | null; errors: string[] } {
    const errors: string[] = [];
    let shell: ShellConfig | null = null;
    layers.forEach((config, layer) => {
        const raw = config?.shell;
        if (raw === undefined || raw === null) return;
        const where = `shell${layer < layers.length - 1 ? " (in the defaults)" : ""}`;
        const fail = (message: string) => errors.push(`${where}: ${message}`);
        if (typeof raw === "string") {
            if (raw.trim()) shell = { command: raw };
            else fail("empty command");
            return;
        }
        if (typeof raw !== "object" || Array.isArray(raw)) {
            fail("expected a command, or { command, github, version, assets }");
            return;
        }
        const { command, github, version, assets, ...rest } = raw as Record<string, unknown>;
        const unknown = Object.keys(rest);
        if (unknown.length) {
            fail(`unknown field(s): ${unknown.join(", ")}`);
            return;
        }
        if (command !== undefined && (typeof command !== "string" || !command.trim())) {
            fail("`command` must be a non-empty string");
            return;
        }
        if (github !== undefined && (typeof github !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(github))) {
            fail("`github` must be OWNER/REPO");
            return;
        }
        if (version !== undefined && (typeof version !== "string" || github === undefined)) {
            fail("`version` must be a string, and goes with `github`");
            return;
        }
        if (assets !== undefined && (github === undefined || !Array.isArray(assets) || !assets.every((a) => typeof a === "string"))) {
            fail("`assets` must be a list of names, and goes with `github`");
            return;
        }
        const cmd = (command as string | undefined) ?? (typeof github === "string" ? github.split("/")[1] : undefined);
        if (!cmd) {
            fail("needs a `command` (or a `github` repository)");
            return;
        }
        shell = {
            command: cmd,
            ...(github !== undefined && { github: github as string }),
            ...(version !== undefined && { version: version as string }),
            ...(assets !== undefined && { assets: assets as string[] }),
        };
    });
    return { shell, errors };
}

function defaultLog(m: string): void {
    try {
        process.stderr.write(`buche: ${m}\n`);
    } catch {}
}

/**
 * The command a window runs: `command` (-c), else $BUCHE_SHELL, else the configuration's shell,
 * its release installed if need be (`update`: look for a newer one) and its executables put first
 * on process.env.PATH, for the shell and the session servers started from here. If it can't be
 * installed (offline, no release in the range...) and none is, the command is run as is: it may be
 * on PATH.
 */
export async function shellCommand(opts: { command?: string; update?: boolean; log?: (m: string) => void } = {}): Promise<string> {
    const log = opts.log ?? defaultLog;
    if (opts.command) return opts.command;
    if (process.env.BUCHE_SHELL) return process.env.BUCHE_SHELL;
    const { user, defaults } = loadConfig(log);
    const { shell, errors } = resolveShell([defaults, user]);
    for (const error of errors) log(`${userConfigPath()}: ${error}`);
    if (!shell) return "cq";
    try {
        const resolved = await resolveShellCommand(shell, { update: !!opts.update, log });
        if (resolved.binDir) prependPath(resolved.binDir);
        return resolved.command;
    } catch (e) {
        log(`shell: ${shell.github}: ${(e as Error).message} (running \`${shell.command}\` from PATH)`);
        return shell.command.replace(/^~(?=$|\/)/, homedir());
    }
}

/** What a new window is told of the configuration (read again for each: edits apply to the next
 *  window): its keys, and what's wrong in them (also said on stderr). */
export function windowConfig(log: (m: string) => void = defaultLog): WindowConfig {
    const { user, defaults } = loadConfig(log);
    const config = resolveKeys([defaults, user]);
    config.errors = config.errors.map((e) => `${userConfigPath()}: ${e}`);
    for (const error of config.errors) log(error);
    return config;
}
