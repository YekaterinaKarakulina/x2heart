#!/bin/bash
# Check the zones userproc in a throwaway X2 on the demo server:
#   test/zones/check.sh [--no-build]
# 1. Run test/zones/rule_test.cpp, the rules with no X2, on this machine.
# 2. Build zones with scripts/build-proc.sh (skipped with --no-build).
# 3. Fold phase1-3.txt through test/zones/ref.cpp into the output of a run that never stopped.
# 4. In a container of the pinned x2sdk image (podman run --rm, removed at the end), run
#    check-remote.sh: one X2, zones as a userproc over m1-m3, a stop, phase 2 written while
#    it is stopped, a start, and m4 brought in by a floor mark.
# 5. Check that every zones and alerts stream holds the reference's records, in order, each
#    once; that zones restarted once, for m4; and that it wrote nothing to its anchor.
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

cat "$here/phase1.txt" | "$tmp/ref" >"$tmp/r1"
cat "$here/phase1.txt" "$here/phase2.txt" | "$tmp/ref" >"$tmp/r2"
cat "$here/phase1.txt" "$here/phase2.txt" "$here/phase3.txt" | "$tmp/ref" >"$tmp/r3"
cnt() { grep -c "^/home/$2/heart/zones " "$1" || true; }
counts="$(cnt "$tmp/r1" m1) $(cnt "$tmp/r1" m2) $(cnt "$tmp/r1" m3) $(cnt "$tmp/r2" m1) $(cnt "$tmp/r2" m2) $(cnt "$tmp/r2" m3) $(cnt "$tmp/r3" m4) $(cnt "$tmp/r3" m1)"

image=$(awk '$1 == "pinned" {print $2}' "$top/pwa/X2SDK_VERSION")
tar -C "$here" -cf - phase1.txt phase2.txt phase3.txt check-remote.sh |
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
    ok "zones and alerts of m1-m4 equal a run that never stopped: $(wc -l <"$tmp/want") records, each once"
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
anchor=$(sed -n 's/^== anchor //p' "$tmp/out")
[ "$anchor" = 0 ] && ok "the anchor stream holds nothing" || bad "the anchor holds '$anchor' records"
[ "$fail" = 0 ] && echo "check: zones passes" || echo "check: zones FAILS"
exit "$fail"
