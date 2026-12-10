# Installed package identities from the worker's own R library/loaded namespaces.
PROVENANCE_SKILL <- normalizePath(file.path(BRIDGE_DIR, "..", "..", "skill"), mustWork = FALSE)
PROVENANCE_REGISTRY <- file.path(PROVENANCE_SKILL, "references", "package-registry.json")
PROVENANCE_SCRIPT <- file.path(PROVENANCE_SKILL, "scripts", "package-status.R")
if (file.exists(PROVENANCE_SCRIPT)) source(PROVENANCE_SCRIPT)

did_runtime_provenance <- function() {
  if (!file.exists(PROVENANCE_REGISTRY) || !exists("did_package_inventory", mode = "function")) {
    return(list(status = "unavailable", reason = "Companion skill package registry not found"))
  }
  tryCatch(did_package_inventory(PROVENANCE_REGISTRY), error = function(e) {
    list(status = "unavailable", reason = conditionMessage(e))
  })
}

did_estimator_provenance <- function(estimator) {
  if (!file.exists(PROVENANCE_REGISTRY) || !exists("did_read_registry", mode = "function")) {
    return(list(status = "unavailable", reason = "Companion skill package registry not found"))
  }
  tryCatch({
    entries <- Filter(function(p) estimator %in% unlist(p$estimators), did_read_registry(PROVENANCE_REGISTRY))
    lapply(entries, function(p) did_package_metadata(p$name))
  }, error = function(e) list(status = "unavailable", reason = conditionMessage(e)))
}

# Required and optional registry packages that are not installed, and the
# command that installs them with this copy of the server's installer. Manual
# packages are left out: the installer does not install them.
did_setup_status <- function(entries, installer) {
  missing <- Filter(function(p) !nzchar(system.file(package = p$name)), entries)
  missing_of <- function(kind) {
    vapply(Filter(function(p) identical(p$install, kind), missing), function(p) p$name, character(1))
  }
  required <- missing_of("required")
  optional <- missing_of("optional")
  command <- if (length(required) > 0) {
    sprintf("Rscript %s --required-only", shQuote(installer))
  } else if (length(optional) > 0) {
    sprintf("Rscript %s", shQuote(installer))
  }
  list(ready = length(required) == 0, missing_required = as.list(required),
       missing_optional = as.list(optional), install_command = command, installer = installer)
}

did_runtime_setup <- function() {
  if (!file.exists(PROVENANCE_REGISTRY) || !exists("did_read_registry", mode = "function")) {
    return(list(status = "unavailable", reason = "Companion skill package registry not found"))
  }
  installer <- normalizePath(file.path(BRIDGE_DIR, "install_packages.R"), mustWork = FALSE)
  tryCatch(did_setup_status(did_read_registry(PROVENANCE_REGISTRY), installer),
           error = function(e) list(status = "unavailable", reason = conditionMessage(e)))
}
