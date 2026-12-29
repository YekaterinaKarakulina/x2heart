#!/bin/bash
# Check the zones userproc in a throwaway X2 on the demo server:
#   test/zones/check.sh [--no-build]
# 1. Run test/zones/rule_test.cpp, the rules with no X2, on this machine.
# 2. Build zones with scripts/build-proc.sh (skipped with --no-build).
# 3. Fold phase1-3.txt through test/zones/ref.cpp into the output of a run that never stopped.
# 4. Check that proc/lib/shard.sh and proc/lib/shard.h put 2000 user names in the same shards.
# 5. In a container of the pinned x2sdk image (podman run --rm, removed at the end), run
#    check-remote.sh: one X2, zones as a userproc over m1-m3, a stop, phase 2 written while
#    it is stopped, a start, m4 brought in by a floor mark, then 750 members g001-g750 more,
#    3,000 inputs beyond what one checkpoint holds, and zones split into 4 shards, where m1-m3
#    move to other shards and replay their history; phase 4 writes to m1-m4 and 15 of g001-g750.
# 6. Check that every zones and alerts stream holds the reference's records, in order, each
#    once; that zones restarted once, for m4; that each shard started; that no checkpoint was
#    dropped as too large; and that no anchor holds a record.
# X2HOST names the server (root@2.29.187.39).
set -euo pipefail
top="$(cd "$(dirname "$0")/../.." && pwd)"
host="${X2HOST:-root@2.29.187.39}"
here="$top/test/zones"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; fail=1; }

g++ -std=c++17 -O1 -Wall -o "$tmp/rule_test" "$here/rule_test.cpp" "$top/proc/zones/rule.cpp"
"$tmp/rule_test" && ok "rule_test" || bad "rule_test"
g++ -std=c++17 -O1 -Wall -o "$tmp/ref" "$here/ref.cpp" "$top/proc/zones/rule.cpp"

if [ "${1:-}" != "--no-build" ]; then
    "$top/scripts/build-proc.sh" zones >"$tmp/build.log" 2>&1 || { tail -30 "$tmp/build.log"; exit 1; }
    ok "build-proc zones"
fi

g++ -std=c++17 -O1 -Wall -o "$tmp/shard_test" "$here/shard_test.cpp"
names() { echo m1 m2 m3 m4 iphone01 phone01; seq -f 'g%03g' 1 750; seq -f 'm%03g' 1 1000; seq -f 'gym%02g' 1 80; }
names | "$tmp/shard_test" 4 >"$tmp/shard.cpp.txt"
(source "$top/proc/lib/shard.sh"; for u in $(names); do echo "$u $(shard_of "$u" 4)"; done) >"$tmp/shard.sh.txt"
if cmp -s "$tmp/shard.cpp.txt" "$tmp/shard.sh.txt"; then
    ok "shard.sh and shard.h agree on $(wc -l <"$tmp/shard.sh.txt") users: $(awk '{print $2}' "$tmp/shard.sh.txt" | sort | uniq -c | awk '{printf "%s%s:%s", (NR > 1 ? " " : ""), $2, $1}')"
else
    bad "shard.sh and shard.h disagree:"; diff "$tmp/shard.cpp.txt" "$tmp/shard.sh.txt" | head
fi
grep -E '^m[1-4] ' "$tmp/shard.sh.txt" | tr '\n' ' ' | sed 's/^/  shards of m1-m4: /'; echo

# phase 4: more records of m1-m4, and a doctor's limit and a workout of every 50th of g001-g750
{
    for u in m1:a1 m2:b1 m3:c1 m4:d1; do
        for t in 50000 51000 52000; do
            echo "/home/${u%:*}/heart/hr {\"sess\":\"${u#*:}\",\"t\":$t,\"bpm\":$((100 + t / 1000 - 40)),\"rr_ms\":[500],\"contact\":true}"
        done
    done
    for g in $(seq -f 'g%03g' 50 50 750); do
        echo "/home/$g/heart/limits {\"t\":1,\"by\":\"dr_test\",\"hr_max\":180,\"hr_cap\":150,\"rules\":[],\"text\":\"cap 150\"}"
        for t in $(seq 1000 1000 8000); do
            echo "/home/$g/heart/hr {\"sess\":\"$g\",\"t\":$t,\"bpm\":$((90 + (t / 1000 * 13 + 10#${g#g}) % 95)),\"rr_ms\":[500],\"contact\":true}"
        done
    done
} >"$tmp/phase4.txt"

cat "$here/phase1.txt" | "$tmp/ref" >"$tmp/r1"
cat "$here/phase1.txt" "$here/phase2.txt" | "$tmp/ref" >"$tmp/r2"
cat "$here/phase1.txt" "$here/phase2.txt" "$here/phase3.txt" "$tmp/phase4.txt" | "$tmp/ref" >"$tmp/r3"
cat "$here/phase1.txt" "$here/phase2.txt" "$here/phase3.txt" | "$tmp/ref" >"$tmp/r3a"
cnt() { grep -c "^/home/$2/heart/zones " "$1" || true; }
counts="$(cnt "$tmp/r1" m1) $(cnt "$tmp/r1" m2) $(cnt "$tmp/r1" m3) $(cnt "$tmp/r2" m1) $(cnt "$tmp/r2" m2) $(cnt "$tmp/r2" m3) $(cnt "$tmp/r3a" m4) $(cnt "$tmp/r3a" m1)"
# the record count each output of phase 4 waits for
awk '{n[$1]++} END {for (p in n) print p, n[p]}' "$tmp/r3" | sort >"$tmp/wait4.txt"

image=$(awk '$1 == "pinned" {print $2}' "$top/pwa/X2SDK_VERSION")
mkdir -p "$tmp/stage"
cp "$tmp/phase4.txt" "$tmp/wait4.txt" "$here/phase1.txt" "$here/phase2.txt" "$here/phase3.txt" "$here/check-remote.sh" "$tmp/stage/"
tar -C "$tmp/stage" -cf - phase1.txt phase2.txt phase3.txt phase4.txt wait4.txt check-remote.sh |
    ssh "$host" 'rm -rf /var/lib/x2heart/check/zones && mkdir -p /var/lib/x2heart/check/zones && tar -C /var/lib/x2heart/check/zones -xf -'
ssh "$host" bash -s -- "$image" $counts >"$tmp/out" 2>"$tmp/err" <<'REMOTE' || { cat "$tmp/err"; bad "check-remote"; }
set -euo pipefail
image="$1"; shift
tsc=$(cat /sys/devices/system/cpu/cpu0/tsc_freq_khz 2>/dev/null ||
      journalctl -k -b 0 --no-pager | grep -oP 'tsc: (Refined TSC clocksource calibration|Detected) \K[0-9.]+(?= MHz)' |
          tail -1 | awk '{printf "%d", $1*1000}')
podman rm -f x2heart-zones-check >/dev/null 2>&1 || true
podman run --rm --name x2heart-zones-check --memory=1500m --shm-size=1g -e X2TSCFREQKHZ="$tsc" \
    -v /var/lib/x2heart/check/zones:/t:ro -v /var/lib/x2heart/proc/zones:/opt/zones:ro \
    "$image" bash /t/check-remote.sh "$@"
REMOTE
sed 's/^/  /' "$tmp/err" | grep -v '^  $' | tail -20

sed -n '/^== output$/,/^== end$/p' "$tmp/out" | sed '1d;$d' | sort -s -k1,1 >"$tmp/got"
sort -s -k1,1 "$tmp/r3" >"$tmp/want"
if diff "$tmp/want" "$tmp/got" >"$tmp/diff"; then
    ok "zones and alerts of m1-m4 and 15 of g001-g750 equal a run that never stopped: $(wc -l <"$tmp/want") records, each once"
else
    bad "the outputs differ from the reference (< want, > got):"
    head -40 "$tmp/diff"
fi
for s in zones alerts; do
    for u in m1 m2 m3 m4; do
        printf '%s ' "$u/$s:$(grep -c "^/home/$u/heart/$s " "$tmp/got" || true)"
    done
done
echo
sed -n '/^== log$/,$p' "$tmp/out" | grep -v ckpt_resume | sed '1d;s/^/  /'
resumed=$(grep -E '^zones\.ckpt_resume +stream:/home/m1/heart/hr +seq:[1-9]' "$tmp/out" | head -1 || true)
[ -n "$resumed" ] && ok "zones resumed from a checkpoint: $resumed" || bad "no resume of m1's hr from a checkpoint"
grep -q '^zones\.new_member .*user:m4' "$tmp/out" && ok "m4's floor mark restarted zones" || bad "no zones.new_member for m4"
sed -n 's/^== rss /  zones memory (RSS): /p' "$tmp/out"
sed -n '/^== userproc$/,/^== /p' "$tmp/out" | grep '^name:' | sed 's/^/  /'
for i in 0 1 2 3; do
    started=$(grep -E "^zones\.start +shard:$i/4 " "$tmp/out" | tail -1 || true)
    [ -n "$started" ] && ok "shard $i/4 started: ${started#zones.start  }" || bad "no zones.start of shard $i/4"
done
drops=$(sed -n 's/^== shm_drop //p' "$tmp/out")
[ "$drops" = 0 ] && ok "no checkpoint dropped as larger than the ring" || bad "$drops shm_drop lines in the log"
anchor=$(sed -n 's/^== anchor //p' "$tmp/out")
[ "$anchor" = 0 ] && ok "no anchor stream holds a record" || bad "the anchors hold '$anchor' records"
[ "$fail" = 0 ] && echo "check: zones passes" || echo "check: zones FAILS"
exit "$fail"
