# ## Contents
# - [Initialization](#initialization)
# - [Response helpers](#response-helpers)
# - [Dispatch](#dispatch)
# - [Session methods](#session-methods)
# - [Main loop](#main-loop)
#
# ## Initialization
# ============================================================================
# did-mcp — R Bridge
# ============================================================================
# Persistent R subprocess. Reads NDJSON requests from stdin, dispatches RPC
# calls, writes one NDJSON response per line to stdout.
#
# Run as a script (Rscript bridge.R) it emits the ready sentinel and serves
# requests until stdin closes. Sourced from another R script it only defines
# functions, so a test harness can extend `dispatch` and then call
# run_bridge_loop() itself.
#
# Methods: ping, restore, list_objects, drop_object, plus the Step 1-6 tool
# methods routed in route_method().
# ============================================================================

suppressPackageStartupMessages({
  if (!requireNamespace("jsonlite", quietly = TRUE)) {
    cat('{"id":0,"error":{"code":99,"message":"jsonlite is not installed. Run mcp/r/install_packages.R first."}}', "\n", sep = "")
    flush(stdout())
    quit(status = 1)
  }
  library(jsonlite)
})

# NULL-coalesce helper
`%||%` <- function(a, b) if (is.null(a)) b else a

# ---- Companion-file loader --------------------------------------------------
# RWorker.ts sets DID_MCP_BRIDGE_DIR so bridge.R can find sibling modules.
# Fall back to the directory of this script if the env var is missing (e.g.
# when bridge.R is run by hand). Rscript passes spaces in --file= as "~+~".

BRIDGE_DIR <- Sys.getenv("DID_MCP_BRIDGE_DIR", unset = "")
if (!nzchar(BRIDGE_DIR)) {
  file_arg <- sub("^--file=", "", grep("^--file=", commandArgs(trailingOnly = FALSE), value = TRUE))
  BRIDGE_DIR <- if (length(file_arg) > 0) {
    dirname(normalizePath(gsub("~+~", " ", file_arg[1], fixed = TRUE), mustWork = FALSE))
  } else {
    getwd()
  }
}

for (module in c("package_provenance.R", "object_store.R",
                 "step1_load_panel.R", "step1_checks.R", "step1_profile.R",
                 "step1_recode.R", "step1_plots.R",
                 "step3_common.R", "step3_estimators.R", "step3_extractors.R",
                 "step3_dispatch.R", "step3_robustness.R", "step4_power.R", "step5_sensitivity.R",
                 "step45_dispatch.R", "step2_twfe.R", "step2_dispatch.R",
                 "step6_plot.R", "step6_drdid.R", "step6_report.R")) {
  source(file.path(BRIDGE_DIR, module))
}
rm(module)

# ## Response helpers

# digits = NA keeps full double precision. jsonlite's default (4 decimal
# places) turned a standard error of 4.56e-5 into 0.
encode_json <- function(x) {
  toJSON(x, auto_unbox = TRUE, null = "null", na = "string", force = TRUE,
         pretty = FALSE, digits = NA)
}

# Last-resort envelope when a response cannot be encoded. Built with
# encode_json() on a small structure so an odd error message cannot emit
# corrupt JSON; a static envelope covers the case where even that fails.
encoding_failure_json <- function(id, e) {
  message(sprintf("[bridge] could not encode response %s: %s", format(id), conditionMessage(e)))
  tryCatch(
    encode_json(list(id = id, error = list(
      code = 98L, message = paste0("toJSON failed: ", conditionMessage(e))))),
    error = function(e2) '{"id":-1,"error":{"code":99,"message":"toJSON fallback also failed"}}'
  )
}

send_response <- function(resp) {
  json <- tryCatch(encode_json(resp),
                   error = function(e) encoding_failure_json(resp$id %||% -1L, e))
  cat(json, "\n", sep = "")
  flush(stdout())
}

error_response <- function(id, code, message, suggestion = NULL, traceback = NULL) {
  resp <- list(id = id, error = list(code = code, message = message))
  if (!is.null(suggestion)) resp$error$suggestion <- suggestion
  if (!is.null(traceback) && nzchar(traceback)) resp$error$traceback <- traceback
  resp
}

# ---- Tracebacks --------------------------------------------------------------
# dispatch() records sys.calls() in a calling handler, i.e. while the failing
# frames still exist (.traceback() inside tryCatch is always empty). Frames
# that belong to the bridge plumbing or to condition handling are dropped.

TRACEBACK_MAX_FRAMES <- 20L
TRACEBACK_MAX_CHARS  <- 200L
TRACEBACK_NOISE <- paste0(
  "^(run_bridge_loop|handle_request_line|dispatch|route_method|send_response|",
  "withCallingHandlers|tryCatch|tryCatchList|tryCatchOne|doTryCatch|",
  "capture\\.output|utils::capture\\.output|withVisible|eval|evalq|",
  "\\.handleSimpleError|h|stop|signalCondition|simpleError)\\("
)

format_call <- function(cl) {
  text <- paste(deparse(cl, width.cutoff = 100L, nlines = 1L), collapse = " ")
  if (nchar(text) > TRACEBACK_MAX_CHARS) paste0(substr(text, 1L, TRACEBACK_MAX_CHARS), "...") else text
}

format_traceback <- function(calls) {
  if (length(calls) == 0L) return("")
  text <- vapply(calls, format_call, character(1))
  text <- text[!grepl(TRACEBACK_NOISE, text)]
  paste(utils::tail(text, TRACEBACK_MAX_FRAMES), collapse = "\n")
}

# ---- Dispatch-handler skeleton ---------------------------------------------
# Shared by every tool dispatch function. Captures cat() stdout and warnings
# into the RpcResponse envelope; dispatch() converts uncaught R errors into
# error_response(). `body_fn` returns list(result, objectsCreated).

run_with_capture <- function(id, body_fn, warning_filter = NULL) {
  warns <- character()
  result_holder <- NULL
  created_holder <- list()

  # warning_filter: optional character vector of regexes. Warnings that match
  # ANY regex are suppressed (not surfaced in the response). Use for noise
  # that is not actionable, e.g. upstream-package deprecations.
  is_suppressed <- if (is.null(warning_filter) || length(warning_filter) == 0) {
    function(msg) FALSE
  } else {
    function(msg) any(vapply(warning_filter, function(pat) grepl(pat, msg, perl = TRUE),
                             logical(1)))
  }

  stdo <- utils::capture.output(
    withCallingHandlers(
      {
        out <- body_fn()
        result_holder  <- out$result
        created_holder <- out$objectsCreated %||% list()
      },
      warning = function(w) {
        msg <- conditionMessage(w)
        if (!is_suppressed(msg)) warns <<- c(warns, msg)
        invokeRestart("muffleWarning")
      }
    ),
    type = "output"
  )

  list(
    id             = id,
    result         = result_holder,
    objectsCreated = created_holder,
    warnings       = as.list(warns),
    stdout         = as.list(stdo)
  )
}

# ## Dispatch

# Runs a handler whose numbers depend on random draws under a fixed seed (the
# request's `seed`, else the documented default) and reports the seed as
# `seed_used`. pretrends computes power with mvtnorm::pmvnorm, a randomized
# integral: unseeded, two runs differ in the fourth digit, and a replay export
# could not reproduce the numbers. The caller's RNG state is restored.
dispatch_seeded <- function(id, params, handler) {
  seed <- resolve_seed(params)
  resp <- with_seed(seed, handler(id, params))
  if (is.list(resp$result)) resp$result$seed_used <- seed
  resp
}

route_method <- function(id, method, params) {
  switch(method,
    "ping"                  = dispatch_ping(id, params),
    "restore"               = dispatch_restore(id, params),
    "list_objects"          = dispatch_list_objects(id, params),
    "drop_object"           = dispatch_drop_object(id, params),
    "load_panel"            = dispatch_load_panel(id, params),
    "check_panel"           = dispatch_check_panel(id, params),
    "profile_design"        = dispatch_profile_design(id, params),
    "plot_rollout"          = dispatch_plot_rollout(id, params),
    "recode_never_treated"  = dispatch_recode_never_treated(id, params),
    "estimate"              = dispatch_estimate(id, params),
    "compare_estimators"    = dispatch_compare_estimators(id, params),
    "robustness"            = dispatch_robustness(id, params),
    "extract_event_study"   = dispatch_extract_event_study(id, params),
    "honest_sensitivity"    = dispatch_honest_sensitivity(id, params),
    "power_analysis"        = dispatch_seeded(id, params, dispatch_power_analysis),
    "diagnose_twfe"         = dispatch_diagnose_twfe(id, params),
    "plot"                  = dispatch_plot(id, params),
    "drdid"                 = dispatch_drdid(id, params),
    "report"                = dispatch_report(id, params),
    error_response(id, -1L, paste0("Unknown method: ", method))
  )
}

# Reports created handles whose write-through snapshot failed, so the pool
# knows they cannot survive a worker restart.
with_persist_status <- function(resp) {
  created <- resp$objectsCreated
  if (length(created) == 0L) return(resp)
  ids <- vapply(created, function(o) as.character(o$id %||% ""), character(1))
  failed <- persist_failed_ids(ids[nzchar(ids)])
  if (length(failed) > 0L) resp$persistFailed <- as.list(failed)
  resp
}

dispatch <- function(req) {
  id <- req$id %||% -1L
  method <- req$method
  if (!is.character(method) || length(method) != 1L || !nzchar(method)) {
    return(error_response(id, -1L, "Request is missing a `method` string"))
  }
  calls_at_error <- NULL
  resp <- tryCatch(
    withCallingHandlers(
      route_method(id, method, req$params %||% list()),
      error = function(e) calls_at_error <<- sys.calls()
    ),
    error = function(e) {
      error_response(id, 1L, conditionMessage(e), traceback = format_traceback(calls_at_error))
    }
  )
  with_persist_status(resp)
}

# ## Session methods

dispatch_ping <- function(id, params) {
  list(
    id = id,
    result = list(
      pong = TRUE,
      r_version = paste(R.version$major, R.version$minor, sep = "."),
      r_platform = R.version$platform,
      package_provenance = did_runtime_provenance(),
      setup = did_runtime_setup(),
      jsonlite_version = as.character(packageVersion("jsonlite")),
      echo = params$echo %||% "",
      bridge_pid = Sys.getpid()
    )
  )
}

# Called by the TypeScript worker pool on a freshly promoted worker. Loads the
# write-through snapshots of the handles the pool still tracks and prunes the
# rest (see object_store.R).
dispatch_restore <- function(id, params) {
  if (is.null(object_session_dir())) {
    return(error_response(id, 10L, paste0("restore: ", SESSION_DIR_ENV,
                                          " is not set for this worker")))
  }
  out <- restore_objects(params$handles %||% list())
  list(
    id = id,
    result = list(
      restored       = as.list(out$restored),
      count          = length(out$restored),
      missing        = as.list(out$missing),
      removed_broken = as.list(out$broken),
      pruned         = as.list(out$pruned)
    )
  )
}

dispatch_list_objects <- function(id, params) {
  ids <- list_object_ids()
  list(
    id = id,
    result = list(objects = as.list(ids), count = length(ids))
  )
}

# Frees the R-side object behind a handle and deletes its snapshot so the
# next restore does not resurrect it.
dispatch_drop_object <- function(id, params) {
  handle <- params$handle
  if (!is_valid_handle_id(handle)) {
    return(error_response(id, 11L, "drop_object: `handle` must be a handle id string"))
  }
  list(id = id, result = list(handle = handle, freed = isTRUE(drop_object(handle))))
}

# ## Main loop

handle_request_line <- function(line) {
  req <- tryCatch(fromJSON(line, simplifyVector = FALSE), error = function(e) NULL)
  if (!is.list(req)) {
    send_response(error_response(-1L, 97L,
      paste0("Invalid JSON on stdin: ", substr(line, 1, 200))))
    return(invisible(NULL))
  }
  resp <- dispatch(req)  # evaluate before encoding, not lazily inside toJSON()
  send_response(resp)
}

# One connection for the whole session. readLines(con = "stdin") reopened
# stdin on every call and dropped lines already buffered, so concurrent
# requests were lost. The ready sentinel (id 0) tells RWorker.ts that
# sourcing finished; tools never use id 0.
run_bridge_loop <- function(input = file("stdin", open = "r")) {
  on.exit(close(input), add = TRUE)
  send_response(list(id = 0L, result = list(ready = TRUE, pid = Sys.getpid())))
  repeat {
    line <- tryCatch(readLines(input, n = 1L, warn = FALSE, encoding = "UTF-8"),
                     error = function(e) {
                       message("[bridge] stdin read failed: ", conditionMessage(e))
                       character(0)
                     })
    if (length(line) == 0L) break  # stdin closed -> exit cleanly
    if (nzchar(line)) handle_request_line(line)
  }
  invisible(NULL)
}

if (sys.nframe() == 0L) run_bridge_loop()
