// Check the rules of the recovery userproc (proc/recovery/rule.cpp) with no X2:
// test/recovery/check.sh compiles this file with the rules and runs it.
#include "../../proc/recovery/rule.h"

#include <cstdio>
#include <string>
#include <vector>

using namespace recovery_rule;

static int n_fail = 0;
static int n_check = 0;

static void Check(bool ok, const std::string &what) {
    n_check++;
    if (!ok) {
        n_fail++;
        std::printf("FAIL %s\n", what.c_str());
    }
}

static void Eq(const std::string &got, const std::string &want, const std::string &what) {
    Check(got == want, what + "\n  got:  " + got + "\n  want: " + want);
}

static std::string Join(const std::vector<std::string> &out) {
    std::string ret;
    for (const std::string &s : out) {
        ret += s + "\n";
    }
    return ret;
}

static std::string Hr(const char *sess, long long t, int bpm, const char *contact = "true") {
    char buf[200];
    std::snprintf(buf, sizeof buf, "{\"sess\":\"%s\",\"t\":%lld,\"bpm\":%d,\"rr_ms\":[600],\"contact\":%s}", sess, t, bpm, contact);
    return buf;
}

// Feed one hr record a second from BEG to END s (END excluded) at BPM.
static void Run(Member &m, const char *sess, int beg, int end, int bpm, std::vector<std::string> &out, double since = 0) {
    for (int s = beg; s < end; s++) {
        OnHr(m, Hr(sess, s * 1000LL, bpm), since, out);
    }
}

static const char *kLimits = "{\"t\":1,\"by\":\"dr\",\"hr_max\":200,\"hr_cap\":null,\"rules\":[],\"text\":\"\"}";

// zone 4 starts at 160 bpm of the max 200
static void Load(Member &m, std::vector<std::string> &out) {
    Run(m, "s1", 0, 30, 150, out);  // zone 3
    Run(m, "s1", 30, 90, 165, out); // zone 4
    Run(m, "s1", 90, 91, 178, out); // the peak
    Run(m, "s1", 91, 101, 170, out); // the load ends at 100 s
}

int main() {
    // the drop in the 60 s after the last record in zone 4
    {
        Member m;
        std::vector<std::string> out;
        OnLimits(m, kLimits);
        Load(m, out);
        Run(m, "s1", 101, 160, 150, out);
        Eq(Join(out), "", "nothing before 60 s pass");
        Run(m, "s1", 160, 161, 131, out);
        Eq(Join(out), "{\"sess\":\"s1\",\"t\":100000,\"peak_bpm\":178,\"bpm_60s\":131,\"drop_60s\":47,\"src\":\"recovery-v1\"}\n", "the recovery record");
        out.clear();
        Run(m, "s1", 161, 300, 120, out);
        Eq(Join(out), "", "one record a load");
    }
    // a return to zone 4 within the 60 s continues the load
    {
        Member m;
        std::vector<std::string> out;
        OnLimits(m, kLimits);
        Load(m, out);
        Run(m, "s1", 101, 130, 150, out);
        Run(m, "s1", 130, 150, 180, out); // back in zone 4: the load ends at 149 s
        Run(m, "s1", 150, 209, 140, out);
        Eq(Join(out), "", "no record 60 s after the first end");
        Run(m, "s1", 209, 210, 128, out);
        Eq(Join(out), "{\"sess\":\"s1\",\"t\":149000,\"peak_bpm\":180,\"bpm_60s\":128,\"drop_60s\":52,\"src\":\"recovery-v1\"}\n", "the load that went on");
    }
    // a stretch under 30 s is no load; a missing record at 60 s gives none; zone 4 at 60 s gives none
    {
        Member m;
        std::vector<std::string> out;
        OnLimits(m, kLimits);
        Run(m, "s1", 0, 20, 170, out); // 19 s in zone 4
        Run(m, "s1", 20, 100, 140, out);
        Eq(Join(out), "", "a short stretch is no load");
        Run(m, "s1", 100, 140, 170, out); // ends at 139 s
        Run(m, "s1", 140, 150, 140, out);
        Run(m, "s1", 150, 160, 0, out);    // no heart rate: no end, no measure
        OnHr(m, Hr("s1", 206000, 140), 0, out); // 67 s after the end
        Eq(Join(out), "", "no record within 5 s of the minute: none");
        Run(m, "s1", 300, 340, 170, out); // ends at 339 s
        Run(m, "s1", 340, 399, 150, out);
        Run(m, "s1", 399, 440, 170, out); // zone 4 again at 60 s
        Eq(Join(out), "", "a new load at the minute: none");
        Run(m, "s1", 440, 500, 150, out);
        Eq(Join(out), "{\"sess\":\"s1\",\"t\":439000,\"peak_bpm\":170,\"bpm_60s\":150,\"drop_60s\":20,\"src\":\"recovery-v1\"}\n", "the new load counts");
    }
    // no max: nothing; the estimate 220 - age and the member's bounds; a new session
    {
        Member m;
        std::vector<std::string> out;
        Load(m, out);
        Run(m, "s1", 101, 200, 120, out);
        Eq(Join(out), "", "no max, no record");
        OnProfile(m, "{\"t\":1,\"age\":40,\"zone_pct\":[50,60,70,90,95]}"); // zone 4 at 162 of 180
        Check(Zone(m, 161) == 3 && Zone(m, 162) == 4, "the member's bounds on the estimate");
        Run(m, "s2", 0, 40, 165, out);
        Run(m, "s3", 40, 120, 120, out);
        Eq(Join(out), "", "a new session drops the load");
    }
    // since; a snapshot restores the state exactly
    {
        Member m;
        std::vector<std::string> out;
        OnLimits(m, kLimits);
        Load(m, out);
        Run(m, "s1", 101, 161, 140, out, 200000);
        Eq(Join(out), "", "nothing below since");
        Member a, b;
        std::string dir;
        Load(m, out);
        Check(FromSnap(SnapOf("/home/u/heart", m), dir, a) && dir == "/home/u/heart", "the snapshot reads back");
        Eq(SnapOf("/home/u/heart", a), SnapOf("/home/u/heart", m), "the snapshot keeps every field");
        b = m;
        std::vector<std::string> oa, ob;
        Run(a, "s1", 101, 200, 140, oa);
        Run(b, "s1", 101, 200, 140, ob);
        Eq(Join(oa), Join(ob), "a restored member writes what the running one writes");
        Check(oa.size() == 1, "one record after the restore");
    }
    std::printf("%d checks, %d failed\n", n_check, n_fail);
    return n_fail ? 1 : 0;
}
