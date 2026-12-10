// ============================================================================
// did-mcp — Argument validation messages
// ============================================================================
// Turns zod issues into one line that names every bad argument, e.g.
//   Invalid arguments for did_power_analysis: unknown argument 'target_power'
//   (allowed: event_study_id, target_powers, reference_period, deltatrue)

import type { z } from "zod";

type Issue = z.core.$ZodIssue;

function formatPath(path: readonly PropertyKey[]): string {
  return path
    .map((segment, index) => {
      if (typeof segment === "number") return `[${segment}]`;
      return index === 0 ? String(segment) : `.${String(segment)}`;
    })
    .join("");
}

function describeIssue(issue: Issue, allowed: readonly string[]): string {
  if (issue.code === "unrecognized_keys") {
    const names = issue.keys.map((key) => `'${key}'`).join(", ");
    const noun = issue.keys.length === 1 ? "argument" : "arguments";
    return `unknown ${noun} ${names} (allowed: ${allowed.join(", ")})`;
  }
  if (issue.path.length === 0) return `arguments: ${issue.message}`;
  const where = `argument '${formatPath(issue.path)}'`;
  if (issue.code === "invalid_type" && issue.message.endsWith("received undefined")) {
    return `${where} is required`;
  }
  return `${where}: ${issue.message}`;
}

export function formatValidationError(
  toolName: string,
  allowed: readonly string[],
  error: z.ZodError,
): string {
  const problems = error.issues.map((issue) => describeIssue(issue, allowed));
  return `Invalid arguments for ${toolName}: ${problems.join("; ")}`;
}
