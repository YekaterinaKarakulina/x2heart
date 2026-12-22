// Check the rules of the zones userproc (proc/zones/rule.cpp) with no X2:
// test/zones/rule_test.sh compiles this file with the rules and runs it.
#include "../../proc/zones/rule.h"

#include <cstdio>
#include <string>
#include <vector>

using namespace zones_rule;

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

// The records OUT holds on output O, joined by newlines.
static std::string On(const std::vector<Emit> &out, Emit::Out o) {
    std::string ret;
    for (const Emit &e : out) {
        if (e.out == o) {
            ret += e.json + "\n";
        }
    }
    return ret;
}

static std::string Hr(const char *sess, long long t, int bpm, const char *contact = "true") {
    char buf[200];
    std::snprintf(buf, sizeof buf, "{\"sess\":\"%s\",\"t\":%lld,\"bpm\":%d,\"rr_ms\":[600],\"contact\":%s}", sess, t, bpm, contact);
    return buf;
}

int main() {
    // a doctor's max and cap; the default zone bounds
    {
        Member m;
        std::vector<Emit> out;
        OnLimits(m, "{\"t\":1,\"by\":\"dr\",\"hr_max\":170,\"hr_cap\":140,\"rules\":[\"no_intervals\"],\"text\":\"cap 140\"}");
        OnHr(m, Hr("s1", 1000, 100), 0, out);
        Eq(On(out, Emit::Zones), "{\"sess\":\"s1\",\"t\":1000,\"bpm\":100,\"pct\":59,\"zone\":1,\"hr_max\":170,\"hr_max_src\":\"limits\",\"src\":\"zones-v1\"}\n", "zone by the doctor's max");
        out.clear();
        OnHr(m, Hr("s1", 1500, 101), 0, out);
        Check(out.empty(), "one zones record a second");
        OnHr(m, Hr("s1", 2000, 150), 0, out);
        Eq(On(out, Emit::Alerts), "{\"sess\":\"s1\",\"t\":2000,\"kind\":\"over_cap\",\"bpm\":150,\"cap\":140,\"src\":\"zones-v1\"}\n", "over_cap starts");
        out.clear();
        OnHr(m, Hr("s1", 3000, 175), 0, out);
        Eq(On(out, Emit::Alerts), "", "over_cap goes on above the max");
        OnHr(m, Hr("s1", 4000, 120), 0, out);
        OnHr(m, Hr("s1", 5000, 145), 0, out);
        Eq(On(out, Emit::Alerts), "{\"sess\":\"s1\",\"t\":5000,\"kind\":\"over_cap\",\"bpm\":145,\"cap\":140,\"src\":\"zones-v1\"}\n", "over_cap starts again");
        Check(On(out, Emit::Zones).find("\"pct\":85,\"zone\":4") != std::string::npos, "zone 4 at 85 %: " + On(out, Emit::Zones));
    }
    // no limits: the estimate 220 - age; the member's own bounds
    {
        Member m;
        std::vector<Emit> out;
        OnProfile(m, "{\"t\":1,\"age\":40,\"kg\":80,\"sex\":\"f\",\"zone_pct\":[55,65,75,85,95]}");
        OnHr(m, Hr("s1", 1000, 117), 0, out);
        Eq(On(out, Emit::Zones), "{\"sess\":\"s1\",\"t\":1000,\"bpm\":117,\"pct\":65,\"zone\":2,\"hr_max\":180,\"hr_max_src\":\"estimate\",\"src\":\"zones-v1\"}\n", "estimate and own bounds");
        out.clear();
        OnHr(m, Hr("s1", 2000, 185), 0, out);
        Eq(On(out, Emit::Alerts), "{\"sess\":\"s1\",\"t\":2000,\"kind\":\"over_max\",\"bpm\":185,\"hr_max\":180,\"src\":\"zones-v1\"}\n", "over_max on the estimate");
        out.clear();
        OnProfile(m, "{\"t\":2,\"age\":40,\"zone_pct\":[90,80,70,60,50]}");
        OnHr(m, Hr("s1", 3000, 108), 0, out);
        Check(On(out, Emit::Zones).find("\"pct\":60,\"zone\":2,") != std::string::npos, "bad bounds fall back to the defaults: " + On(out, Emit::Zones));
    }
    // no max at all
    {
        Member m;
        std::vector<Emit> out;
        OnHr(m, Hr("s1", 1000, 120), 0, out);
        Eq(On(out, Emit::Zones), "{\"sess\":\"s1\",\"t\":1000,\"bpm\":120,\"pct\":null,\"zone\":null,\"hr_max\":null,\"hr_max_src\":null,\"src\":\"zones-v1\"}\n", "no max");
        Eq(On(out, Emit::Alerts), "", "no alert with no max");
    }
    // the sensor alerts
    {
        Member m;
        std::vector<Emit> out;
        OnSensor(m, "{\"sess\":\"s1\",\"t\":900,\"dev\":\"d\",\"link\":\"up\",\"contact\":null,\"battery\":40}", 0, out);
        OnHr(m, Hr("s1", 1000, 0, "false"), 0, out);
        OnHr(m, Hr("s1", 2000, 0, "false"), 0, out);
        OnHr(m, Hr("s1", 3000, 90), 0, out);
        OnHr(m, Hr("s1", 4000, 0), 0, out);
        OnSensor(m, "{\"sess\":\"s1\",\"t\":5000,\"link\":\"down\",\"contact\":null,\"battery\":null}", 0, out);
        OnSensor(m, "{\"sess\":\"s1\",\"t\":6000,\"link\":\"down\",\"contact\":null,\"battery\":14}", 0, out);
        OnSensor(m, "{\"sess\":\"s1\",\"t\":7000,\"link\":\"up\",\"contact\":null,\"battery\":13}", 0, out);
        OnSensor(m, "{\"sess\":\"s1\",\"t\":8000,\"link\":\"down\",\"contact\":true,\"battery\":13}", 0, out);
        Eq(On(out, Emit::Alerts),
           "{\"sess\":\"s1\",\"t\":1000,\"kind\":\"no_contact\",\"src\":\"zones-v1\"}\n"
           "{\"sess\":\"s1\",\"t\":4000,\"kind\":\"no_contact\",\"src\":\"zones-v1\"}\n"
           "{\"sess\":\"s1\",\"t\":5000,\"kind\":\"link_lost\",\"src\":\"zones-v1\"}\n"
           "{\"sess\":\"s1\",\"t\":6000,\"kind\":\"battery_low\",\"battery\":14,\"src\":\"zones-v1\"}\n"
           "{\"sess\":\"s1\",\"t\":8000,\"kind\":\"link_lost\",\"src\":\"zones-v1\"}\n",
           "sensor alerts start once each");
        out.clear();
        OnSensor(m, "{\"sess\":\"s2\",\"t\":9000,\"link\":\"up\",\"contact\":true,\"battery\":12}", 0, out);
        Eq(On(out, Emit::Alerts), "{\"sess\":\"s2\",\"t\":9000,\"kind\":\"battery_low\",\"battery\":12,\"src\":\"zones-v1\"}\n", "a new session alerts again");
        out.clear();
        OnProfile(m, "{\"t\":1,\"battery_low\":5}");
        OnSensor(m, "{\"sess\":\"s3\",\"t\":9500,\"link\":\"up\",\"contact\":true,\"battery\":12}", 0, out);
        Eq(On(out, Emit::Alerts), "", "the member's battery threshold");
    }
    // the partition holds a sensor record before an hr record of an earlier time:
    // the older contact of hr leaves no_contact in force, and it starts once
    {
        Member m;
        std::vector<Emit> out;
        OnSensor(m, "{\"sess\":\"s1\",\"t\":1000,\"link\":\"up\",\"contact\":true,\"battery\":98}", 0, out);
        OnHr(m, Hr("s1", 2000, 147), 0, out);
        OnSensor(m, "{\"sess\":\"s1\",\"t\":4000,\"link\":\"up\",\"contact\":false,\"battery\":98}", 0, out);
        OnHr(m, Hr("s1", 3000, 147), 0, out);
        OnHr(m, Hr("s1", 4000, 0, "false"), 0, out);
        OnHr(m, Hr("s1", 5000, 140), 0, out);
        Eq(On(out, Emit::Alerts), "{\"sess\":\"s1\",\"t\":4000,\"kind\":\"no_contact\",\"src\":\"zones-v1\"}\n", "an older hr contact ends no no_contact");
        out.clear();
        OnHr(m, Hr("s1", 6000, 0, "false"), 0, out);
        Eq(On(out, Emit::Alerts), "{\"sess\":\"s1\",\"t\":6000,\"kind\":\"no_contact\",\"src\":\"zones-v1\"}\n", "a newer contact ends no_contact");
    }
    // records before -since change the state and emit nothing
    {
        Member m;
        std::vector<Emit> out;
        OnLimits(m, "{\"hr_max\":170,\"hr_cap\":140}");
        OnHr(m, Hr("s1", 1000, 150), 5000, out);
        OnHr(m, Hr("s1", 6000, 151), 5000, out);
        OnHr(m, Hr("s1", 7000, 100), 5000, out);
        Eq(On(out, Emit::Alerts), "", "an alert in force before -since stays unsaid");
        Check(On(out, Emit::Zones).find("\"t\":1000") == std::string::npos && On(out, Emit::Zones).find("\"t\":6000") != std::string::npos, "zones from -since on");
    }
    // a snapshot restores the state: the run goes on as one that never stopped
    {
        std::vector<std::string> recs = {Hr("s1", 1000, 100), Hr("s1", 2000, 150), Hr("s1", 2500, 0, "false"), Hr("s1", 3000, 160), Hr("s1", 4000, 120)};
        Member a;
        OnLimits(a, "{\"hr_max\":170,\"hr_cap\":140}");
        OnProfile(a, "{\"age\":40,\"zone_pct\":[55,65,75,85,95],\"battery_low\":20}");
        std::vector<Emit> whole;
        Member b = a;
        for (auto &r : recs) {
            OnHr(a, r, 0, whole);
        }
        std::vector<Emit> split;
        for (int k = 0; k < 3; k++) {
            OnHr(b, recs[k], 0, split);
        }
        std::string dir;
        Member c;
        Check(FromSnap(SnapOf("/home/m1/heart", b), dir, c), "snapshot reads back");
        Eq(dir, "/home/m1/heart", "snapshot key");
        Eq(SnapOf(dir, c), SnapOf(dir, b), "snapshot round trip");
        for (int k = 3; k < 5; k++) {
            OnHr(c, recs[k], 0, split);
        }
        Eq(On(split, Emit::Zones) + On(split, Emit::Alerts), On(whole, Emit::Zones) + On(whole, Emit::Alerts), "resume from a snapshot");
    }
    // JSON corners
    {
        std::map<std::string, Val> rec;
        Check(ParseObject("{\"a\":{\"b\":[1,{\"c\":2}]},\"s\":\"x\\\"\\u00e9\",\"n\":-1.5e2,\"z\":[]}", rec), "nested object parses");
        Check(rec["a"].type == Val::Other && rec["s"].str == "x\"\xc3\xa9" && rec["n"].num == -150 && rec["z"].type == Val::Arr, "values");
        Check(!ParseObject("[1]", rec) && !ParseObject("{\"a\":}", rec) && !ParseObject("{\"a\":1", rec), "bad JSON refused");
        Eq(Quote("a\"b\\c\n"), "\"a\\\"b\\\\c\\u000a\"", "quote");
        Member m;
        std::vector<Emit> out;
        OnHr(m, "not json", 0, out);
        OnHr(m, "{\"sess\":\"s\",\"t\":1}", 0, out);
        Check(out.empty(), "a record with no bpm emits nothing");
    }
    std::printf("rule_test: %d checks, %d failed\n", n_check, n_fail);
    return n_fail ? 1 : 0;
}
