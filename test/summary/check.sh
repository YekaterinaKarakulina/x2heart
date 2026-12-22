#!/bin/bash
# Check the summary userproc: test/proc-check.sh summary [--no-build].
PROC_CHECK_RESUME=zones exec "$(dirname "$0")/../proc-check.sh" summary "$@"
