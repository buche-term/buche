// The configuration: ~/.config/buche/config.yaml (or under $XDG_CONFIG_HOME), over the defaults
// below. Made, if it doesn't exist, as a copy of the defaults commented out. What it holds, for
// now: the shell, the program a window starts with (see DEFAULTS).
//
// The command a window runs: -c, else $BUCHE_SHELL, else the configuration's `shell` (installed
// from its GitHub releases if it names a repository: src/server/tools.ts). Read by the Electron
// main process (electron/main.ts) and the web server (src/server/web.ts).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parse as parseYaml } from "yaml";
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
`;

/** The configuration, as parsed from YAML. */
export interface BucheConfig {
    shell?: unknown;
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
# commented out, for reference.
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
