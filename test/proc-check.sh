#!/bin/bash
# Check the userproc proc/<name>/ (calories, recovery, summary) in a throwaway X2 on the demo
# server:
#   test/proc-check.sh <name> [--no-build]
# 1. Run test/<name>/rule_test.cpp, the rules with no X2, on this machine.
# 2. Build <name> with scripts/build-proc.sh (skipped with --no-build).
# 3. Fold test/<name>/phase1-3.txt through test/<name>/ref.cpp into the output of a run
#    that never stopped.
# 4. In a container of the pinned x2sdk image (podman run --rm, removed at the end), run
#    test/proc-check-remote.sh: one X2, <name> as a userproc over the members of phase 1,
#    a stop, phase 2 written while it is stopped, a start, and m4 brought in by a floor
#    mark in phase 3.
# 5. Check that every member's <out> stream holds the reference's records, in order, each
#    once; that <name> resumed m1's <resume> stream from a checkpoint and restarted for m4;
#    and that it wrote nothing to its anchor.
# X2HOST names the server (root@2.29.187.39); PROC_CHECK_RESUME names the <resume> input (hr);
# PROC_CHECK_OUT names the members' output stream (<name>).
set -euo pipefail
name="${1:?usage: test/proc-check.sh <name> [--no-build]}"
top="$(cd "$(dirname "$0")/.." && pwd)"
host="${X2HOST:-root@2.29.187.39}"
here="$top/test/$name"
out="${PROC_CHECK_OUT:-$name}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail=0
ok() { echo "ok   $*"; }
bad() { echo "FAIL $*"; fail=1; }

cc() { g++ -std=c++17 -O1 -Wall -I"$top/proc/lib" -o "$1" "$2" "$top/proc/$name/rule.cpp" "$top/proc/lib/json.cpp"; }
cc "$tmp/rule_test" "$here/rule_test.cpp"
"$tmp/rule_test" && ok "rule_test" || bad "rule_test"
cc "$tmp/ref" "$here/ref.cpp"

if [ "${2:-}" != "--no-build" ]; then
    "$top/scripts/build-proc.sh" "$name" >"$tmp/build.log" 2>&1 || { tail -30 "$tmp/build.log"; exit 1; }
    ok "build-proc $name"
fi

cat "$here/phase1.txt" | "$tmp/ref" >"$tmp/r1"
cat "$here/phase1.txt" "$here/phase2.txt" | "$tmp/ref" >"$tmp/r2"
cat "$here/phase1.txt" "$here/phase2.txt" "$here/phase3.txt" | "$tmp/ref" >"$tmp/r3"
# the <stream>=<count> list of the outputs of reference $1
waits() { awk '{n[$1]++} END {for (s in n) printf "%s%s=%d", (i++ ? "," : ""), s, n[s]}' "$1"; }

image=$(awk '$1 == "pinned" {print $2}' "$top/pwa/X2SDK_VERSION")
(cd "$tmp" && cp "$here"/phase{1,2,3}.txt "$top/test/proc-check-remote.sh" . &&
    tar -cf - phase1.txt phase2.txt phase3.txt proc-check-remote.sh) |
    ssh "$host" "rm -rf /var/lib/x2heart/check/$name && mkdir -p /var/lib/x2heart/check/$name && tar -C /var/lib/x2heart/check/$name -xf -"
ssh "$host" bash -s -- "$name" "$image" "$out" "$(waits "$tmp/r1")" "$(waits "$tmp/r2")" "$(waits "$tmp/r3")" \
    >"$tmp/out" 2>"$tmp/err" <<'REMOTE' || { cat "$tmp/err"; bad "check-remote"; }
set -euo pipefail
name="$1" image="$2"; shift 2
tsc=$(cat /sys/devices/system/cpu/cpu0/tsc_freq_khz 2>/dev/null ||
      journalctl -k -b 0 --no-pager | grep -oP 'tsc: (Refined TSC clocksource calibration|Detected) \K[0-9.]+(?= MHz)' |
          tail -1 | awk '{printf "%d", $1*1000}')
podman rm -f "x2heart-$name-check" >/dev/null 2>&1 || true
podman run --rm --name "x2heart-$name-check" --memory=1500m --shm-size=1g -e X2TSCFREQKHZ="$tsc" \
    -v "/var/lib/x2heart/check/$name:/t:ro" -v "/var/lib/x2heart/proc/$name:/opt/proc:ro" \
    "$image" bash /t/proc-check-remote.sh "$name" "$@"
REMOTE
sed 's/^/  /' "$tmp/err" | grep -v '^  $' | tail -20

sed -n '/^== output$/,/^== end$/p' "$tmp/out" | sed '1d;$d' | sort -s -k1,1 >"$tmp/got"
sort -s -k1,1 "$tmp/r3" >"$tmp/want"
if diff "$tmp/want" "$tmp/got" >"$tmp/diff"; then
    ok "the $out streams of m1-m4 equal a run that never stopped: $(wc -l <"$tmp/want") records, each once"
else
    bad "the outputs differ from the reference (< want, > got):"
    head -40 "$tmp/diff"
fi
for u in m1 m2 m3 m4; do
    printf '%s ' "$u/$out:$(grep -c "^/home/$u/heart/$out " "$tmp/got" || true)"
done
echo
sed -n '/^== log$/,$p' "$tmp/out" | grep -v ckpt_resume | sed '1d;s/^/  /'
resume="${PROC_CHECK_RESUME:-hr}"
resumed=$(grep -E "^$name\.ckpt_resume +stream:/home/m1/heart/$resume +seq:[1-9]" "$tmp/out" | head -1 || true)
[ -n "$resumed" ] && ok "$name resumed from a checkpoint: $resumed" || bad "no resume of m1's $resume from a checkpoint"
grep -q "^$name\.new_member .*user:m4" "$tmp/out" && ok "m4's floor mark restarted $name" || bad "no $name.new_member for m4"
sed -n "s/^== rss /  $name memory (RSS): /p" "$tmp/out"
anchor=$(sed -n 's/^== anchor //p' "$tmp/out")
[ "$anchor" = 0 ] && ok "the anchor stream holds nothing" || bad "the anchor holds '$anchor' records"
[ "$fail" = 0 ] && echo "check: $name passes" || echo "check: $name FAILS"
exit "$fail"
