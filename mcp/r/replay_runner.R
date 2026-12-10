# ## Contents
# - [Setup and checks](#setup-and-checks)
# - [Running steps](#running-steps)
# - [Comparison](#comparison)
#
# ## Setup and checks
# ============================================================================
# did-mcp — Replay runner
# ============================================================================
# Used by the analysis.R that did_export_replay writes. Sourced after
# bridge.R (which only defines functions when sourced), it runs each recorded
# step through the same dispatch() the MCP server uses, writes the results to
# results/ and compares them with expected/. Needs only R, jsonlite and the
# R packages the analysis used: no Node, no MCP, no agent.
# ============================================================================

REPLAY_REL_TOL      <- 1e-8
REPLAY_ABS_FLOOR    <- 1e-12
REPLAY_IGNORE_ENV   <- "DID_REPLAY_IGNORE_CHECKSUMS"
REPLAY_DATA_DIR_ENV <- "DID_REPLAY_DATA_DIR"

# Keys whose values are file locations, timings or provenance: they differ
# between machines and runs without changing any estimate.
REPLAY_IGNORED_KEYS <- paste0(
  "^(path|file|filepath|file_path|output_path|plot_path|report_path|created_at|",
  "elapsed|elapsed_sec|elapsed_seconds|duration|runtime|runtime_sec|",
  ".*provenance.*|packages|.*_path|.*_file)$"
)

replay_read_json <- function(path) jsonlite::fromJSON(path, simplifyVector = FALSE)

replay_sha256 <- function(path) {
  if (exists("sha256sum", envir = asNamespace("tools"), inherits = FALSE)) {
    return(unname(tools::sha256sum(path)))
  }
  if (requireNamespace("digest", quietly = TRUE)) {
    return(digest::digest(file = path, algo = "sha256", serialize = FALSE))
  }
  if (requireNamespace("openssl", quietly = TRUE)) {
    return(as.character(openssl::sha256(file(path, "rb"))))
  }
  out <- tryCatch(suppressWarnings(system2("shasum", c("-a", "256", shQuote(path)), stdout = TRUE, stderr = FALSE)),
                  error = function(e) character())
  if (length(out) == 0L) {
    out <- tryCatch(suppressWarnings(system2("sha256sum", shQuote(path), stdout = TRUE, stderr = FALSE)),
                    error = function(e) character())
  }
  if (length(out) == 0L) {
    stop("cannot compute SHA-256 (R >= 4.5, or the 'digest' package, or shasum/sha256sum is needed). ",
         "Set ", REPLAY_IGNORE_ENV, "=1 to skip the input checks.", call. = FALSE)
  }
  strsplit(out[1], "[[:space:]]+")[[1]][1]
}

replay_script_dir <- function() {
  file_arg <- sub("^--file=", "", grep("^--file=", commandArgs(trailingOnly = FALSE), value = TRUE))
  if (length(file_arg) > 0L) {
    dirname(normalizePath(gsub("~+~", " ", file_arg[1], fixed = TRUE), mustWork = FALSE))
  } else {
    getwd()
  }
}

# Inputs are read from $DID_REPLAY_DATA_DIR, else data/ next to analysis.R.
replay_data_dir <- function(root) {
  override <- Sys.getenv(REPLAY_DATA_DIR_ENV, unset = "")
  if (nzchar(override)) override else file.path(root, "data")
}

replay_verify_inputs <- function(root, data_dir) {
  inputs <- replay_read_json(file.path(root, "inputs.json"))
  if (length(inputs) == 0L) return(invisible(TRUE))
  if (identical(Sys.getenv(REPLAY_IGNORE_ENV), "1")) {
    message("[replay] ", REPLAY_IGNORE_ENV, "=1: input checksums are not verified.")
    return(invisible(TRUE))
  }
  problems <- character()
  for (input in inputs) {
    path <- file.path(data_dir, input$file)
    if (!file.exists(path)) {
      problems <- c(problems, sprintf("missing input file '%s'", input$file))
    } else if (!identical(replay_sha256(path), input$sha256)) {
      problems <- c(problems, sprintf("'%s' differs from the analysed file (SHA-256 mismatch)", input$file))
    }
  }
  if (length(problems) > 0L) {
    stop("Input check failed in ", data_dir, ":\n  - ", paste(problems, collapse = "\n  - "),
         "\nPlace the original files there or set ", REPLAY_DATA_DIR_ENV,
         "; set ", REPLAY_IGNORE_ENV, "=1 to run anyway.", call. = FALSE)
  }
  invisible(TRUE)
}

replay_installed_version <- function(pkg) {
  tryCatch(as.character(utils::packageVersion(pkg)), error = function(e) NA_character_)
}

replay_check_versions <- function(root) {
  env <- replay_read_json(file.path(root, "environment.json"))
  now <- paste(R.version$major, R.version$minor, sep = ".")
  if (!identical(now, env$r_version)) {
    warning(sprintf("R %s is installed; the analysis ran on R %s.", now, env$r_version), call. = FALSE)
  }
  for (pkg in env$packages) {
    have <- replay_installed_version(pkg$name)
    if (is.na(have)) {
      warning(sprintf("package '%s' (%s in the original run) is not installed.", pkg$name, pkg$version), call. = FALSE)
    } else if (!identical(have, pkg$version)) {
      warning(sprintf("package '%s' is %s here but was %s in the original run; numbers may differ.",
                      pkg$name, have, pkg$version), call. = FALSE)
    }
  }
  invisible(env)
}

# Returns the replay state: an environment that collects each step's result.
replay_open <- function(root) {
  data_dir <- replay_data_dir(root)
  replay_verify_inputs(root, data_dir)
  replay_check_versions(root)
  results_dir <- file.path(root, "results")
  dir.create(results_dir, showWarnings = FALSE)
  unlink(list.files(results_dir, pattern = REPLAY_STEP_FILE, full.names = TRUE))
  state <- new.env(parent = emptyenv())
  state$root <- root
  state$data_dir <- data_dir
  state$folders <- replay_local_folders(root, data_dir)
  state$steps <- list()
  state
}

# ## Running steps

replay_file_name <- function(seq, method) sprintf("step_%03d_%s.json", seq, method)
# The files replay_file_name writes: a new run removes only these from results/.
REPLAY_STEP_FILE <- "^step_[0-9]{3,}_[a-z_]+\\.json$"

replay_step <- function(state, seq, tool, method, params_json, input_params = character()) {
  message(sprintf("[replay] step %d: %s", seq, tool))
  params <- jsonlite::fromJSON(params_json, simplifyVector = FALSE)
  for (name in input_params) params[[name]] <- file.path(state$data_dir, params[[name]])
  resp <- dispatch(list(id = seq, method = method, params = params))
  if (!is.null(resp$error)) {
    stop(sprintf("step %d (%s) failed: %s", seq, tool, resp$error$message), call. = FALSE)
  }
  result_json <- encode_json(resp$result)
  file <- replay_file_name(seq, method)
  writeLines(result_json, file.path(state$root, "results", file), useBytes = TRUE)
  state$steps[[length(state$steps) + 1L]] <- list(seq = seq, tool = tool, file = file)
  invisible(resp)
}

# ## Comparison

replay_number_matches <- function(a, b) {
  if (identical(a, b)) return(TRUE)
  abs(a - b) <= REPLAY_REL_TOL * max(abs(a), abs(b)) + REPLAY_ABS_FLOOR
}

# Local paths in text: the same rule as scrubPaths in mcp/src/replay/spec.ts,
# which cleaned expected/ (the cases in mcp/src/replay/scrub-cases.json test
# both). A path starts with "/" (followed by a name), "~/", "C:\" or "\\" not
# glued to a word, URL or other path; a known local folder, whose name may hold
# spaces, also starts one. It runs to the end of its word, and on across a
# space while the text so far has no file extension and the next word holds a
# separator ("/Volumes/Data Drive/x.csv"). Only its last part is kept. Words
# split at ASCII whitespace only (VT as \x0b: PCRE's \v also matches U+2028).
REPLAY_SPACE <- "\\t\\n\\x0b\\f\\r "
REPLAY_PATH_START <- "(?<![\\w.:~\\\\/])(?:[A-Za-z]:[\\\\/]|\\\\\\\\|~[\\\\/]|/(?=[\\w.~@+-]))"
REPLAY_GLUED <- "[\\w.:~\\\\/]"
REPLAY_TRAILING_PUNCTUATION <- "[)\\]}>,;:'\"!?]+$"

# First occurrence of `folder` in `text` not glued to the text before it, or -1.
replay_folder_start <- function(text, folder) {
  hits <- gregexpr(folder, text, fixed = TRUE)[[1]]
  hits <- hits[hits > 0L]
  free <- vapply(hits, function(i) {
    i == 1L || !grepl(REPLAY_GLUED, substr(text, i - 1L, i - 1L), perl = TRUE)
  }, logical(1))
  if (any(free)) hits[free][1] else -1L
}

# c(start, last index the path must reach) of the first path in `text`, or NULL.
replay_next_start <- function(text, folders) {
  m <- regexpr(REPLAY_PATH_START, text, perl = TRUE)[[1]]
  best <- if (m > 0L) c(m, m - 1L) else NULL
  for (folder in folders) {
    i <- replay_folder_start(text, folder)
    if (i < 0L) next
    candidate <- c(i, i + nchar(folder) - 1L)
    if (is.null(best) || i < best[1] || (i == best[1] && candidate[2] > best[2])) best <- candidate
  }
  best
}

# Last index of the run of non-space characters starting at `from` (from - 1 if none).
replay_word_end <- function(text, from) {
  from - 1L + attr(regexpr(paste0("^[^", REPLAY_SPACE, "]*"), substr(text, from, nchar(text)),
                           perl = TRUE), "match.length")
}

replay_path_end <- function(text, start, min_end) {
  end <- replay_word_end(text, min_end + 1L)
  repeat {
    words <- strsplit(substr(text, start, end), paste0("[", REPLAY_SPACE, "]+"), perl = TRUE)[[1]]
    last <- sub(REPLAY_TRAILING_PUNCTUATION, "", words[length(words)], perl = TRUE)
    if (grepl("\\.[A-Za-z0-9]{1,6}$", last, perl = TRUE)) return(end)
    rest <- substr(text, end + 1L, nchar(text))
    nxt <- regmatches(rest, regexec(paste0("^ ([^", REPLAY_SPACE, "]+)"), rest, perl = TRUE))[[1]]
    if (length(nxt) == 0L || !grepl("[\\\\/]", nxt[2], perl = TRUE)) return(end)
    end <- end + nchar(nxt[1])
  }
}

replay_scrub_one <- function(text, folders) {
  if (is.na(text)) return(text)
  out <- ""
  repeat {
    hit <- replay_next_start(text, folders)
    if (is.null(hit)) return(paste0(out, text))
    end <- replay_path_end(text, hit[1], hit[2])
    region <- substr(text, hit[1], end)
    last_sep <- max(0L, gregexpr("[\\\\/]", region, perl = TRUE)[[1]])
    out <- paste0(out, substr(text, 1L, hit[1] - 1L), substr(region, last_sep + 1L, nchar(region)))
    text <- substr(text, end + 1L, nchar(text))
  }
}

replay_scrub_text <- function(text, folders = character()) {
  vapply(text, replay_scrub_one, character(1), folders = folders, USE.NAMES = FALSE)
}

# This machine's folders that can appear in results: the replay and its data,
# the working, home and temp folders, as written and with links resolved;
# longest first.
replay_local_folders <- function(root, data_dir) {
  raw <- c(data_dir, root, getwd(), path.expand("~"), tempdir(), dirname(tempdir()))
  all <- unique(c(raw, normalizePath(raw, mustWork = FALSE),
                  normalizePath(raw, winslash = "/", mustWork = FALSE)))
  all <- unique(sub("[\\\\/]+$", "", all))
  all <- all[nchar(all) > 1L]
  all[order(-nchar(all))]
}

replay_clip <- function(text, width = 80L) {
  if (nchar(text) > width) paste0(substr(text, 1L, width - 3L), "...") else text
}

# Date-times in text (the report's "Generated 2026-12-09 22:49", ISO stamps)
# record when a step ran, like the created_at and elapsed keys, so they are
# masked before text is compared. A date without a time is data and is kept.
REPLAY_DATETIME <- paste0("\\d{4}-\\d{2}-\\d{2}[ T]\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?",
                          "(Z|[+-]\\d{2}:?\\d{2})?")
replay_mask_datetimes <- function(text) gsub(REPLAY_DATETIME, "<date-time>", text, perl = TRUE)

replay_compare_scalar <- function(expected, actual, where, folders = character()) {
  if (is.numeric(expected) && is.numeric(actual)) {
    return(if (replay_number_matches(expected, actual)) character() else
      sprintf("%s: %s vs %s", where, format(expected, digits = 15), format(actual, digits = 15)))
  }
  if (is.character(expected) && is.character(actual)) {
    e <- replay_mask_datetimes(replay_scrub_text(expected, folders))
    a <- replay_mask_datetimes(replay_scrub_text(actual, folders))
    return(if (identical(e, a)) character() else
      sprintf("%s: '%s' vs '%s'", where, replay_clip(paste(e, collapse = " ")),
              replay_clip(paste(a, collapse = " "))))
  }
  if (identical(expected, actual)) return(character())
  sprintf("%s: different types or values", where)
}

replay_compare <- function(expected, actual, where = "result", folders = character()) {
  if (is.null(expected) && is.null(actual)) return(character())
  if (!is.list(expected) || !is.list(actual)) {
    if (is.list(expected) != is.list(actual) || is.null(expected) || is.null(actual)) {
      return(sprintf("%s: structure differs", where))
    }
    return(replay_compare_scalar(expected, actual, where, folders))
  }
  named <- !is.null(names(expected)) || !is.null(names(actual))
  if (named) {
    keep <- function(x) names(x)[!grepl(REPLAY_IGNORED_KEYS, names(x))]
    keys_e <- keep(expected)
    keys_a <- keep(actual)
    if (!setequal(keys_e, keys_a)) {
      return(sprintf("%s: fields differ (%s)", where,
                     paste(c(setdiff(keys_e, keys_a), setdiff(keys_a, keys_e)), collapse = ", ")))
    }
    out <- lapply(keys_e, function(k) {
      replay_compare(expected[[k]], actual[[k]], paste0(where, "$", k), folders)
    })
    return(unlist(out, use.names = FALSE) %||% character())
  }
  if (length(expected) != length(actual)) {
    return(sprintf("%s: length %d vs %d", where, length(expected), length(actual)))
  }
  out <- lapply(seq_along(expected), function(i) {
    replay_compare(expected[[i]], actual[[i]], sprintf("%s[[%d]]", where, i), folders)
  })
  unlist(out, use.names = FALSE) %||% character()
}

replay_compare_step <- function(state, step) {
  expected_path <- file.path(state$root, "expected", step$file)
  if (!file.exists(expected_path)) return(sprintf("expected/%s is missing", step$file))
  expected <- replay_read_json(expected_path)
  actual <- replay_read_json(file.path(state$root, "results", step$file))
  replay_compare(expected, actual, folders = state$folders)
}

MAX_REPORTED_DIFFERENCES <- 5L

# Prints one line per step and the verdict; exits with status 1 on a mismatch.
replay_finish <- function(state) {
  failures <- 0L
  for (step in state$steps) {
    diffs <- replay_compare_step(state, step)
    if (length(diffs) == 0L) {
      cat(sprintf("step %d  %-26s match\n", step$seq, step$tool))
    } else {
      failures <- failures + 1L
      cat(sprintf("step %d  %-26s MISMATCH\n", step$seq, step$tool))
      shown <- utils::head(diffs, MAX_REPORTED_DIFFERENCES)
      cat(paste0("    ", shown, "\n"), sep = "")
      if (length(diffs) > length(shown)) cat(sprintf("    ... %d more\n", length(diffs) - length(shown)))
    }
  }
  if (failures == 0L) {
    cat(sprintf("REPLAY MATCH: all %d steps agree with expected/ (relative tolerance %g).\n",
                length(state$steps), REPLAY_REL_TOL))
    return(invisible(TRUE))
  }
  cat(sprintf("REPLAY MISMATCH: %d of %d steps differ from expected/.\n", failures, length(state$steps)))
  quit(save = "no", status = 1L)
}
