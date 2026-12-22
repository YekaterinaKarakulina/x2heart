// Check the rules of the trimp userproc (proc/trimp/rule.cpp) with no X2:
// test/trimp/check.sh compiles this file with the rules and runs it.
#include "../../proc/trimp/rule.h"

#include <cstdio>
#include <string>

using namespace trimp_rule;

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
static const long long kDay = 86400000;
// 2025-12-20 00:00 UTC, day 20442 since the epoch
static const long long kD0 = 20442 * kDay;

// A summary record of a workout of 40 minutes that begins at BEG; TRIMP < 0 writes null.
static std::string Summary(const char *sess, long long beg, double trimp) {
    char tr[40];
    if (trimp < 0) {
        std::snprintf(tr, sizeof tr, "null");
    } else {
        std::snprintf(tr, sizeof tr, "%g", trimp);
    }
    char buf[400];
    std::snprintf(buf, sizeof buf,
                  "{\"sess\":\"%s\",\"beg\":%lld,\"end\":%lld,\"zone_s\":null,\"bpm_avg\":130,\"bpm_max\":160,"
                  "\"kcal\":300,\"trimp\":%s,\"drop_60s\":null,\"ended\":\"session\",\"src\":\"summary-v1\"}",
                  sess, beg, beg + 40 * 60000, tr);
    return buf;
}

static std::string Load(const char *dir, const char *sess, const char *day, const char *trimp, const char *week) {
    return std::string(dir) + " {\"sess\":\"" + sess + "\",\"day\":\"" + day + "\",\"trimp\":" + trimp +
           ",\"trimp_7d\":" + week + ",\"src\":\"trimp-edwards-v1\"}\n";
}

int main() {
    // the calendar
    Eq(DateOf(DayOf(double(kD0))), "2025-12-20", "day 20442");
    Eq(DateOf(DayOf(double(kD0 - 1))), "2025-12-19", "the last ms of the day before");
    Eq(DateOf(0), "1970-01-01", "the epoch");
    Eq(DateOf(-1), "1969-12-31", "the day before the epoch");
    Eq(DateOf(11016), "2000-02-29", "a leap day");
    // a day's sum: two workouts of one day, the second record holds both
    {
        State st;
        Out out;
        OnSummary(st, kDir, Summary("w1", kD0 + 8 * 3600000, 40.5), 0, out);
        OnSummary(st, kDir, Summary("w2", kD0 + 18 * 3600000, 60.2), 0, out);
        Eq(Join(out),
           Load(kDir, "w1", "2025-12-20", "40.5", "40.5") + Load(kDir, "w2", "2025-12-20", "100.7", "100.7"),
           "two workouts of one day");
    }
    // the 7-day sum across a week boundary: day 0 counts on day 6, and drops out on day 7
    {
        State st;
        Out out;
        OnSummary(st, kDir, Summary("w0", kD0 + 10 * 3600000, 100), 0, out);
        OnSummary(st, kDir, Summary("w3", kD0 + 3 * kDay + 10 * 3600000, 50), 0, out);
        OnSummary(st, kDir, Summary("w6", kD0 + 6 * kDay + 23 * 3600000, 30), 0, out);
        OnSummary(st, kDir, Summary("w7", kD0 + 7 * kDay, 20), 0, out);
        Eq(Join(out),
           Load(kDir, "w0", "2025-12-20", "100", "100") + Load(kDir, "w3", "2025-12-23", "50", "150") +
               Load(kDir, "w6", "2025-12-26", "30", "180") + Load(kDir, "w7", "2025-12-27", "20", "100"),
           "the 7 days end on the workout's day");
        // a workout of 23:50 that ends past midnight counts on its first day
        out.clear();
        OnSummary(st, kDir, Summary("w6b", kD0 + 6 * kDay + 23 * 3600000 + 50 * 60000, 5), 0, out);
        Eq(Join(out), Load(kDir, "w6b", "2025-12-26", "35", "185"), "a late summary of the day before");
        // a summary of a day the 7 days no longer cover changes nothing
        out.clear();
        OnSummary(st, kDir, Summary("old", kD0 + 10 * 3600000, 9), 0, out);
        Eq(Join(out), "", "a summary older than the 7 days");
        // members keep their own sums
        OnSummary(st, kOther, Summary("b1", kD0 + 7 * kDay, 7), 0, out);
        Eq(Join(out), Load(kOther, "b1", "2025-12-27", "7", "7"), "another member");
    }
    // a null trimp (no zones) writes nothing and counts nothing
    {
        State st;
        Out out;
        OnSummary(st, kDir, Summary("n1", kD0, -1), 0, out);
        Eq(Join(out), "", "a null trimp writes nothing");
        OnSummary(st, kDir, Summary("w1", kD0 + 3600000, 12.3), 0, out);
        Eq(Join(out), Load(kDir, "w1", "2025-12-20", "12.3", "12.3"), "a null trimp counts nothing");
    }
    // the fold below -since: a workout that ended before it writes nothing, and counts
    {
        State st;
        Out out;
        long long since = kD0 + 2 * kDay;
        OnSummary(st, kDir, Summary("w0", kD0 + 3600000, 70), double(since), out);
        OnSummary(st, kDir, Summary("w1", since - 41 * 60000, 10), double(since), out);
        Eq(Join(out), "", "workouts that ended before -since write nothing");
        OnSummary(st, kDir, Summary("w2", since - 30 * 60000, 20), double(since), out);
        Eq(Join(out), Load(kDir, "w2", "2025-12-21", "30", "100"), "the first workout that ends after -since counts the fold");
    }
    // the snapshot restores the sums exactly
    {
        State st;
        Out out;
        OnSummary(st, kDir, Summary("w1", kD0, 0.1), 0, out);
        OnSummary(st, kDir, Summary("w2", kD0 + kDay, 0.2), 0, out);
        State back;
        back.members[kDir];
        for (const std::string &rec : SnapOf(st)) {
            Check(FromSnap(back, rec, false), "restore " + rec);
        }
        Check(back.members[kDir].day_sum == st.members[kDir].day_sum, "the restored sums equal the folded ones");
        State none;
        Check(!FromSnap(none, SnapOf(st)[0], false), "a member trimp does not follow is passed over");
        out.clear();
        OnSummary(back, kDir, Summary("w3", kD0 + kDay, 0.2), 0, out);
        Eq(Join(out), Load(kDir, "w3", "2025-12-21", "0.4", "0.5"), "the resume goes on from the restored sums");
    }
    std::printf("rule_test: %d checks, %d failed\n", n_check, n_fail);
    return n_fail ? 1 : 0;
}
