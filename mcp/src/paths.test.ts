// ============================================================================
// Locating package.json and bridge.R from src/, dist/ and bundle/
// ============================================================================

import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BRIDGE_SCRIPT_ENV, defaultBridgeScript, locateBridgeScript } from "./engine/bridgePath.js";
import { SERVER_NAME, readServerVersion } from "./version.js";

const MCP_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const PACKAGE_VERSION = (JSON.parse(readFileSync(join(MCP_DIR, "package.json"), "utf-8")) as { version: string }).version;
const BRIDGE = join(MCP_DIR, "r", "bridge.R");

describe("server version", () => {
  it("is the mcp/package.json version, in step with the plugin, skill and citation", () => {
    const repo = dirname(MCP_DIR);
    const read = (...parts: string[]) => readFileSync(join(repo, ...parts), "utf-8");
    const plugin = (JSON.parse(read(".claude-plugin", "plugin.json")) as { version: string }).version;
    const skill = /^\s*version:\s*"([^"]+)"/m.exec(read("skill", "SKILL.md"))?.[1];
    const citation = /^version:\s*(\S+)/m.exec(read("CITATION.cff"))?.[1];
    expect(PACKAGE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect({ plugin, skill, citation }).toEqual({
      plugin: PACKAGE_VERSION, skill: PACKAGE_VERSION, citation: PACKAGE_VERSION,
    });
    expect(readServerVersion()).toBe(PACKAGE_VERSION);
    expect(SERVER_NAME).toBe("did-mcp");
  });

  it.each(["dist", "bundle", join("dist", "engine")])("is found from mcp/%s", (sub) => {
    expect(readServerVersion(join(MCP_DIR, sub))).toBe(PACKAGE_VERSION);
  });

  it("fails clearly outside the mcp/ layout", () => {
    expect(() => readServerVersion(tmpdir())).toThrow("Cannot find the did-mcp package.json");
  });
});

describe("bridge script", () => {
  it.each(["src", "dist", "bundle", join("dist", "engine")])("is found from mcp/%s", (sub) => {
    expect(locateBridgeScript(join(MCP_DIR, sub))).toBe(BRIDGE);
  });

  it("honours a valid override and rejects a missing one", () => {
    expect(defaultBridgeScript({ [BRIDGE_SCRIPT_ENV]: BRIDGE })).toBe(BRIDGE);
    expect(() => defaultBridgeScript({ [BRIDGE_SCRIPT_ENV]: "/nope/bridge.R" })).toThrow(
      `${BRIDGE_SCRIPT_ENV} points to a missing file: /nope/bridge.R`,
    );
  });

  it("fails clearly when bridge.R is not above the start directory", () => {
    expect(() => locateBridgeScript(tmpdir())).toThrow(`Set ${BRIDGE_SCRIPT_ENV}`);
  });
});
