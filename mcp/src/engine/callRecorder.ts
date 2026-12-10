// ============================================================================
// did-mcp — Replay log: records every successful R call a tool makes
// ============================================================================
// Wraps the RCaller the tools receive, so one choke point sees every call. A
// call is logged only when R answered without an error; maintenance and
// read-only methods are skipped. Params are snapshotted exactly as sent, and
// the files a call reads (the panel CSV) are hashed before the call starts so
// the checksum describes what R read. The did_export_replay tool turns the log
// into a standalone R script (see src/replay/).

import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import type { InputFile, RpcMethod } from "../types.js";
import { appendRecordedCall, type SessionStore } from "./session.js";
import type { CallOptions, PoolResponse, RCaller } from "./workerPool.js";

/** Methods that manage workers or only read state: nothing to replay. */
export const NON_REPLAYED_METHODS: readonly RpcMethod[] = ["ping", "restore", "list_objects", "drop_object"];

/** Request parameters that name an input file, per method. */
const INPUT_FILE_PARAMS: Readonly<Partial<Record<RpcMethod, readonly string[]>>> = {
  load_panel: ["path"],
};

export type DescribeInputs = (
  method: RpcMethod,
  params: Readonly<Record<string, unknown>>,
) => Promise<readonly InputFile[]>;

export type RecorderOptions = {
  /** Test seam; defaults to hashing the files named in INPUT_FILE_PARAMS. */
  readonly describeInputs?: DescribeInputs;
};

function sha256OfFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("error", reject)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

async function describeFile(param: string, path: string): Promise<InputFile> {
  const [info, sha256] = await Promise.all([stat(path), sha256OfFile(path)]);
  return { param, path, sizeBytes: info.size, sha256 };
}

/** Size and SHA-256 of every input file the call names; rejects if one is unreadable. */
export const describeInputFiles: DescribeInputs = async (method, params) => {
  const names = INPUT_FILE_PARAMS[method] ?? [];
  const files = names.flatMap((param) => {
    const value = params[param];
    return typeof value === "string" && value.length > 0 ? [describeFile(param, value)] : [];
  });
  return Promise.all(files);
};

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type InputOutcome = { readonly inputs: readonly InputFile[]; readonly inputError?: string };

async function settleInputs(pending: Promise<readonly InputFile[]>): Promise<InputOutcome> {
  try {
    return { inputs: await pending };
  } catch (error) {
    return { inputs: [], inputError: errorMessage(error) };
  }
}

/**
 * An RCaller that logs each successful, replayable call to the session store
 * and otherwise behaves exactly like `inner`.
 */
export function recordCalls(
  store: SessionStore,
  inner: RCaller,
  options: RecorderOptions = {},
): RCaller {
  const describeInputs = options.describeInputs ?? describeInputFiles;
  return {
    getStatus: () => inner.getStatus(),
    async call(method, params, callOptions?: CallOptions): Promise<PoolResponse> {
      if (NON_REPLAYED_METHODS.includes(method)) return inner.call(method, params, callOptions);
      const sent: Readonly<Record<string, unknown>> = structuredClone(params);
      // Started before the call so the hash describes the file R reads.
      const pendingInputs = settleInputs(describeInputs(method, sent));
      const response = await inner.call(method, params, callOptions);
      const outcome = await pendingInputs;
      if (!response.error) {
        appendRecordedCall(store, {
          tool: callOptions?.createdBy ?? method,
          method,
          params: sent,
          handlesCreated: (response.objectsCreated ?? []).map((created) => created.id),
          result: response.result,
          ...outcome,
        });
      }
      return response;
    },
  };
}
