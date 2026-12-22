// The rules of the summary userproc, apart from X2: what the members' session, zones,
// calories and recovery records and the floor marks make of the state, and which summary
// records they emit (docs/design.md, sections 5 and 7).  summary.cpp feeds them the records
// lib_x2cli reads; test/summary/rule_test.cpp and ref.cpp feed them by hand.
#pragma once

#include <deque>
#include <map>
#include <string>
#include <utility>
#include <vector>

namespace summary_rule {

// The algorithm version every record carries.
extern const char *const SRC;

// What summary knows of one workout of a member, before it closes.  A number field that
// holds -1 holds nothing.
struct Workout {
    bool sess_seen = false; // a session record of kind workout came
    double beg = -1;        // from session
    double end = -1;        // from session
    double first_t = -1;    // the t of the first zones record
    double last_t = -1;     // the t of the last zones record
    double live_t = -1;     // the t of the last zones record with a heart rate
    double prev_t = -1;     // the t of the last zones record with a zone, -1 after one with none
    double ms[5] = {0, 0, 0, 0, 0}; // the time in zones 1-5
    bool zoned = false;     // a zones record held a zone
    double n_bpm = 0;       // the zones records with a heart rate, their sum and max
    double sum_bpm = 0;
    double max_bpm = -1;
    double cal_t = -1;      // the last calories record: its minute mark, kcal and kcal_min
    double cal_kcal = 0;
    double cal_rate = 0;
    double drop = -1;       // drop_60s of the recovery record of the latest t
    double drop_t = -1;     // that record's t
    double touch = -1;      // the latest time any record of the workout names
};

// What summary knows of one member: the open workouts by sess, the sess of the last
// closed ones, whose late records summary passes over, and the latest t of its zones.
struct Member {
    std::map<std::string, Workout> open;
    std::deque<std::string> closed;
    double zones_t = -1;
};

// What summary knows of every member, by the member's directory /home/<u>/heart, and the
// clock: the latest time any input names.
struct State {
    std::map<std::string, Member> members;
    double clock = -1;
};

// One summary record for the member of directory DIR.
typedef std::vector<std::pair<std::string, std::string>> Out;

// Fold the record TEXT of the input KIND (session, zones, calories, recovery or floor) of
// the member DIR (empty for floor), then close each workout the clock has passed: one that
// ended 2 minutes ago, once the member's zones reached its end, or whose last record is 30
// minutes old.  A closed workout with a heart rate that began at or above SINCE emits a
// summary record into OUT.  The records of one stream come in order; those of different
// streams may come in any order.  With CLOSE false the input closes nothing: the caller
// reads history, whose streams come interleaved in no order of time.
void OnInput(State &st, const std::string &dir, const std::string &kind, const std::string &text,
             double since, bool close, Out &out);

// The state as the records of a snapshot, and one of them back.  FromSnap restores a
// member summary follows, and passes over another when ADD is false.
std::vector<std::string> SnapOf(const State &st);
bool FromSnap(State &st, const std::string &text, bool add);

} // namespace summary_rule
