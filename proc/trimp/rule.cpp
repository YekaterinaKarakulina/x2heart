// The rules of the trimp userproc (rule.h).
#include "rule.h"
#include "json.h"

#include <cmath>
#include <cstdio>

namespace trimp_rule {

using namespace hjson;

const char *const SRC = "trimp-edwards-v1";

static const double kDayMs = 86400000;

long DayOf(double t) {
    return long(std::floor(t / kDayMs));
}

// The proleptic Gregorian date of a day count (H. Hinnant, civil_from_days).
std::string DateOf(long day) {
    long z = day + 719468;
    long era = (z >= 0 ? z : z - 146096) / 146097;
    long doe = z - era * 146097;
    long yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    long y = yoe + era * 400;
    long doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    long mp = (5 * doy + 2) / 153;
    long d = doy - (153 * mp + 2) / 5 + 1;
    long m = mp < 10 ? mp + 3 : mp - 9;
    y += m <= 2 ? 1 : 0;
    char buf[64];
    std::snprintf(buf, sizeof buf, "%04ld-%02ld-%02ld", y, m, d);
    return buf;
}

void OnSummary(State &st, const std::string &dir, const std::string &text, double since, Out &out) {
    Obj rec;
    if (!ParseObject(text, rec)) {
        return;
    }
    double trimp = NumOf(rec, "trimp");
    double beg = NumOf(rec, "beg");
    if (trimp < 0 || beg < 0) {
        return;
    }
    Member &m = st.members[dir];
    long day = DayOf(beg);
    long newest = m.day_sum.empty() ? day : m.day_sum.rbegin()->first;
    if (day <= newest - kWeek) {
        return;
    }
    m.day_sum[day] += trimp;
    // keep the days the 7-day sum of a day within the newest 7 covers
    newest = m.day_sum.rbegin()->first;
    while (!m.day_sum.empty() && m.day_sum.begin()->first <= newest - 2 * kWeek + 1) {
        m.day_sum.erase(m.day_sum.begin());
    }
    double end = NumOf(rec, "end");
    if ((end >= 0 ? end : beg) < since) {
        return;
    }
    double week = 0;
    for (const auto &it : m.day_sum) {
        if (it.first > day - kWeek && it.first <= day) {
            week += it.second;
        }
    }
    out.emplace_back(dir, "{\"sess\":" + Quote(StrOf(rec, "sess")) + ",\"day\":" + Quote(DateOf(day)) +
                              ",\"trimp\":" + Fmt1(m.day_sum[day]) + ",\"trimp_7d\":" + Fmt1(week) +
                              ",\"src\":" + Quote(SRC) + "}");
}

std::vector<std::string> SnapOf(const State &st) {
    std::vector<std::string> ret;
    for (const auto &mit : st.members) {
        std::string days = "[", sums = "[";
        for (const auto &it : mit.second.day_sum) {
            days += (days.size() > 1 ? "," : "") + Fmt(double(it.first));
            sums += (sums.size() > 1 ? "," : "") + FmtExact(it.second);
        }
        ret.push_back("{\"dir\":" + Quote(mit.first) + ",\"day\":" + days + "],\"sum\":" + sums + "]}");
    }
    return ret;
}

bool FromSnap(State &st, const std::string &text, bool add) {
    Obj rec;
    if (!ParseObject(text, rec)) {
        return false;
    }
    std::string dir = StrOf(rec, "dir");
    if (dir.empty() || (!add && !st.members.count(dir))) {
        return false;
    }
    std::vector<double> days = ArrOf(rec, "day");
    std::vector<double> sums = ArrOf(rec, "sum");
    if (days.size() != sums.size()) {
        return false;
    }
    Member &m = st.members[dir];
    m.day_sum.clear();
    for (size_t i = 0; i < days.size(); i++) {
        m.day_sum[long(days[i])] = sums[i];
    }
    return true;
}

} // namespace trimp_rule
