// The page's native components (trusted: they use the DOM), by kind. Confined components draw
// them as `{t: "buche-native", p: {kind, data}}` (see src/host/dom.ts).

import type { NativeFactory } from "../host/dom.ts";
import { editor } from "./editor.ts";
import { frame } from "./frame.ts";
import { webpage } from "./webpage.ts";

export const NATIVES: Record<string, NativeFactory> = { editor, frame, webpage };
