// The rules of the calories userproc (rule.h).
#include "rule.h"
#include "json.h"

#include <cmath>

namespace calories_rule {

using namespace hjson;

const char *const SRC = "calories-keytel-v1";

// The longest gap between two hr records whose time counts: a longer gap (a lost
// link, a strap off the skin) counts no energy.
static const double kGapMs = 5000;
static const double kMinMs = 60000;

double KcalMin(const Member &m, double bpm) {
    if (m.kg <= 0 || m.age <= 0) {
        return -1;
    }
    // Keytel LR, Goedecke JH, Noakes TD et al., J Sports Sci 23(3), 2005: the
    // equations without VO2max, in kJ/min, divided by 4.184
    double male = (-55.0969 + 0.6309 * bpm + 0.1988 * m.kg + 0.2017 * m.age) / 4.184;
    double female = (-20.4022 + 0.4472 * bpm - 0.1263 * m.kg + 0.074 * m.age) / 4.184;
    double ret = m.sex == "m" ? male : m.sex == "f" ? female : (male + female) / 2;
    return ret > 0 ? ret : 0;
}

static void NewSess(Member &m, const std::string &sess, double t) {
    m.sess = sess;
    m.beg = t;
    m.last_t = -1;
    m.kcal = 0;
    m.mark = 0;
    m.kcal_mark = 0;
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
    if (sess != m.sess || m.beg < 0) {
        NewSess(m, sess, t);
    }
    bool live = bpm > 0 && BoolOf(rec, "contact") != 0;
    if (live) {
        double rate = KcalMin(m, bpm);
        double dt = t - m.last_t;
        if (m.last_t >= 0 && dt > 0 && dt <= kGapMs && rate >= 0) {
            m.kcal += rate * dt / kMinMs;
        }
        m.last_t = t;
    } else {
        m.last_t = -1;
    }
    double k = std::floor((t - m.beg) / kMinMs);
    if (k > m.mark) {
        if (t >= since && KcalMin(m, 0) >= 0) {
            out.push_back("{\"sess\":" + (m.sess.empty() ? std::string("null") : Quote(m.sess)) +
                          ",\"t\":" + Fmt(m.beg + k * kMinMs) +
                          ",\"kcal_min\":" + Fmt1((m.kcal - m.kcal_mark) / (k - m.mark)) +
                          ",\"kcal\":" + Fmt1(m.kcal) + ",\"src\":\"" + SRC + "\"}");
        }
        m.mark = k;
        m.kcal_mark = m.kcal;
    }
}

void OnProfile(Member &m, const std::string &text) {
    Obj rec;
    if (!ParseObject(text, rec)) {
        return;
    }
    m.kg = NumOf(rec, "kg");
    m.age = NumOf(rec, "age");
    std::string sex = StrOf(rec, "sex");
    m.sex = sex == "m" || sex == "f" ? sex : std::string();
}

std::string SnapOf(const std::string &dir, const Member &m) {
    return "{\"dir\":" + Quote(dir) + ",\"kg\":" + FmtExact(m.kg) + ",\"age\":" + FmtExact(m.age) +
           ",\"sex\":" + Quote(m.sex) + ",\"sess\":" + Quote(m.sess) + ",\"beg\":" + FmtExact(m.beg) +
           ",\"last_t\":" + FmtExact(m.last_t) + ",\"kcal\":" + FmtExact(m.kcal) +
           ",\"mark\":" + FmtExact(m.mark) + ",\"kcal_mark\":" + FmtExact(m.kcal_mark) + "}";
}

bool FromSnap(const std::string &text, std::string &dir, Member &m) {
    Obj rec;
    if (!ParseObject(text, rec) || StrOf(rec, "dir").empty()) {
        return false;
    }
    dir = StrOf(rec, "dir");
    m = Member();
    m.kg = NumOf(rec, "kg");
    m.age = NumOf(rec, "age");
    m.sex = StrOf(rec, "sex");
    m.sess = StrOf(rec, "sess");
    m.beg = NumOf(rec, "beg");
    m.last_t = NumOf(rec, "last_t");
    m.kcal = NumOf(rec, "kcal");
    m.mark = NumOf(rec, "mark");
    m.kcal_mark = NumOf(rec, "kcal_mark");
    return true;
}

} // namespace calories_rule
