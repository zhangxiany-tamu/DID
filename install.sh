#!/usr/bin/env bash
# DID installer for Claude Code.
#
# 1. Links skill/ into ~/.claude/skills/did-analysis.
# 2. Links workflow/did-pipeline.js into ~/.claude/workflows/ (and removes this
#    repo's link from before the rename, ~/.claude/workflows/did-analysis.ts).
# 3. Optionally builds the did-mcp server (npm ci && npm run build) and registers it
#    with `claude mcp add --scope user`, which writes ~/.claude.json.
#
# Run ./install.sh --help for options. Without a terminal and without --yes, step 3
# is skipped and the commands to finish by hand are printed. ./install.sh --check
# reports what is installed and what is missing, and writes nothing (with the claude
# CLI on PATH, its `claude mcp get did-mcp` starts did-mcp once for a health check).
#
# ## Contents
# - [Configuration](#configuration)
# - [Helpers](#helpers)
# - [Links](#links)
# - [did-mcp server](#did-mcp-server)
# - [Check](#check)
# - [Main](#main)

set -euo pipefail

# ## Configuration
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL_SOURCE="${REPO_DIR}/skill"
SKILL_TARGET="${HOME}/.claude/skills/did-analysis"
WORKFLOW_SOURCE="${REPO_DIR}/workflow/did-pipeline.js"
WORKFLOW_TARGET="${HOME}/.claude/workflows/did-pipeline.js"
# The workflow was called did-analysis before 2.1.0, the same name as the skill.
LEGACY_WORKFLOW_TARGET="${HOME}/.claude/workflows/did-analysis.ts"
MCP_DIR="${REPO_DIR}/mcp"
MCP_ENTRY="${MCP_DIR}/dist/index.js"
MCP_NAME="did-mcp"
# Used only when mcp/package.json has no readable engines.node field.
FALLBACK_MIN_NODE_MAJOR=22

ASSUME_YES=0
CHECK_ONLY=0
SKIP_MCP=0
REGISTER=1
R_PATH_ARG=""
R_BIN=""
EXIT_STATUS=0

# ## Helpers
usage() {
  cat <<'EOF'
Usage: ./install.sh [options]

Links the did-analysis skill and the did-pipeline workflow into ~/.claude, and
optionally builds the did-mcp server and registers it with Claude Code (user scope).

Options:
  -y, --yes          Don't prompt: build did-mcp and register it.
      --check        Report what is installed and what is missing; write nothing.
      --no-mcp       Only link the skill and workflow.
      --no-register  Build did-mcp but print the `claude mcp add` command
                     instead of running it.
      --r-path PATH  Rscript for did-mcp (default: $R_PATH, then Rscript on PATH).
  -h, --help         Show this help.

Without a terminal and without --yes, the did-mcp build is skipped.
EOF
}

die() {
  echo "Error: $*" >&2
  exit 1
}

# Print a command so that it can be pasted into a shell (paths may contain spaces).
print_command() {
  local quoted=() arg
  for arg in "$@"; do
    quoted+=("$(printf '%q' "${arg}")")
  done
  echo "  ${quoted[*]}"
}

parse_args() {
  while [[ $# -gt 0 ]]; do
    case "$1" in
      -y|--yes) ASSUME_YES=1 ;;
      --check) CHECK_ONLY=1 ;;
      --no-mcp) SKIP_MCP=1 ;;
      --no-register) REGISTER=0 ;;
      --r-path)
        [[ $# -ge 2 && -n "$2" ]] || { echo "Error: --r-path needs a value" >&2; exit 2; }
        R_PATH_ARG="$2"
        shift
        ;;
      --r-path=*) R_PATH_ARG="${1#--r-path=}" ;;
      -h|--help) usage; exit 0 ;;
      *) echo "Error: unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
    shift
  done
}

# ## Links
# Symlink $1 to $2 (idempotent). Never replaces a real file or directory.
link_into() {
  local source="$1" target="$2" label="$3"
  if [[ ! -e "${source}" ]]; then
    echo "Skipping ${label}: ${source} not found."
    return 0
  fi
  mkdir -p "$(dirname "${target}")"
  if [[ -e "${target}" && ! -L "${target}" ]]; then
    echo "Warning: ${target} exists and is not a symlink; leaving it in place."
    echo "  To link the ${label} instead, remove it and rerun this script:"
    print_command rm -rf "${target}"
    return 0
  fi
  ln -sfn "${source}" "${target}"
  echo "Linked ${label}: ${target} -> ${source}"
}

# Remove a link this repo created under an old name; leave anything else alone.
remove_legacy_link() {
  local target="$1"
  if [[ -L "${target}" && "$(readlink "${target}")" == "${REPO_DIR}/"* ]]; then
    rm "${target}"
    echo "Removed the old link: ${target}"
  fi
}

# ## did-mcp server
# Return 0 when the did-mcp server should be built and registered.
want_mcp() {
  [[ "${ASSUME_YES}" -eq 1 ]] && return 0
  if [[ -t 0 ]]; then
    local reply=""
    read -r -p "Build the did-mcp server and register it with Claude Code? [y/N] " reply || reply=""
    [[ "${reply}" =~ ^[Yy]([Ee][Ss])?$ ]]
    return
  fi
  echo "No terminal for prompts: skipping the did-mcp build. Rerun with --yes to build and register it."
  return 1
}

# The oldest Node.js major version did-mcp supports (mcp/package.json engines.node).
min_node_major() {
  local major
  major="$(node -p 'String(((require(process.argv[1]).engines || {}).node) || "").match(/\d+/)?.[0] ?? ""' \
    "${MCP_DIR}/package.json" 2>/dev/null || true)"
  echo "${major:-${FALLBACK_MIN_NODE_MAJOR}}"
}

check_node() {
  local min_major node_major
  command -v node >/dev/null 2>&1 \
    || die "Node.js not found. Install Node.js ${FALLBACK_MIN_NODE_MAJOR} or newer, or rerun with --no-mcp."
  command -v npm >/dev/null 2>&1 || die "npm not found. Install npm (it ships with Node.js), or rerun with --no-mcp."
  min_major="$(min_node_major)"
  node_major="$(node -p 'process.versions.node.split(".")[0]')"
  if (( node_major < min_major )); then
    die "Node.js ${node_major} is too old; did-mcp needs Node.js ${min_major} or newer. With nvm, run 'nvm install ${min_major} && nvm use ${min_major}' in your shell, then rerun."
  fi
}

build_mcp() {
  echo "Building did-mcp (npm ci && npm run build) in ${MCP_DIR} ..."
  (cd "${MCP_DIR}" && npm ci && npm run build)
  [[ -f "${MCP_ENTRY}" ]] || die "Build finished but ${MCP_ENTRY} is missing."
}

# Set R_BIN for R_PATH: --r-path, then $R_PATH, then Rscript on PATH. An explicit
# path that does not resolve is an error; a missing Rscript on PATH leaves R_BIN empty.
resolve_r_path() {
  local requested="${R_PATH_ARG:-${R_PATH:-}}"
  if [[ -n "${requested}" ]]; then
    R_BIN="$(command -v "${requested}" 2>/dev/null || true)"
    [[ -n "${R_BIN}" ]] || die "Rscript not found at '${requested}' (from --r-path or \$R_PATH)."
    return 0
  fi
  R_BIN="$(command -v Rscript 2>/dev/null || true)"
}

register_mcp() {
  local node_bin replaced=0
  node_bin="$(command -v node)"
  if [[ -z "${R_BIN}" ]]; then
    echo "Warning: Rscript not found, so did-mcp was not registered. Install R 4.x, then run:" >&2
    print_command claude mcp add "${MCP_NAME}" --scope user -e "R_PATH=/path/to/Rscript" -- "${node_bin}" "${MCP_ENTRY}" >&2
    EXIT_STATUS=1
    return 0
  fi
  local cmd=(claude mcp add "${MCP_NAME}" --scope user -e "R_PATH=${R_BIN}" -- "${node_bin}" "${MCP_ENTRY}")
  if [[ "${REGISTER}" -eq 0 ]] || ! command -v claude >/dev/null 2>&1; then
    [[ "${REGISTER}" -eq 0 ]] || echo "The claude CLI is not on PATH."
    echo "Register did-mcp with Claude Code (writes ~/.claude.json):"
    print_command "${cmd[@]}"
    return 0
  fi
  # Re-registering keeps the entry pointed at this checkout if the repo moved.
  if claude mcp remove "${MCP_NAME}" --scope user >/dev/null 2>&1; then
    replaced=1
  fi
  if "${cmd[@]}"; then
    [[ "${replaced}" -eq 0 ]] || echo "Replaced the previous user-scope ${MCP_NAME} entry."
    echo "Registered ${MCP_NAME} (user scope). Check it with: claude mcp get ${MCP_NAME}"
  else
    echo "Warning: 'claude mcp add' failed. Run it yourself:" >&2
    print_command "${cmd[@]}" >&2
    EXIT_STATUS=1
  fi
}

print_manual_mcp_steps() {
  echo "To add the did-mcp server later, run ./install.sh --yes, or by hand:"
  print_command cd "${MCP_DIR}"
  echo "  npm ci && npm run build"
  print_command claude mcp add "${MCP_NAME}" --scope user -e 'R_PATH=/path/to/Rscript' -- node "${MCP_ENTRY}"
}

# ## Check
CHECK_STATUS=0
report() { printf '%-10s %s\n' "[$1]" "$2"; }
missing() { report MISSING "$1"; [[ -z "${2:-}" ]] || echo "           fix: $2"; CHECK_STATUS=1; }

check_node_version() {
  local min_major node_major
  if ! command -v node >/dev/null 2>&1; then
    missing "Node.js (did-mcp needs ${FALLBACK_MIN_NODE_MAJOR} or newer)" "install Node.js from https://nodejs.org"
    return 0
  fi
  min_major="$(min_node_major)"
  node_major="$(node -p 'process.versions.node.split(".")[0]')"
  if (( node_major >= min_major )); then
    report OK "Node.js $(node --version)"
  else
    missing "Node.js $(node --version) is too old; did-mcp needs ${min_major} or newer" "nvm install ${min_major}"
  fi
}

# R packages, from the installer's dry run: "Required: 12 / 13 available".
check_r_packages() {
  local plan summary last available total reason
  if ! plan="$("${R_BIN}" "${MCP_DIR}/r/install_packages.R" --dry-run --required-only 2>&1)"; then
    reason="$(grep -m1 '^Error' <<<"${plan}" || true)"
    missing "R packages: the installer could not run (${reason:-${plan##*$'\n'}})" \
      "$(printf '%q ' "${R_BIN}" "${MCP_DIR}/r/install_packages.R" --required-only)"
    return 0
  fi
  summary="$(sed -n 's/^Required: \([0-9]*\) \/ \([0-9]*\) available$/\1 \2/p' <<<"${plan}" | head -n 1)"
  if [[ -z "${summary}" ]]; then
    last="${plan##*$'\n'}"
    missing "R packages: the installer's dry run printed no summary (${last:-no output})" \
      "$(printf '%q ' "${R_BIN}" "${MCP_DIR}/r/install_packages.R" --dry-run --required-only)"
    return 0
  fi
  read -r available total <<<"${summary}" || true
  if [[ -n "${total:-}" && "${available}" == "${total}" ]]; then
    report OK "R packages: all ${total} required packages are installed"
  else
    missing "R packages: ${available:-?} of ${total:-?} required packages are installed; missing: $(
      sed -n 's/^\[PLAN\] *\([^ ]*\).*/\1/p' <<<"${plan}" | paste -sd ' ' -)" \
      "$(printf '%q ' "${R_BIN}" "${MCP_DIR}/r/install_packages.R" --required-only)"
  fi
}

check_setup() {
  echo "Checking the DID setup (nothing is written) ..."
  check_node_version
  R_BIN="$(command -v "${R_PATH_ARG:-${R_PATH:-Rscript}}" 2>/dev/null || true)"
  if [[ -n "${R_BIN}" ]]; then
    report OK "Rscript: ${R_BIN}"
    check_r_packages
  else
    missing "Rscript (R 4.x)" "install R from https://cran.r-project.org, or pass --r-path"
  fi
  if [[ -f "${MCP_ENTRY}" ]]; then report OK "did-mcp build: ${MCP_ENTRY}"
  else missing "did-mcp build: ${MCP_ENTRY}" "./install.sh --yes"; fi
  if [[ -e "${SKILL_TARGET}" ]]; then report OK "skill: ${SKILL_TARGET}"
  else missing "skill: ${SKILL_TARGET}" "./install.sh"; fi
  if [[ -e "${WORKFLOW_TARGET}" ]]; then report OK "workflow: ${WORKFLOW_TARGET}"
  else missing "workflow: ${WORKFLOW_TARGET}" "./install.sh"; fi
  if ! command -v claude >/dev/null 2>&1; then
    report WARN "the claude CLI is not on PATH, so the did-mcp registration was not checked"
  elif claude mcp get "${MCP_NAME}" >/dev/null 2>&1; then
    report OK "did-mcp is registered with Claude Code"
  else
    missing "did-mcp is not registered with Claude Code" "./install.sh --yes"
  fi
  if [[ "${CHECK_STATUS}" -eq 0 ]]; then
    echo "Ready. Start a new Claude Code session; did_ping reports the same R package check."
  else
    echo "Fix the items marked MISSING, then rerun ./install.sh --check."
  fi
  exit "${CHECK_STATUS}"
}

# ## Main
main() {
  parse_args "$@"
  [[ "${CHECK_ONLY}" -eq 0 ]] || check_setup
  [[ -d "${SKILL_SOURCE}" ]] || die "${SKILL_SOURCE} does not exist; run this script from a full checkout."

  link_into "${SKILL_SOURCE}" "${SKILL_TARGET}" "skill"
  remove_legacy_link "${LEGACY_WORKFLOW_TARGET}"
  link_into "${WORKFLOW_SOURCE}" "${WORKFLOW_TARGET}" "workflow"

  if [[ ! -d "${MCP_DIR}" ]]; then
    echo "No mcp/ directory: skill-only install complete."
  elif [[ "${SKIP_MCP}" -eq 0 ]]; then
    echo ""
    if want_mcp; then
      check_node
      resolve_r_path
      build_mcp
      register_mcp
    else
      print_manual_mcp_steps
    fi
  fi

  echo ""
  echo "Next: install the R packages once (add --required-only for the core set):"
  print_command Rscript "${MCP_DIR}/r/install_packages.R"
  echo "Then start a new Claude Code session so it loads the skill, workflow, and server."
  exit "${EXIT_STATUS}"
}

main "$@"
