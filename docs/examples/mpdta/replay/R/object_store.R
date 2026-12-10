# ## Contents
# - [Write-through store](#write-through-store)
# - [Restore](#restore)
# - [Output files](#output-files)
#
# ## Write-through store
# ============================================================================
# did-mcp — In-Memory Object Store with write-through persistence
# ============================================================================
# Handle-keyed registry of R objects created by did_* tools. TypeScript mints
# the handle id (e.g. "panel_1") and passes it as params$handle_id; R stores
# the result under that key.
#
# Write-through: when DID_MCP_SESSION_DIR is set (the TypeScript worker pool
# always sets it), store_object() also writes <dir>/<id>.rds before the tool
# responds. A crashed, killed or recycled worker therefore loses nothing: the
# replacement worker calls restore_objects() with the handle ids the pool
# still tracks. Without the variable (contract tests that source this file
# directly) the store is memory-only.
# ============================================================================

OBJECT_FILE_EXT      <- ".rds"
OBJECT_TMP_EXT       <- ".tmp"
OBJECT_FILE_PATTERN  <- "\\.rds(\\.tmp)?$"
HANDLE_ID_PATTERN    <- "^[A-Za-z0-9_.-]+$"
SESSION_DIR_ENV      <- "DID_MCP_SESSION_DIR"
OUTPUT_DIR_ENV       <- "DID_MCP_OUTPUT_DIR"

.object_store     <- new.env(parent = emptyenv())
.persist_failures <- new.env(parent = emptyenv())
.store_scope      <- new.env(parent = emptyenv())
.store_scope$memory_only <- FALSE

is_valid_handle_id <- function(id) {
  is.character(id) && length(id) == 1L && !is.na(id) && grepl(HANDLE_ID_PATTERN, id)
}

object_session_dir <- function() {
  dir <- Sys.getenv(SESSION_DIR_ENV, unset = "")
  if (nzchar(dir)) dir else NULL
}

object_file_path <- function(dir, id) file.path(dir, paste0(id, OBJECT_FILE_EXT))

set_persist_failure <- function(id, failed) {
  known <- exists(id, envir = .persist_failures, inherits = FALSE)
  if (failed && !known) assign(id, TRUE, envir = .persist_failures)
  if (!failed && known) rm(list = id, envir = .persist_failures)
  invisible(failed)
}

# Atomic write: saveRDS to <id>.rds.tmp, then rename, so a worker killed
# mid-write never leaves a truncated <id>.rds behind. Failures and warnings
# are logged to stderr (not mixed into the tool's analysis warnings); a
# failure is recorded and the bridge reports it as `persistFailed`, so the
# pool treats the handle as lost-on-restart instead of promising a restore.
persist_object <- function(id, obj, dir = object_session_dir()) {
  if (is.null(dir) || isTRUE(.store_scope$memory_only)) return(invisible(TRUE))
  path <- object_file_path(dir, id)
  tmp <- paste0(path, OBJECT_TMP_EXT)
  log_warning <- function(w) {
    message(sprintf("[object_store] write-through warning for '%s': %s", id, conditionMessage(w)))
    invokeRestart("muffleWarning")
  }
  ok <- tryCatch(withCallingHandlers({
    dir.create(dir, recursive = TRUE, showWarnings = FALSE)
    saveRDS(obj, file = tmp)
    if (!file.rename(tmp, path)) stop("could not rename ", tmp, " to ", path, call. = FALSE)
    TRUE
  }, warning = log_warning), error = function(e) {
    unlink(tmp)
    message(sprintf("[object_store] write-through failed for '%s': %s", id, conditionMessage(e)))
    FALSE
  })
  set_persist_failure(id, !ok)
  invisible(ok)
}

# Evaluates `expr` with store_object() keeping objects in memory only. For
# scratch objects a handler drops before it returns (did_robustness rows):
# no replacement worker will restore them, so writing each one to disk is
# wasted time on large fits.
with_memory_only_store <- function(expr) {
  previous <- .store_scope$memory_only
  .store_scope$memory_only <- TRUE
  on.exit(.store_scope$memory_only <- previous, add = TRUE)
  expr
}

store_object <- function(id, obj) {
  if (!is_valid_handle_id(id)) {
    stop(sprintf("store_object: invalid handle id '%s'", paste(id, collapse = ",")), call. = FALSE)
  }
  assign(id, obj, envir = .object_store)
  persist_object(id, obj)
  invisible(id)
}

get_object <- function(id) {
  if (!exists(id, envir = .object_store, inherits = FALSE)) {
    stop(sprintf("handle '%s' not found in this worker", id), call. = FALSE)
  }
  get(id, envir = .object_store, inherits = FALSE)
}

# Frees the object and deletes its snapshot so a later restore cannot
# resurrect it. Returns TRUE when the object was in memory.
drop_object <- function(id) {
  existed <- exists(id, envir = .object_store, inherits = FALSE)
  if (existed) rm(list = id, envir = .object_store)
  set_persist_failure(id, FALSE)
  dir <- object_session_dir()
  if (!is.null(dir) && is_valid_handle_id(id)) unlink(object_file_path(dir, id))
  existed
}

list_object_ids <- function() {
  ls(envir = .object_store, sorted = FALSE)
}

has_object <- function(id) {
  exists(id, envir = .object_store, inherits = FALSE)
}

# Ids among `ids` whose write-through snapshot failed.
persist_failed_ids <- function(ids) {
  ids <- as.character(ids)
  ids[vapply(ids, function(id) exists(id, envir = .persist_failures, inherits = FALSE),
             logical(1))]
}

# object_size is used by dispatch handlers to populate RpcObjectCreated.sizeBytes
object_size <- function(obj) {
  as.numeric(object.size(obj))
}

# ## Restore

restore_one <- function(id, dir) {
  path <- object_file_path(dir, id)
  if (!file.exists(path)) return("missing")
  tryCatch({
    # assign() directly: restoring must not rewrite the snapshot it just read.
    assign(id, readRDS(path), envir = .object_store)
    "restored"
  }, error = function(e) {
    message(sprintf("[object_store] could not restore '%s': %s", id, conditionMessage(e)))
    unlink(path)
    "broken"
  })
}

# Deletes snapshots the pool no longer tracks (dropped, ephemeral, or created
# by a call that failed before its handle was registered) and stray temp files.
prune_object_files <- function(dir, keep) {
  files <- list.files(dir, pattern = OBJECT_FILE_PATTERN)
  ids <- sub(OBJECT_FILE_PATTERN, "", files)
  stale <- files[!(ids %in% keep) | endsWith(files, OBJECT_TMP_EXT)]
  if (length(stale) > 0) unlink(file.path(dir, stale))
  unique(sub(OBJECT_FILE_PATTERN, "", stale))
}

# Loads the snapshots of `ids` into this worker's store and prunes every
# other snapshot in `dir`. Returns the ids restored, missing and broken.
restore_objects <- function(ids, dir = object_session_dir()) {
  if (is.null(dir)) stop("restore: ", SESSION_DIR_ENV, " is not set for this worker", call. = FALSE)
  ids <- unique(as.character(unlist(ids)))
  invalid <- ids[!vapply(ids, is_valid_handle_id, logical(1))]
  if (length(invalid) > 0) {
    stop("restore: invalid handle id(s): ", paste(invalid, collapse = ", "), call. = FALSE)
  }
  status <- vapply(ids, restore_one, character(1), dir = dir)
  pruned <- prune_object_files(dir, keep = ids[status == "restored"])
  list(
    restored = unname(ids[status == "restored"]),
    missing  = unname(ids[status == "missing"]),
    broken   = unname(ids[status == "broken"]),
    pruned   = pruned
  )
}

# ## Output files

# Directory for files handed to the user (plot PNGs, report markdown). The
# worker pool points DID_MCP_OUTPUT_DIR at a per-session directory that
# outlives the worker; R deletes tempdir() when a worker exits, which would
# remove earlier plots and reports at every planned recycle.
did_output_dir <- function(kind) {
  root <- Sys.getenv(OUTPUT_DIR_ENV, unset = "")
  dir <- file.path(if (nzchar(root)) root else tempdir(), kind)
  if (!dir.exists(dir) && !dir.create(dir, recursive = TRUE, showWarnings = FALSE)) {
    stop("could not create output directory ", dir, call. = FALSE)
  }
  dir
}
