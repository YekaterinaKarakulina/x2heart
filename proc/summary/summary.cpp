// Target: summary (exe) -- the summary userproc of x2heart: one summary record per workout
// Exceptions: yes
// Source: cpp/summary/summary.cpp (proc/summary/summary.cpp of x2heart)
//
// summary runs as one native-api userproc for every member, as zones does.  It folds each
// member's <dir>/session, zones, calories and recovery (dir is /home/<u>/heart) and the
// floor, and writes <dir>/summary by the rules of rule.cpp.  lib_x2cli's checkpoint sequence
// resumes it from its cut: a snapshot holds the clock, one record per member and one per
// open workout.  summary-run lists the members' streams and starts summary with them; a
// floor "in" mark of a member summary does not follow, sequenced after it started, ends it
// with status 1, and the supervisor's restart lists the members again (docs/design.md,
// section 7).

#include "include/algo.h"
#include "include/summary.h"
#include "include/lib_ams.h"
#include "include/lib_x2cli.h"
#include "json.h"
#include "rule.h"

#include <map>
#include <set>
#include <string>
#include <vector>

namespace {

// One input: the member's directory (empty for a floor) and the stream's kind.
struct Input {
    std::string dir;
    std::string kind;
};

summary_rule::State state;
std::map<std::string, lib_x2cli::FCkptstream *> out_of_dir;
std::map<std::string, Input> input_of_name;
std::set<std::string> users; // the users whose homes summary follows
algo::UnTime start_time;
u64 n_in = 0;
// The catch-up: the wall time the last input sequenced more than kOldSec ago came, and
// whether the fold reads live input, kQuietSec after that.
const i64 kOldSec = 60;
const i64 kQuietSec = 30;
algo::UnTime old_time;
bool live = false;

std::string Str(algo::strptr s) {
    return std::string(s.elems, size_t(s.n_elems));
}

algo::strptr Ptr(const std::string &s) {
    return algo::strptr(s.data(), int(s.size()));
}

std::vector<std::string> SplitCsv(algo::strptr csv) {
    std::vector<std::string> ret;
    std::string cur;
    for (char c : Str(csv)) {
        if (c == ',') {
            if (!cur.empty()) {
                ret.push_back(cur);
            }
            cur.clear();
        } else {
            cur += c;
        }
    }
    if (!cur.empty()) {
        ret.push_back(cur);
    }
    return ret;
}

// Publish TEXT as an x2.RawMsg: on OUT, or as one record of the snapshot.
void Publish(const std::string &text, lib_x2cli::FCkptstream *out, bool snap) {
    algo::ByteAry rec;
    x2::RawMsg_FmtAlloc(ary_GetAlloc(rec), algo::strptr_ToMemptr(Ptr(text)));
    if (snap) {
        lib_x2cli::CkptPublishSnap((ams::MsgHeader *)rec.ary_elems);
    } else {
        lib_x2cli::CkptEmit(out, (ams::MsgHeader *)rec.ary_elems);
    }
}

std::string TextOf(ams::MsgHeader &msg, bool &ok) {
    x2::RawMsg *raw = x2::RawMsg_Castdown(msg);
    ok = raw != nullptr;
    return ok ? Str(algo::memptr_ToStrptr(data_Getary(*raw))) : std::string();
}

// The user of DIR, /home/<u>/heart.
std::string UserOf(const std::string &dir) {
    size_t end = dir.rfind('/');
    size_t beg = end == std::string::npos || end == 0 ? std::string::npos : dir.rfind('/', end - 1);
    return beg == std::string::npos ? std::string() : dir.substr(beg + 1, end - beg - 1);
}

// A floor mark: end summary when it brings in a member whose streams it does not read,
// so the restart lists them.  A mark sequenced before this incarnation started names
// a member whose streams the listing did not find, and summary passes over it.
void OnFloor(const std::string &text) {
    hjson::Obj rec;
    if (!hjson::ParseObject(text, rec)) {
        return;
    }
    std::string user = hjson::StrOf(rec, "user");
    bool in = hjson::StrOf(rec, "event") == "in";
    algo::UnTime seq_time = lib_x2cli::_db.c_ckpt->seq_time;
    if (in && !user.empty() && !users.count(user) && seq_time.value > start_time.value) {
        prlog("summary.new_member"
              <<Keyval("user", Ptr(user))
              <<Keyval("comment", "a restart lists the member's streams"));
        lib_x2cli::CkptFail();
        algo_lib::_db.exit_code = 1;
        algo_lib::ReqExitMainLoop();
    }
}

// h_ckpt_input: fold one input record, and take a checkpoint every ckpt_every inputs.
void InputCb(summary::FDb &db, ams::MsgHeader &msg) {
    lib_x2cli::FCkptstream *cur = lib_x2cli::_db.c_ckpt->c_cur;
    auto it = cur ? input_of_name.find(Str(cur->name)) : input_of_name.end();
    bool ok = false;
    std::string text = TextOf(msg, ok);
    if (ok && it != input_of_name.end()) {
        const Input &in = it->second;
        if (in.kind == "floor") {
            OnFloor(text);
        }
        // The catch-up after a start delivers each input's history in order, but the inputs
        // interleaved in no order of time, so a workout closes only on live input.
        algo::UnTime now = algo::CurrUnTime();
        algo::UnTime seq_time = lib_x2cli::_db.c_ckpt->seq_time;
        if (now.value - seq_time.value > kOldSec * algo::UNTIME_PER_SEC) {
            old_time = now;
            live = false;
        } else if (!live && now.value - old_time.value > kQuietSec * algo::UNTIME_PER_SEC) {
            live = true;
            prlog("summary.live"<<Keyval("n_in", n_in)<<Keyval("comment", "the catch-up ended; workouts close"));
        }
        if (algo_lib::_db.exit_code == 0) {
            summary_rule::Out out;
            summary_rule::OnInput(state, in.dir, in.kind, text, double(db.cmdline.since), live, out);
            for (const auto &rec : out) {
                auto dst = out_of_dir.find(rec.first);
                if (dst != out_of_dir.end()) {
                    Publish(rec.second, dst->second, false);
                }
            }
        }
    }
    n_in++;
    db.n_in = n_in;
    u32 every = db.cmdline.ckpt_every;
    if (every > 0 && n_in % every == 0) {
        lib_x2cli::CkptNow();
    }
}

// h_ckpt_snap: the clock, one record per member and one per open workout.
void SnapCb(summary::FDb &, lib_x2cli::FCkptstream &) {
    std::vector<std::string> recs = summary_rule::SnapOf(state);
    for (const std::string &rec : recs) {
        Publish(rec, nullptr, true);
    }
    prlog("summary.ckpt"<<Keyval("n_in", n_in)<<Keyval("n_record", u64(recs.size())));
}

// h_ckpt_state: restore one record; a member summary no longer reads is passed over.
void StateCb(summary::FDb &, ams::MsgHeader &msg) {
    bool ok = false;
    std::string text = TextOf(msg, ok);
    if (ok) {
        summary_rule::FromSnap(state, text, false);
    }
}

// h_ckpt_reset: empty the state before a resume, keeping the members summary follows.
void ResetCb() {
    for (auto &it : state.members) {
        it.second = summary_rule::Member();
    }
    state.clock = -1;
}

void AuthOkCb() {
    lib_x2cli::CkptBegin();
}

// Add the input PATH, <dir>/<kind>.
void AddInput(const std::string &path) {
    size_t slash = path.rfind('/');
    std::string dir = slash == std::string::npos ? std::string() : path.substr(0, slash);
    std::string kind = slash == std::string::npos ? path : path.substr(slash + 1);
    static const std::set<std::string> kinds = {"session", "zones", "calories", "recovery"};
    if (dir.empty() || !kinds.count(kind) || input_of_name.count(path)) {
        prerr("summary.bad_input"<<Keyval("path", Ptr(path))
              <<Keyval("comment", "an input is <dir>/session, zones, calories or recovery, named once"));
        return;
    }
    if (!state.members.count(dir)) {
        state.members[dir] = summary_rule::Member();
        users.insert(UserOf(dir));
    }
    input_of_name[path] = Input{dir, kind};
    lib_x2cli::CkptAddInput(Ptr(path));
}

} // namespace

// Declare the streams, bring up the native-api client, and let MainLoop run the
// checkpoint sequence until the supervisor stops summary.
void summary::Main() {
    start_time = algo::CurrUnTime();
    lib_x2cli::Init();
    lib_x2cli::_db.cmdline.procname = "summary";
    lib_x2cli::_db.cmdline.quiet = true;
    lib_x2cli::CkptInit(_db.cmdline.cut, _db.cmdline.snap);
    // The first output is known by its place alone (lib_x2cli::CkptAddOutput), so it is
    // a stream summary never writes, and members may come and go behind it.
    lib_x2cli::CkptAddOutput(_db.cmdline.anchor);
    for (const std::string &path : SplitCsv(_db.cmdline.in)) {
        AddInput(path);
    }
    for (const std::string &path : SplitCsv(_db.cmdline.floor)) {
        input_of_name[path] = Input{std::string(), "floor"};
        lib_x2cli::CkptAddInput(Ptr(path));
    }
    for (auto &it : state.members) {
        std::string out = it.first + "/summary";
        out_of_dir[it.first] = &lib_x2cli::CkptAddOutput(Ptr(out));
    }
    prlog("summary.start"<<Keyval("n_member", u64(state.members.size()))<<Keyval("n_input", u64(input_of_name.size())));
    lib_x2cli::h_ckpt_state_Set2(_db, StateCb);
    lib_x2cli::h_ckpt_input_Set2(_db, InputCb);
    lib_x2cli::h_ckpt_snap_Set2(_db, SnapCb);
    lib_x2cli::h_ckpt_reset_Set0(ResetCb);
    lib_x2cli::h_auth_ok_Set0(AuthOkCb);
    lib_x2cli::BeginConnect(_db.cmdline.proc);
    summary::MainLoop();
}
