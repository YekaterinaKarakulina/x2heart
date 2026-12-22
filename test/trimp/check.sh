#!/bin/bash
# Check the trimp userproc: test/proc-check.sh trimp [--no-build].
PROC_CHECK_RESUME=summary PROC_CHECK_OUT=load exec "$(dirname "$0")/../proc-check.sh" trimp "$@"
