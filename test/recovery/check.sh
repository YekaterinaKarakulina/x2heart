#!/bin/bash
# Check the recovery userproc: test/proc-check.sh recovery [--no-build].
exec "$(dirname "$0")/../proc-check.sh" recovery "$@"
