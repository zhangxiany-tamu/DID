// ============================================================================
// did-mcp — environment.json and replay.json contents
// ============================================================================

import type { InputManifestEntry } from "./spec.js";

export const REPLAY_MARKER_FILE = "replay.json";

export type PackageRecord = {
  readonly name: string;
  readonly version: string;
  readonly remote_sha: string | null;
  /** True when the package was loaded in the worker when the replay was exported. */
  readonly loaded: boolean;
};

export type ReplayEnvironment = {
  readonly did_mcp_version: string;
  readonly r_version: string;
  readonly platform: string;
  readonly jsonlite_version: string;
  readonly packages: readonly PackageRecord[];
};

type JsonObject = Readonly<Record<string, unknown>>;

function asObject(value: unknown): JsonObject {
  return typeof value === "object" && value !== null ? (value as JsonObject) : {};
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function toPackageRecord(entry: unknown): readonly PackageRecord[] {
  const pkg = asObject(entry);
  const name = str(pkg.name);
  const version = str(pkg.version);
  if (pkg.installed !== true || !name || !version) return [];
  return [{
    name,
    version,
    remote_sha: typeof pkg.remoteSha === "string" ? pkg.remoteSha : null,
    loaded: typeof pkg.loadedVersion === "string",
  }];
}

/**
 * Versions from a `ping` result. Only name, version and GitHub commit are
 * kept: library locations are local paths and stay out of the bundle.
 */
export function buildEnvironment(pingResult: unknown, didMcpVersion: string): ReplayEnvironment {
  const ping = asObject(pingResult);
  const provenance = asObject(ping.package_provenance);
  const packages = Array.isArray(provenance.packages) ? provenance.packages : [];
  return {
    did_mcp_version: didMcpVersion,
    r_version: str(ping.r_version, "unknown"),
    platform: str(ping.r_platform, "unknown"),
    jsonlite_version: str(ping.jsonlite_version, "unknown"),
    packages: packages.flatMap(toPackageRecord),
  };
}

export type ReplayMarker = {
  readonly kind: "did-mcp-replay";
  readonly did_mcp_version: string;
  readonly steps: number;
  readonly include_data: boolean;
  readonly inputs: readonly InputManifestEntry[];
  /** The R sources the export copied (R/<name>.R): an overwrite removes only these from R/. */
  readonly r_files: readonly string[];
};
