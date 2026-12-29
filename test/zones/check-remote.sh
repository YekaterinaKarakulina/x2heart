#!/bin/bash
# The part of test/zones/check.sh that runs in a throwaway container of the x2sdk image:
# /t holds the phase files, /opt/zones the zones binary, zones-run and shard.sh.  It starts
# a one-node X2, runs zones as a userproc over three members, stops it, writes more,
# starts it again, brings in a fourth member by a floor mark, then adds the 750 members
# g001-g750, more than one process's checkpoint holds, and splits zones into 4 shards,
# the userprocs zones and zones_1 to zones_3.  It prints each output stream's records as
# "<path> <record>" lines between "== output" and "== end", and the userprocs' rows after
# "== userproc".
set -euo pipefail
cd /x2sdk
export PATH=/x2sdk/bin:$PATH
x2c() { timeout 60 x2cli -r; }
log() { echo "check-remote: $*" >&2; }

timeout 120 x2sup -temp -daemon </dev/null >/tmp/x2sup.log 2>&1 || { tail /tmp/x2sup.log >&2; exit 1; }
log "X2 started"

# the members' homes and streams; m4 comes in phase 3, with its floor mark
mkuser() {
    local u="$1"; shift
    printf 'user %s -create -enable:Y\n' "$u" | x2c >/dev/null
    printf 'path /home/%s/heart -create -t:dir -p\n' "$u" | x2c >/dev/null
    for s in "$@"; do printf 'path /home/%s/heart/%s -create -p\n' "$u" "$s"; done | x2c >/dev/null
}
mkuser m1 hr sensor limits
mkuser m2 hr sensor profile
mkuser m3 hr
printf 'path /club -create -t:dir -p\npath /club/t -create -t:dir -p\npath /club/t/floor -create -p\n' | x2c >/dev/null

# write each line of phase file $1 as one record, in order
put() {
    local path rec
    while read -r path rec; do
        printf '%s\n' "$rec" | timeout 30 x2write -r "$path" >/dev/null
    done <"$1"
}
nmsg() { # the record count of stream $1, 0 when missing
    echo "stream $1" | x2c 2>/dev/null | awk -v p="$1" '$NF == p {gsub(",", "", $3); print ($3 == "" ? 0 : $3)}' | grep . || echo 0
}
# wait until each "<stream> <count>" pair of $@ holds at least that many records
waitfor() {
    local i s n ok
    for i in $(seq 120); do
        ok=1
        while [ $# -ge 2 ] && [ "$ok" = 1 ]; do
            n=$(nmsg "$1")
            [ "$n" -ge "$2" ] || ok=0
            [ "$ok" = 1 ] && shift 2
        done
        if [ "$ok" = 1 ]; then return 0; fi
        sleep 0.5
    done
    log "timeout waiting for $1 to hold $2 records (has $(nmsg "$1"))"
    return 1
}
up() { echo "userproc zones" | x2c | tail -n +2; }

put /t/phase1.txt
log "phase 1 written"
echo "userproc zones -create -t:native-api -maxrestart:5 -cmd:'/opt/zones/zones-run -floor:/club/t/floor -ckpt_every:10'" | x2c >/dev/null
waitfor /home/m1/heart/zones "$1" /home/m2/heart/zones "$2" /home/m3/heart/zones "$3"
echo "userproc zones -stop" | x2c >/dev/null
log "zones stopped: $(up)"

put /t/phase2.txt
log "phase 2 written while zones is stopped"
echo "userproc zones -start" | x2c >/dev/null
waitfor /home/m1/heart/zones "$4" /home/m2/heart/zones "$5" /home/m3/heart/zones "$6"
log "zones resumed"

mkuser m4 hr
put /t/phase3.txt
log "phase 3 written: m4 comes in"
waitfor /home/m4/heart/zones "$7" /home/m1/heart/zones "$8"

# phase 4: 750 members more, 3000 inputs, beyond the 65,600 bytes of one checkpoint;
# zones splits into 4 shards, each with its own cut, state and anchor
for i in $(seq -f '%03g' 1 750); do
    echo "path /home/g$i/heart -create -t:dir -p"
    echo "path /home/g$i/heart/hr /home/g$i/heart/sensor /home/g$i/heart/limits /home/g$i/heart/profile -create -p"
done | x2c >/dev/null
log "750 members created"
cmd="/opt/zones/zones-run -floor:/club/t/floor -ckpt_every:10"
echo "userproc zones -update -cmd:'$cmd -shard:0/4'" | x2c >/dev/null
for i in 1 2 3; do
    echo "userproc zones_$i -create -t:native-api -maxrestart:5 -cmd:'$cmd -shard:$i/4 -cut:/cut/zones_$i -snap:/userproc/zones_$i/state -anchor:/userproc/zones_$i/anchor'" | x2c >/dev/null
done
put /t/phase4.txt
log "phase 4 written: 4 shards"
# shellcheck disable=SC2046
waitfor $(cat /t/wait4.txt)

echo "== rss $(ps -C zones -o rss= | head -1) KB"
echo "== output"
for u in m1 m2 m3 m4 $(seq -f 'g%03g' 50 50 750); do
    for s in zones alerts; do
        p=/home/$u/heart/$s
        n=$(nmsg "$p")
        if [ "$n" -gt 0 ]; then
            timeout 30 x2read -r "$p@0..$n" | sed "s,^,$p ,"
        fi
    done
done
echo "== end"
echo "== userproc"
echo "userproc zones% -ssim" | x2c | grep -o -E 'name:[^ ]+ .* n_restart:[0-9]+' | sed -E 's/ mode:.* n_restart:/ n_restart:/'
echo "== anchor $(for a in zones zones_1 zones_2 zones_3; do nmsg /userproc/$a/anchor; done | awk '{s += $1} END {print s + 0}')"
echo "== shm_drop $(grep -h -c shm_drop temp/x2sup-0/*.log 2>/dev/null | awk '{s += $1} END {print s + 0}')"
echo "== log"
grep -h -o -E 'zones\.(start|new_member|ckpt_resume|bad_shard) .*' temp/x2sup-0/*.log 2>/dev/null | cut -c1-200 || true
