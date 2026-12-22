// The rules of the trimp userproc, apart from X2: what the members' summary records make of
// the state, and which load records they emit (docs/design.md, sections 5 and 7).  trimp.cpp
// feeds them the records lib_x2cli reads; test/trimp/rule_test.cpp and ref.cpp feed them by
// hand.
#pragma once

#include <map>
#include <string>
#include <utility>
#include <vector>

namespace trimp_rule {

// The algorithm version every record carries.
extern const char *const SRC;

// The days a member's 7-day sum covers: the day and the 6 before it.
static const int kWeek = 7;

// What trimp knows of one member: the TRIMP sum of each UTC day (days since the epoch)
// within the 13 days that end on the newest day a summary named: a summary accepted, one
// of the newest 7 days, reaches 6 days further back for its 7-day sum.
struct Member {
    std::map<long, double> day_sum;
};

// What trimp knows of every member, by the member's directory /home/<u>/heart.
struct State {
    std::map<std::string, Member> members;
};

// One load record for the member of directory DIR.
typedef std::vector<std::pair<std::string, std::string>> Out;

// The UTC calendar day of T (ms since the epoch), as days since the epoch, and as
// YYYY-MM-DD.
long DayOf(double t);
std::string DateOf(long day);

// Fold the summary record TEXT of the member DIR: add its trimp to the day of its beg, and
// emit a load record of that day's sum and the 7-day sum into OUT, unless the workout ended
// below SINCE.  A summary with no trimp, or of a day older than the 7 days that end on the
// member's newest day, changes nothing.
void OnSummary(State &st, const std::string &dir, const std::string &text, double since, Out &out);

// The state as the records of a snapshot, and one of them back.  FromSnap restores a
// member trimp follows, and passes over another when ADD is false.
std::vector<std::string> SnapOf(const State &st);
bool FromSnap(State &st, const std::string &text, bool add);

} // namespace trimp_rule
