#!/bin/bash
# The part of test/proc-check.sh that runs in a throwaway container of the x2sdk image:
#   proc-check-remote.sh <name> <out> <waits1> <waits2> <waits3>
# /t holds the phase files, /opt/proc the binary and <name>-run.  It starts a one-node X2,
# writes phase 1, runs <name> as a userproc over the members phase 1 names, stops it, writes
# phase 2, starts it again, writes phase 3, whose new member's floor mark restarts it, and
# prints each member's <out> stream (the stream <name> writes) as "<path> <record>" lines between "== output" and
# "== end".  Each <waits> is a comma-separated list of <stream>=<count>: the records the
# phase leaves in each output.
set -euo pipefail
name="$1" out="$2"
shift
cd /x2sdk
export PATH=/x2sdk/bin:$PATH
x2c() { timeout 60 x2cli -r; }
log() { echo "check-remote: $*" >&2; }

timeout 120 x2sup -temp -daemon </dev/null >/tmp/x2sup.log 2>&1 || { tail /tmp/x2sup.log >&2; exit 1; }
log "X2 started"
printf 'path /club -create -t:dir -p\npath /club/t -create -t:dir -p\npath /club/t/floor -create -p\n' | x2c >/dev/null

# create the user and the stream of PATH when missing
declare -A made
mkpath() {
    local path="$1" u
    [ -n "${made[$path]:-}" ] && return 0
    u=$(sed -n 's,^/home/\([^/]*\)/heart/.*,\1,p' <<<"$path")
    if [ -n "$u" ] && [ -z "${made[$u]:-}" ]; then
        printf 'user %s -create -enable:Y\npath /home/%s/heart -create -t:dir -p\n' "$u" "$u" | x2c >/dev/null
        made[$u]=1
    fi
    printf 'path %s -create -p\n' "$path" | x2c >/dev/null
    made[$path]=1
}
# write phase file $1 in order, one x2write for each run of lines of one stream
put() {
    local path rec cur="" buf=""
    flush() {
        if [ -n "$cur" ]; then
            mkpath "$cur"
            printf '%s' "$buf" | timeout 60 x2write -r "$cur" >/dev/null
        fi
    }
    while read -r path rec; do
        if [ "$path" != "$cur" ]; then
            flush
            cur="$path"
            buf=""
        fi
        buf+="$rec"$'\n'
    done <"$1"
    flush
}
nmsg() { # the record count of stream $1, 0 when missing
    echo "stream $1" | x2c 2>/dev/null | awk -v p="$1" '$NF == p {gsub(",", "", $3); print ($3 == "" ? 0 : $3)}' | grep . || echo 0
}
# wait until each <stream>=<count> of the list $1 holds at least that many records
waitfor() {
    local i pair ok
    for i in $(seq 240); do
        ok=1
        for pair in ${1//,/ }; do
            [ "$(nmsg "${pair%=*}")" -ge "${pair#*=}" ] || { ok=0; break; }
        done
        if [ "$ok" = 1 ]; then return 0; fi
        sleep 0.5
    done
    log "timeout waiting for $pair (has $(nmsg "${pair%=*}"))"
    return 1
}
up() { echo "userproc $name" | x2c | tail -n +2; }

put /t/phase1.txt
log "phase 1 written"
echo "userproc $name -create -t:native-api -maxrestart:5 -cmd:'/opt/proc/$name-run -floor:/club/t/floor -ckpt_every:10'" | x2c >/dev/null
waitfor "$2"
echo "userproc $name -stop" | x2c >/dev/null
log "$name stopped: $(up)"

put /t/phase2.txt
log "phase 2 written while $name is stopped"
echo "userproc $name -start" | x2c >/dev/null
waitfor "$3"
log "$name resumed"

put /t/phase3.txt
log "phase 3 written: m4 comes in"
waitfor "$4"

echo "== rss $(ps -C "$name" -o rss= | head -1) KB"
echo "== output"
for d in $(echo "stream /home/%/heart/$out -limit:0" | x2c | awk '{print $NF}' | grep "^/home/" | sort); do
    n=$(nmsg "$d")
    if [ "$n" -gt 0 ]; then
        timeout 30 x2read -r "$d@0..$n" | sed "s,^,$d ,"
    fi
done
echo "== end"
echo "== userproc"
up
echo "== anchor $(nmsg "/userproc/$name/anchor")"
echo "== log"
grep -h -o -E "$name\.(start|new_member|ckpt_resume) .*" temp/x2sup-0/*.log 2>/dev/null | cut -c1-200 || true
