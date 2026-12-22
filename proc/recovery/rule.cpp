// The rules of the recovery userproc (rule.h).
#include "rule.h"
#include "json.h"

#include <cmath>

namespace recovery_rule {

using namespace hjson;

const char *const SRC = "recovery-v1";

// The default lower bounds of zones 1-5, in percent of the max heart rate, as zones
// and the trainer screen take them.
static const double kZonePct[5] = {50, 60, 70, 80, 90};
// The time from the load end to the heart rate the record compares, the slack of the
// record that gives it, and the shortest stretch that counts as a load.
static const double kAfterMs = 60000;
static const double kSlackMs = 5000;
static const double kMinLoadMs = 30000;

int Zone(const Member &m, double bpm) {
    double hr_max = m.hr_max > 0 ? m.hr_max : m.age > 0 ? 220 - m.age : -1;
    if (hr_max <= 0) {
        return -1;
    }
    double pct = std::floor(bpm / hr_max * 100 + 0.5);
    int zone = 0;
    for (int k = 0; k < 5; k++) {
        zone += pct >= (m.zone_pct.size() == 5 ? m.zone_pct[k] : kZonePct[k]) ? 1 : 0;
    }
    return zone;
}

static void NewSess(Member &m, const std::string &sess) {
    m.sess = sess;
    m.load = false;
    m.above = false;
    m.beg = m.end = m.peak = -1;
}

void OnHr(Member &m, const std::string &text, double since, std::vector<std::string> &out) {
    Obj rec;
    if (!ParseObject(text, rec)) {
        return;
    }
    double bpm = NumOf(rec, "bpm");
    double t = NumOf(rec, "t");
    if (bpm < 0 || t < 0) {
        return;
    }
    std::string sess = StrOf(rec, "sess");
    if (sess != m.sess) {
        NewSess(m, sess);
    }
    // a record with no heart rate or no skin contact neither ends a stretch nor measures one
    int zone = bpm > 0 && BoolOf(rec, "contact") != 0 ? Zone(m, bpm) : -1;
    if (zone < 0) {
        return;
    }
    if (zone >= 4) {
        if (m.load && !m.above && t >= m.end + kAfterMs) {
            // the heart rate came back to zone 4 when the recovery minute ended: a new load
            m.load = false;
        }
        if (!m.load) {
            m.load = true;
            m.beg = t;
            m.peak = bpm;
        }
        m.above = true;
        m.end = t;
        m.peak = bpm > m.peak ? bpm : m.peak;
        return;
    }
    m.above = false;
    if (m.load && t >= m.end + kAfterMs) {
        if (t <= m.end + kAfterMs + kSlackMs && m.end - m.beg >= kMinLoadMs && t >= since) {
            out.push_back("{\"sess\":" + (m.sess.empty() ? std::string("null") : Quote(m.sess)) +
                          ",\"t\":" + Fmt(m.end) + ",\"peak_bpm\":" + Fmt(m.peak) + ",\"bpm_60s\":" + Fmt(bpm) +
                          ",\"drop_60s\":" + Fmt(m.peak - bpm) + ",\"src\":\"" + SRC + "\"}");
        }
        m.load = false;
    }
}

void OnLimits(Member &m, const std::string &text) {
    Obj rec;
    if (ParseObject(text, rec)) {
        m.hr_max = NumOf(rec, "hr_max");
    }
}

void OnProfile(Member &m, const std::string &text) {
    Obj rec;
    if (!ParseObject(text, rec)) {
        return;
    }
    m.age = NumOf(rec, "age");
    m.zone_pct.clear();
    std::vector<double> zp = ArrOf(rec, "zone_pct");
    bool ok = zp.size() == 5;
    for (size_t k = 1; ok && k < 5; k++) {
        ok = zp[k] > zp[k - 1];
    }
    if (ok) {
        m.zone_pct = zp;
    }
}

std::string SnapOf(const std::string &dir, const Member &m) {
    std::string zp = "[";
    for (size_t k = 0; k < m.zone_pct.size(); k++) {
        zp += (k ? "," : "") + FmtExact(m.zone_pct[k]);
    }
    zp += "]";
    return "{\"dir\":" + Quote(dir) + ",\"hr_max\":" + FmtExact(m.hr_max) + ",\"age\":" + FmtExact(m.age) +
           ",\"zone_pct\":" + zp + ",\"sess\":" + Quote(m.sess) + ",\"load\":" + (m.load ? "true" : "false") +
           ",\"above\":" + (m.above ? "true" : "false") + ",\"beg\":" + FmtExact(m.beg) +
           ",\"end\":" + FmtExact(m.end) + ",\"peak\":" + FmtExact(m.peak) + "}";
}

bool FromSnap(const std::string &text, std::string &dir, Member &m) {
    Obj rec;
    if (!ParseObject(text, rec) || StrOf(rec, "dir").empty()) {
        return false;
    }
    dir = StrOf(rec, "dir");
    m = Member();
    m.hr_max = NumOf(rec, "hr_max");
    m.age = NumOf(rec, "age");
    m.zone_pct = ArrOf(rec, "zone_pct");
    m.sess = StrOf(rec, "sess");
    m.load = BoolOf(rec, "load") == 1;
    m.above = BoolOf(rec, "above") == 1;
    m.beg = NumOf(rec, "beg");
    m.end = NumOf(rec, "end");
    m.peak = NumOf(rec, "peak");
    return true;
}

} // namespace recovery_rule
