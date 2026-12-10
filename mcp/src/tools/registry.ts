// ============================================================================
// did-mcp — Tool registry
// ============================================================================
// One entry per tool: name, description, strict zod input schema, handler,
// time budget and MCP annotations. The registry serves tools/list (JSON
// Schema generated from zod) and tools/call (validation, then the handler).
// Every failure comes back in the standard envelope: content[0] is a text
// block holding a JSON string, and isError is set.

import { z } from "zod";
import {
  DEFAULT_TOOL_TIMEOUT_MS,
  GLOBAL_TIMEOUT_ENV,
  type Env,
  resolveToolTimeout,
  toolTimeoutEnvName,
} from "../config.js";
import { RCallTimeoutError } from "../engine/RWorker.js";
import type { SessionStore } from "../engine/session.js";
import type { RCaller } from "../engine/workerPool.js";
import { type DidToolResult, errorResult } from "../types.js";
import { type ToolContext, ToolInputError } from "./common.js";
import { formatValidationError } from "./validation.js";

const MS_PER_SECOND = 1000;

export type ToolAnnotations = {
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
};

/** Reads session state; changes nothing. */
export const READ_ONLY: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
/** Adds handles and files to the session; never removes anything. */
export const ADDITIVE: ToolAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
};

type StrictObject = z.ZodObject<z.core.$ZodShape, z.core.$strict>;

type ToolSpec<S extends StrictObject> = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: S;
  readonly timeoutMs?: number;
  readonly annotations: ToolAnnotations;
  readonly handler: (input: z.output<S>, ctx: ToolContext) => Promise<DidToolResult>;
};

export type ToolDefinition = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: StrictObject;
  /** Default time budget; env variables may override it (see config.ts). */
  readonly timeoutMs: number;
  readonly annotations: ToolAnnotations;
  /** Receives input that already passed `inputSchema`. */
  readonly handler: (input: unknown, ctx: ToolContext) => Promise<DidToolResult>;
};

export function defineTool<S extends StrictObject>(spec: ToolSpec<S>): ToolDefinition {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
    timeoutMs: spec.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
    annotations: spec.annotations,
    handler: (input, ctx) => spec.handler(input as z.output<S>, ctx),
  };
}

export type ListedTool = {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: { type: "object"; [key: string]: unknown };
  readonly annotations: ToolAnnotations;
};

export type ToolDeps = {
  readonly store: SessionStore;
  readonly pool: RCaller;
};

export type ToolRegistry = {
  readonly names: readonly string[];
  list(): readonly ListedTool[];
  /** Effective time budget in ms (after env overrides). */
  timeoutFor(name: string): number | undefined;
  call(name: string, args: unknown, deps: ToolDeps): Promise<DidToolResult>;
};

function toListedTool(tool: ToolDefinition): ListedTool {
  const inputSchema = z.toJSONSchema(tool.inputSchema, { target: "draft-7", io: "input" });
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: inputSchema as ListedTool["inputSchema"],
    annotations: tool.annotations,
  };
}

// LLM clients often send null for an omitted optional argument; a top-level
// null is treated as "not provided" before strict validation.
function withoutNullArguments(args: unknown): unknown {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) return args;
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null));
}

function failureResult(name: string, timeoutMs: number, error: unknown): DidToolResult {
  if (error instanceof ToolInputError) return errorResult(error.message);
  if (error instanceof RCallTimeoutError) {
    const seconds = Math.round(timeoutMs / MS_PER_SECOND);
    return errorResult(
      `${name} timed out after ${seconds} s. The R worker was restarted; handles created ` +
        `before this call are restored. Raise the limit with ${toolTimeoutEnvName(name)} ` +
        `or ${GLOBAL_TIMEOUT_ENV} (milliseconds).`,
      { timeout_ms: timeoutMs },
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return errorResult(`${name} failed: ${message}`);
}

/** Builds the registry; throws on duplicate names or invalid timeout env vars. */
export function createToolRegistry(tools: readonly ToolDefinition[], env: Env): ToolRegistry {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  if (byName.size !== tools.length) throw new Error("Duplicate tool names in registry");
  const timeouts = new Map(
    tools.map((tool) => [tool.name, resolveToolTimeout(tool.name, tool.timeoutMs, env)]),
  );
  const listed = tools.map(toListedTool);
  const names = tools.map((tool) => tool.name);

  async function call(name: string, args: unknown, deps: ToolDeps): Promise<DidToolResult> {
    const tool = byName.get(name);
    const timeoutMs = timeouts.get(name);
    if (!tool || timeoutMs === undefined) {
      return errorResult(`Unknown tool: ${name}`, { available_tools: names });
    }
    const parsed = tool.inputSchema.safeParse(withoutNullArguments(args));
    if (!parsed.success) {
      const allowed = Object.keys(tool.inputSchema.shape);
      return errorResult(formatValidationError(name, allowed, parsed.error), {
        invalid_arguments: true,
      });
    }
    try {
      return await tool.handler(parsed.data, { toolName: name, timeoutMs, ...deps });
    } catch (error) {
      return failureResult(name, timeoutMs, error);
    }
  }

  return {
    names,
    list: () => listed,
    timeoutFor: (name) => timeouts.get(name),
    call,
  };
}
