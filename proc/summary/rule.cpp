// The rules of the summary userproc (rule.h).
#include "rule.h"
#include "json.h"

#include <cmath>

namespace summary_rule {

using namespace hjson;

const char *const SRC = "summary-v1";

// The time after a session's end the summary waits for the zones, calories and recovery
// records of its last seconds, which their userprocs write after the end.
static const double kGraceMs = 120000;
// The silence after which a workout whose session never ends (a strap that stopped) closes,
// and the time after its end a workout closes when the member's zones never reach the end.
static const double kIdleMs = 30 * 60000;
// How far before a session's end the member's zones must reach before the workout closes.
static const double kEndSlackMs = 10000;
// The longest gap between two zones records whose time counts.
static const double kGapMs = 5000;
static const double kMinMs = 60000;
// The closed sess a member remembers.
static const size_t kClosed = 16;

static bool IsClosed(const Member &m, const std::string &sess) {
    for (const std::string &s : m.closed) {
        if (s == sess) {
            return true;
        }
    }
    return false;
}

static void MarkClosed(Member &m, const std::string &sess) {
    m.open.erase(sess);
    m.closed.push_back(sess);
    while (m.closed.size() > kClosed) {
        m.closed.pop_front();
    }
}

static void Touch(Workout &w, double t) {
    w.touch = t > w.touch ? t : w.touch;
}

// The open workout SESS of M; a new one when OPEN, else null.
static Workout *Find(Member &m, const std::string &sess, bool open) {
    if (sess.empty() || IsClosed(m, sess)) {
        return nullptr;
    }
    auto it = m.open.find(sess);
    if (it != m.open.end()) {
        return &it->second;
    }
    return open ? &m.open[sess] : nullptr;
}

static void OnSession(Member &m, const Obj &rec) {
    std::string sess = StrOf(rec, "sess");
    if (sess.empty() || IsClosed(m, sess)) {
        return;
    }
    if (StrOf(rec, "kind") != "workout") {
        // a morning measurement is no workout
        MarkClosed(m, sess);
        return;
    }
    Workout &w = *Find(m, sess, true);
    w.sess_seen = true;
    double beg = NumOf(rec, "beg");
    double end = NumOf(rec, "end");
    w.beg = beg >= 0 ? beg : w.beg;
    w.end = end >= 0 ? end : w.end;
    Touch(w, beg);
    Touch(w, end);
}

static void OnZones(Member &m, const Obj &rec) {
    double t = NumOf(rec, "t");
    m.zones_t = t > m.zones_t ? t : m.zones_t;
    Workout *w = t >= 0 ? Find(m, StrOf(rec, "sess"), true) : nullptr;
    if (!w) {
        return;
    }
    double bpm = NumOf(rec, "bpm");
    double zone = NumOf(rec, "zone");
    w->first_t = w->first_t < 0 ? t : w->first_t;
    w->last_t = t > w->last_t ? t : w->last_t;
    Touch(*w, t);
    if (bpm > 0) {
        w->n_bpm++;
        w->sum_bpm += bpm;
        w->max_bpm = bpm > w->max_bpm ? bpm : w->max_bpm;
        w->live_t = t;
    }
    if (zone < 0) {
        w->prev_t = -1;
        return;
    }
    w->zoned = true;
    double dt = t - w->prev_t;
    if (w->prev_t >= 0 && dt > 0 && dt <= kGapMs && zone >= 1 && zone <= 5) {
        w->ms[int(zone) - 1] += dt;
    }
    w->prev_t = t;
}

static void OnCalories(Member &m, const Obj &rec) {
    double t = NumOf(rec, "t");
    Workout *w = Find(m, StrOf(rec, "sess"), true);
    if (!w || t < w->cal_t) {
        return;
    }
    w->cal_t = t;
    w->cal_kcal = NumOf(rec, "kcal");
    w->cal_rate = NumOf(rec, "kcal_min");
    Touch(*w, t);
}

static void OnRecovery(Member &m, const Obj &rec) {
    double t = NumOf(rec, "t");
    Workout *w = Find(m, StrOf(rec, "sess"), true);
    if (!w || t < w->drop_t) {
        return;
    }
    w->drop = NumOf(rec, "drop_60s");
    w->drop_t = t;
    Touch(*w, t);
}

static std::string Opt(double x, bool has, std::string (*fmt)(double)) {
    return has ? fmt(x) : std::string("null");
}

static std::string Round(double x) {
    return Fmt(std::floor(x + 0.5));
}

// The start of workout W: its session's beg, else its first zones record.
static double BegOf(const Workout &w) {
    return w.sess_seen && w.beg >= 0 ? w.beg : w.first_t;
}

// The summary record of the workout SESS, which ended at END by the way ENDED names.
static std::string RecordOf(const std::string &sess, const Workout &w, double end, const char *ended) {
    double beg = BegOf(w);
    std::string zone_s = "null";
    std::string trimp = "null";
    if (w.zoned) {
        double tr = 0;
        zone_s = "[";
        for (int k = 0; k < 5; k++) {
            zone_s += (k ? "," : "") + Round(w.ms[k] / 1000);
            tr += w.ms[k] / kMinMs * (k + 1);
        }
        zone_s += "]";
        trimp = Fmt1(tr);
    }
    // calories writes a record at each full minute; the part-minute after the last one
    // counts at that minute's rate
    double kcal = -1;
    if (w.cal_t >= 0) {
        double tail = w.live_t - w.cal_t;
        tail = tail < 0 ? 0 : tail > kMinMs ? kMinMs : tail;
        kcal = w.cal_kcal + w.cal_rate * tail / kMinMs;
    }
    return "{\"sess\":" + Quote(sess) + ",\"beg\":" + Fmt(beg) + ",\"end\":" + Fmt(end) +
           ",\"zone_s\":" + zone_s + ",\"bpm_avg\":" + Round(w.sum_bpm / w.n_bpm) +
           ",\"bpm_max\":" + Fmt(w.max_bpm) + ",\"kcal\":" + Opt(kcal, kcal >= 0, Fmt1) +
           ",\"trimp\":" + trimp + ",\"drop_60s\":" + Opt(w.drop, w.drop >= 0, Fmt) +
           ",\"ended\":\"" + ended + "\",\"src\":\"" + SRC + "\"}";
}

// Close each workout of M the clock has passed, in the order of sess.
static void Close(const std::string &dir, Member &m, double clock, double since, Out &out) {
    std::vector<std::string> done;
    for (auto &it : m.open) {
        const Workout &w = it.second;
        double end = -1;
        const char *ended = nullptr;
        if (w.end >= 0 && clock >= w.end + kGraceMs && (m.zones_t >= w.end - kEndSlackMs || clock >= w.end + kIdleMs)) {
            end = w.end;
            ended = "session";
        } else if (w.end < 0 && w.touch >= 0 && clock >= w.touch + kIdleMs) {
            end = w.last_t;
            ended = "timeout";
        }
        if (!ended) {
            continue;
        }
        if (w.n_bpm > 0 && BegOf(w) >= since) {
            out.push_back({dir, RecordOf(it.first, w, end, ended)});
        }
        done.push_back(it.first);
    }
    for (const std::string &sess : done) {
        MarkClosed(m, sess);
    }
}

void OnInput(State &st, const std::string &dir, const std::string &kind, const std::string &text,
             double since, bool close, Out &out) {
    Obj rec;
    if (!ParseObject(text, rec)) {
        return;
    }
    double t = NumOf(rec, "t");
    t = NumOf(rec, "beg") > t ? NumOf(rec, "beg") : t;
    t = NumOf(rec, "end") > t ? NumOf(rec, "end") : t;
    Member *m = nullptr;
    if (kind != "floor") {
        m = &st.members[dir];
        if (kind == "session") {
            OnSession(*m, rec);
        } else if (kind == "zones") {
            OnZones(*m, rec);
        } else if (kind == "calories") {
            OnCalories(*m, rec);
        } else if (kind == "recovery") {
            OnRecovery(*m, rec);
        }
    }
    bool ahead = t > st.clock;
    st.clock = ahead ? t : st.clock;
    if (!close) {
        return;
    }
    if (ahead || !m) {
        for (auto &it : st.members) {
            Close(it.first, it.second, st.clock, since, out);
        }
    } else {
        Close(dir, *m, st.clock, since, out);
    }
}

std::vector<std::string> SnapOf(const State &st) {
    std::vector<std::string> ret;
    ret.push_back("{\"clock\":" + FmtExact(st.clock) + "}");
    for (const auto &mit : st.members) {
        std::string closed;
        for (const std::string &s : mit.second.closed) {
            closed += (closed.empty() ? "" : "\t") + s;
        }
        ret.push_back("{\"dir\":" + Quote(mit.first) + ",\"closed\":" + Quote(closed) +
                      ",\"zones_t\":" + FmtExact(mit.second.zones_t) + "}");
        for (const auto &wit : mit.second.open) {
            const Workout &w = wit.second;
            std::string ms = "[";
            for (int k = 0; k < 5; k++) {
                ms += (k ? "," : "") + FmtExact(w.ms[k]);
            }
            ms += "]";
            ret.push_back("{\"dir\":" + Quote(mit.first) + ",\"sess\":" + Quote(wit.first) +
                          ",\"sess_seen\":" + (w.sess_seen ? "true" : "false") + ",\"beg\":" + FmtExact(w.beg) +
                          ",\"end\":" + FmtExact(w.end) + ",\"first_t\":" + FmtExact(w.first_t) +
                          ",\"last_t\":" + FmtExact(w.last_t) + ",\"live_t\":" + FmtExact(w.live_t) +
                          ",\"prev_t\":" + FmtExact(w.prev_t) + ",\"ms\":" + ms +
                          ",\"zoned\":" + (w.zoned ? "true" : "false") + ",\"n_bpm\":" + FmtExact(w.n_bpm) +
                          ",\"sum_bpm\":" + FmtExact(w.sum_bpm) + ",\"max_bpm\":" + FmtExact(w.max_bpm) +
                          ",\"cal_t\":" + FmtExact(w.cal_t) + ",\"cal_kcal\":" + FmtExact(w.cal_kcal) +
                          ",\"cal_rate\":" + FmtExact(w.cal_rate) + ",\"drop\":" + FmtExact(w.drop) +
                          ",\"drop_t\":" + FmtExact(w.drop_t) +
                          ",\"touch\":" + FmtExact(w.touch) + "}");
        }
    }
    return ret;
}

bool FromSnap(State &st, const std::string &text, bool add) {
    Obj rec;
    if (!ParseObject(text, rec)) {
        return false;
    }
    if (rec.count("clock")) {
        st.clock = NumOf(rec, "clock");
        return true;
    }
    std::string dir = StrOf(rec, "dir");
    if (dir.empty() || (!add && !st.members.count(dir))) {
        return false;
    }
    Member &m = st.members[dir];
    if (rec.count("closed")) {
        m.zones_t = NumOf(rec, "zones_t");
        m.closed.clear();
        std::string closed = StrOf(rec, "closed");
        size_t pos = 0;
        while (!closed.empty() && pos <= closed.size()) {
            size_t tab = closed.find('\t', pos);
            tab = tab == std::string::npos ? closed.size() : tab;
            m.closed.push_back(closed.substr(pos, tab - pos));
            pos = tab + 1;
        }
        return true;
    }
    std::string sess = StrOf(rec, "sess");
    if (sess.empty()) {
        return false;
    }
    Workout &w = m.open[sess];
    w = Workout();
    w.sess_seen = BoolOf(rec, "sess_seen") == 1;
    w.beg = NumOf(rec, "beg");
    w.end = NumOf(rec, "end");
    w.first_t = NumOf(rec, "first_t");
    w.last_t = NumOf(rec, "last_t");
    w.live_t = NumOf(rec, "live_t");
    w.prev_t = NumOf(rec, "prev_t");
    std::vector<double> ms = ArrOf(rec, "ms");
    for (size_t k = 0; k < 5 && k < ms.size(); k++) {
        w.ms[k] = ms[k];
    }
    w.zoned = BoolOf(rec, "zoned") == 1;
    w.n_bpm = NumOf(rec, "n_bpm");
    w.sum_bpm = NumOf(rec, "sum_bpm");
    w.max_bpm = NumOf(rec, "max_bpm");
    w.cal_t = NumOf(rec, "cal_t");
    w.cal_kcal = NumOf(rec, "cal_kcal");
    w.cal_rate = NumOf(rec, "cal_rate");
    w.drop = NumOf(rec, "drop");
    w.drop_t = NumOf(rec, "drop_t");
    w.touch = NumOf(rec, "touch");
    return true;
}

} // namespace summary_rule
