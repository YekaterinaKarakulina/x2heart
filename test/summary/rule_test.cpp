// Check the rules of the summary userproc (proc/summary/rule.cpp) with no X2:
// test/summary/check.sh compiles this file with the rules and runs it.
#include "../../proc/summary/rule.h"

#include <cstdio>
#include <string>
#include <vector>

using namespace summary_rule;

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

static std::string Join(const Out &out) {
    std::string ret;
    for (const auto &rec : out) {
        ret += rec.first + " " + rec.second + "\n";
    }
    return ret;
}

static const char *kDir = "/home/a/heart";
static const char *kOther = "/home/b/heart";

static void In(State &st, const char *dir, const char *kind, const std::string &text, Out &out, double since = 0) {
    OnInput(st, dir, kind, text, since, true, out);
}

static std::string Session(const char *sess, long long beg, long long end, const char *kind = "workout") {
    char buf[300];
    std::snprintf(buf, sizeof buf, "{\"sess\":\"%s\",\"kind\":\"%s\",\"club\":\"c\",\"dev\":\"d\",\"beg\":%lld,\"end\":%s}", sess,
                  kind, beg, end < 0 ? "null" : std::to_string(end).c_str());
    return buf;
}

static std::string Zones(const char *sess, long long t, int bpm, int zone) {
    char buf[300];
    std::snprintf(buf, sizeof buf,
                  "{\"sess\":\"%s\",\"t\":%lld,\"bpm\":%d,\"pct\":50,\"zone\":%s,\"hr_max\":200,\"hr_max_src\":\"limits\",\"src\":\"zones-v1\"}",
                  sess, t, bpm, zone < 0 ? "null" : std::to_string(zone).c_str());
    return buf;
}

static std::string Calories(const char *sess, long long t, double rate, double kcal) {
    char buf[300];
    std::snprintf(buf, sizeof buf, "{\"sess\":\"%s\",\"t\":%lld,\"kcal_min\":%g,\"kcal\":%g,\"src\":\"calories-keytel-v1\"}", sess, t,
                  rate, kcal);
    return buf;
}

static std::string Recovery(const char *sess, long long t, int drop) {
    char buf[300];
    std::snprintf(buf, sizeof buf, "{\"sess\":\"%s\",\"t\":%lld,\"peak_bpm\":170,\"bpm_60s\":%d,\"drop_60s\":%d,\"src\":\"recovery-v1\"}",
                  sess, t, 170 - drop, drop);
    return buf;
}

// The clock, which another member's record moves.
static void Tick(State &st, long long t, Out &out, double since = 0) {
    In(st, kOther, "zones", Zones("other", t, 0, -1), out, since);
}

// Workout w1 of member a: a session from 1000 s to 1150 s (s = 1000 ms), one zones record
// a second from 1000 s to 1149 s: 30 s at 100 bpm in zone 1, 60 s at 150 in zone 3, 60 s
// at 170 in zone 4; calories at 1060 s and 1120 s; a recovery record.
static void Workout1(State &st, Out &out) {
    In(st, kDir, "session", Session("w1", 1000000, -1), out);
    for (int s = 1000; s < 1150; s++) {
        int bpm = s < 1030 ? 100 : s < 1090 ? 150 : 170;
        int zone = s < 1030 ? 1 : s < 1090 ? 3 : 4;
        In(st, kDir, "zones", Zones("w1", s * 1000LL, bpm, zone), out);
        if (s == 1060) {
            In(st, kDir, "calories", Calories("w1", 1060000, 8, 8), out);
        }
        if (s == 1120) {
            In(st, kDir, "calories", Calories("w1", 1120000, 12, 20), out);
        }
    }
    In(st, kDir, "recovery", Recovery("w1", 1100000, 40), out);
    In(st, kDir, "session", Session("w1", 1000000, 1150000), out);
}

// zone_s: zone 1 counts the dt of 1001-1029 s (29 s; the first record has no dt), zone 3
// 60 s, zone 4 60 s; trimp = (29 + 3*60 + 4*60)/60 = 7.48; bpm_avg = (30*100 + 60*150 +
// 60*170)/150 = 148; kcal = 20 + 12 * 29/60 (the tail 1120-1149 s) = 25.8.
static const char *kW1 =
    "/home/a/heart {\"sess\":\"w1\",\"beg\":1000000,\"end\":1150000,\"zone_s\":[29,0,60,60,0],\"bpm_avg\":148,"
    "\"bpm_max\":170,\"kcal\":25.8,\"trimp\":7.5,\"drop_60s\":40,\"ended\":\"session\",\"src\":\"summary-v1\"}\n";

int main() {
    // one record 2 minutes after the session's end, with the zones, the kcal tail and the drop
    {
        State st;
        Out out;
        Workout1(st, out);
        Tick(st, 1269999, out);
        Eq(Join(out), "", "nothing before the 2 minutes after the end");
        Tick(st, 1270000, out);
        Eq(Join(out), kW1, "the summary record");
        out.clear();
        In(st, kDir, "zones", Zones("w1", 1150000, 170, 4), out);
        In(st, kDir, "session", Session("w1", 1000000, 1150000), out);
        Tick(st, 9000000, out);
        Eq(Join(out), "", "late records of a closed workout write nothing");
    }
    // a snapshot taken mid-workout restores the state: the same record
    {
        State st;
        Out out;
        Workout1(st, out);
        State back;
        back.members[kDir];
        back.members[kOther];
        for (const std::string &rec : SnapOf(st)) {
            Check(FromSnap(back, rec, false), "snapshot record restores: " + rec);
        }
        Tick(back, 1270000, out);
        Eq(Join(out), kW1, "the record after a snapshot");
        State none;
        int n = 0;
        for (const std::string &rec : SnapOf(st)) {
            n += FromSnap(none, rec, false) ? 1 : 0;
        }
        Check(n == 1 && none.members.empty(), "a member summary does not follow is passed over");
    }
    // a workout whose session never ends closes 30 minutes after its last record
    {
        State st;
        Out out;
        In(st, kDir, "session", Session("w2", 1000000, -1), out);
        for (int s = 1000; s < 1010; s++) {
            In(st, kDir, "zones", Zones("w2", s * 1000LL, 120, 2), out);
        }
        Tick(st, 1009000 + 30 * 60000 - 1, out);
        Eq(Join(out), "", "open within 30 minutes");
        Tick(st, 1009000 + 30 * 60000, out);
        Eq(Join(out),
           "/home/a/heart {\"sess\":\"w2\",\"beg\":1000000,\"end\":1009000,\"zone_s\":[0,9,0,0,0],\"bpm_avg\":120,"
           "\"bpm_max\":120,\"kcal\":null,\"trimp\":0.3,\"drop_60s\":null,\"ended\":\"timeout\",\"src\":\"summary-v1\"}\n",
           "the timeout record");
    }
    // a workout with no session record, no max heart rate and a gap; a morning measurement
    {
        State st;
        Out out;
        In(st, kDir, "zones", Zones("w3", 1000000, 90, -1), out);
        In(st, kDir, "zones", Zones("w3", 1001000, 0, -1), out);
        In(st, kDir, "zones", Zones("w3", 1002000, 110, -1), out);
        In(st, kDir, "session", Session("m1", 1000000, -1, "morning"), out);
        In(st, kDir, "zones", Zones("m1", 1000000, 60, -1), out);
        In(st, kDir, "session", Session("m1", 1000000, 1180000, "morning"), out);
        Tick(st, 1002000 + 30 * 60000, out);
        Eq(Join(out),
           "/home/a/heart {\"sess\":\"w3\",\"beg\":1000000,\"end\":1002000,\"zone_s\":null,\"bpm_avg\":100,"
           "\"bpm_max\":110,\"kcal\":null,\"trimp\":null,\"drop_60s\":null,\"ended\":\"timeout\",\"src\":\"summary-v1\"}\n",
           "no zones with no max; no morning summary");
    }
    // a gap above 5 s counts no time; a session with no heart rate writes nothing
    {
        State st;
        Out out;
        In(st, kDir, "zones", Zones("w4", 1000000, 150, 3), out);
        In(st, kDir, "zones", Zones("w4", 1006000, 150, 3), out);
        In(st, kDir, "zones", Zones("w4", 1007000, 150, 3), out);
        In(st, kDir, "session", Session("w5", 1000000, 1001000), out);
        Tick(st, 1007000 + 30 * 60000, out);
        Eq(Join(out),
           "/home/a/heart {\"sess\":\"w4\",\"beg\":1000000,\"end\":1007000,\"zone_s\":[0,0,1,0,0],\"bpm_avg\":150,"
           "\"bpm_max\":150,\"kcal\":null,\"trimp\":0.1,\"drop_60s\":null,\"ended\":\"timeout\",\"src\":\"summary-v1\"}\n",
           "the gap and the empty session");
    }
    // a workout that began before -since writes nothing; one that began at it does
    {
        State st;
        Out out;
        Workout1(st, out);
        Tick(st, 1270000, out, 1000001);
        Eq(Join(out), "", "before since");
        State st2;
        Workout1(st2, out);
        Tick(st2, 1270000, out, 1000000);
        Eq(Join(out), kW1, "at since");
    }
    // the streams come in another order: recovery, calories and the session's end first,
    // while another member moves the clock; the workout waits until the member's zones
    // reach 10 s before the end
    {
        State st;
        Out out;
        In(st, kDir, "recovery", Recovery("w1", 1100000, 40), out);
        In(st, kDir, "recovery", Recovery("w1", 1050000, 30), out);
        In(st, kDir, "calories", Calories("w1", 1120000, 12, 20), out);
        In(st, kDir, "calories", Calories("w1", 1060000, 8, 8), out);
        In(st, kDir, "session", Session("w1", 1000000, 1150000), out);
        Tick(st, 1400000, out);
        Eq(Join(out), "", "no close before the member's zones reach the end");
        for (int s = 1000; s < 1140; s++) {
            int bpm = s < 1030 ? 100 : s < 1090 ? 150 : 170;
            int zone = s < 1030 ? 1 : s < 1090 ? 3 : 4;
            In(st, kDir, "zones", Zones("w1", s * 1000LL, bpm, zone), out);
        }
        Eq(Join(out), "", "zones at 1139 s are 11 s short of the end");
        In(st, kDir, "zones", Zones("w1", 1140000, 170, 4), out);
        Eq(Join(out),
           "/home/a/heart {\"sess\":\"w1\",\"beg\":1000000,\"end\":1150000,\"zone_s\":[29,0,60,51,0],\"bpm_avg\":147,"
           "\"bpm_max\":170,\"kcal\":24,\"trimp\":6.9,\"drop_60s\":40,\"ended\":\"session\",\"src\":\"summary-v1\"}\n",
           "the record once the zones reach the end, with the latest recovery and calories");
    }
    // a strap that stopped before the session's end: the record 30 minutes after the end
    {
        State st;
        Out out;
        Workout1(st, out);
        In(st, kDir, "session", Session("w1", 1000000, 1200000), out);
        Tick(st, 1200000 + 30 * 60000 - 1, out);
        Eq(Join(out), "", "waits for zones up to 30 minutes after the end");
        Tick(st, 1200000 + 30 * 60000, out);
        Check(Join(out).find("\"end\":1200000,") != std::string::npos && Join(out).find("\"ended\":\"session\"") != std::string::npos,
              "the record 30 minutes after the end: " + Join(out));
    }
    std::printf("rule_test: %d checks, %d failed\n", n_check, n_fail);
    return n_fail ? 1 : 0;
}
