import assert from "node:assert/strict";
import { test } from "node:test";
import { wordStart } from "../src/components/shell/index.ts";

test("prompt: Ctrl+W deletes back to where the word before the caret starts (its spaces, then its run)", () => {
    const del = (t: string, at = t.length) => t.slice(0, wordStart(t, at)) + t.slice(at);
    assert.equal(del("git commit"), "git ");
    assert.equal(del("git commit  "), "git ");
    assert.equal(del("cd ~/foo/bar"), "cd ~/foo/");
    assert.equal(del("cd ~/foo/"), "cd ~/foo");
    assert.equal(del("echo héllo_2"), "echo ");
    assert.equal(del("ls -la"), "ls -");
    assert.equal(del("word"), "");
    assert.equal(del(""), "");
    assert.equal(del("   "), "");
    // (From the caret, what's after it kept.)
    assert.equal(del("git commit -m", 10), "git  -m");
});
