// Check the rules of the calories userproc (proc/calories/rule.cpp) with no X2:
// test/calories/check.sh compiles this file with the rules and runs it.
#include "../../proc/calories/rule.h"

#include <cmath>
#include <cstdio>
#include <string>
#include <vector>

using namespace calories_rule;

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

static const char *kMale = "{\"t\":1,\"age\":40,\"kg\":80,\"sex\":\"m\",\"hr_rest\":60}";

int main() {
    // Keytel's equations: male, female, and their mean for an unknown sex
    {
        Member m;
        OnProfile(m, kMale);
        Check(std::fabs(KcalMin(m, 150) - 15.1793) < 0.001, "male 80 kg 40 y at 150 bpm: " + std::to_string(KcalMin(m, 150)));
        OnProfile(m, "{\"t\":1,\"age\":30,\"kg\":60,\"sex\":\"f\"}");
        Check(std::fabs(KcalMin(m, 150) - 9.8756) < 0.001, "female 60 kg 30 y at 150 bpm: " + std::to_string(KcalMin(m, 150)));
        OnProfile(m, "{\"t\":1,\"age\":30,\"kg\":60}");
        Member f = m, mm = m;
        f.sex = "f";
        mm.sex = "m";
        Check(std::fabs(KcalMin(m, 150) - (KcalMin(f, 150) + KcalMin(mm, 150)) / 2) < 1e-9, "no sex: the mean of the two");
        Check(KcalMin(m, 20) == 0, "the rate stays at or above 0");
        OnProfile(m, "{\"t\":1,\"age\":30,\"sex\":\"f\"}");
        Check(KcalMin(m, 150) == -1, "no weight: no rate");
    }
    // one record a minute since the session's first hr record
    {
        Member m;
        std::vector<std::string> out;
        OnProfile(m, kMale);
        Run(m, "s1", 10, 70, 150, out);
        Eq(Join(out), "", "nothing before the first minute ends");
        Run(m, "s1", 70, 131, 150, out);
        Eq(Join(out),
           "{\"sess\":\"s1\",\"t\":70000,\"kcal_min\":15.2,\"kcal\":15.2,\"src\":\"calories-keytel-v1\"}\n"
           "{\"sess\":\"s1\",\"t\":130000,\"kcal_min\":15.2,\"kcal\":30.4,\"src\":\"calories-keytel-v1\"}\n",
           "a record at each minute mark");
    }
    // a gap of more than 5 s and a heart rate of 0 count nothing; a new session starts at 0
    {
        Member m;
        std::vector<std::string> out;
        OnProfile(m, kMale);
        Run(m, "s1", 0, 30, 150, out);
        OnHr(m, Hr("s1", 40000, 150), 0, out); // a 10 s gap
        Run(m, "s1", 41, 50, 0, out);          // no contact
        OnHr(m, Hr("s1", 50000, 150, "false"), 0, out);
        Run(m, "s1", 51, 61, 150, out);
        // counted: 0-29 (29 s) and 51-60 (9 s, the record at 51 follows one with no heart rate)
        double want = std::floor(KcalMin(m, 150) * 38 / 60 * 10 + 0.5) / 10;
        char buf[200];
        std::snprintf(buf, sizeof buf, "{\"sess\":\"s1\",\"t\":60000,\"kcal_min\":%g,\"kcal\":%g,\"src\":\"calories-keytel-v1\"}\n", want, want);
        Eq(Join(out), buf, "gaps count nothing");
        out.clear();
        Run(m, "s2", 100, 161, 150, out);
        Eq(Join(out), "{\"sess\":\"s2\",\"t\":160000,\"kcal_min\":15.2,\"kcal\":15.2,\"src\":\"calories-keytel-v1\"}\n", "a new session starts at 0");
    }
    // a member with no weight or age gets no record; a skipped minute divides kcal_min
    {
        Member m;
        std::vector<std::string> out;
        Run(m, "s1", 0, 130, 150, out);
        Eq(Join(out), "", "no profile, no record");
        OnProfile(m, kMale);
        Run(m, "s1", 130, 150, 150, out);
        OnHr(m, Hr("s1", 250000, 150), 0, out);
        Eq(Join(out), "{\"sess\":\"s1\",\"t\":240000,\"kcal_min\":2.5,\"kcal\":5.1,\"src\":\"calories-keytel-v1\"}\n",
           "the energy of 20 s over the two minutes since the last mark");
    }
    // since: the history folds into the state and emits nothing
    {
        Member m;
        std::vector<std::string> out;
        OnProfile(m, kMale);
        Run(m, "s1", 0, 100, 150, out, 100000);
        Eq(Join(out), "", "nothing below since");
        Run(m, "s1", 100, 121, 150, out, 100000);
        Eq(Join(out), "{\"sess\":\"s1\",\"t\":120000,\"kcal_min\":15.2,\"kcal\":30.4,\"src\":\"calories-keytel-v1\"}\n", "the total counts the history");
    }
    // a snapshot restores the state exactly
    {
        Member m, a, b;
        std::vector<std::string> out, oa, ob;
        OnProfile(m, "{\"t\":1,\"age\":33,\"kg\":71.3}");
        for (int s = 0; s < 90; s++) {
            OnHr(m, Hr("s1", s * 1013LL, 120 + s % 37), 0, out);
        }
        std::string dir;
        Check(FromSnap(SnapOf("/home/u/heart", m), dir, a) && dir == "/home/u/heart", "the snapshot reads back");
        Eq(SnapOf("/home/u/heart", a), SnapOf("/home/u/heart", m), "the snapshot keeps every field");
        b = m;
        for (int s = 90; s < 400; s++) {
            OnHr(a, Hr("s1", s * 1013LL, 120 + s % 37), 0, oa);
            OnHr(b, Hr("s1", s * 1013LL, 120 + s % 37), 0, ob);
        }
        Eq(Join(oa), Join(ob), "a restored member writes what the running one writes");
        Check(oa.size() == 5, "five minute marks");
    }
    std::printf("%d checks, %d failed\n", n_check, n_fail);
    return n_fail ? 1 : 0;
}
