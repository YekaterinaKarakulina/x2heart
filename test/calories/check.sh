#!/bin/bash
# Check the calories userproc: test/proc-check.sh calories [--no-build].
exec "$(dirname "$0")/../proc-check.sh" calories "$@"
