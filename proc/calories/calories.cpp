// Target: calories (exe) -- the calories userproc of x2heart: each member's energy in a workout
// Exceptions: yes
// Source: cpp/calories/calories.cpp (proc/calories/calories.cpp of x2heart)
//
// calories runs as one native-api userproc for every member, as zones does.  It folds
// each member's <dir>/hr and profile (dir is /home/<u>/heart) and writes <dir>/calories
// by the rules of rule.cpp.  lib_x2cli's checkpoint sequence resumes it from its cut: a
// snapshot holds one record per member.  calories-run lists the members' streams and
// starts calories with them; a floor "in" mark of a member calories does not follow,
// sequenced after it started, ends it with status 1, and the supervisor's restart lists
// the members again (docs/design.md, section 7).

#include "include/algo.h"
#include "include/calories.h"
#include "include/lib_ams.h"
#include "include/lib_x2cli.h"
#include "json.h"
#include "rule.h"

#include <map>
#include <set>
#include <string>
#include <vector>

namespace {

enum Kind { kHr, kProfile, kFloor };

// One member's directory, the state calories keeps of it and its output.
struct Home {
    std::string dir;
    calories_rule::Member m;
    lib_x2cli::FCkptstream *out = nullptr;
};

struct Input {
    int home = -1; // index into homes; -1 for a floor
    Kind kind = kHr;
};

std::vector<Home> homes;
std::map<std::string, int> home_of_dir;
std::map<std::string, Input> input_of_name;
std::set<std::string> users; // the users whose homes calories follows
algo::UnTime start_time;
u64 n_in = 0;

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

// A floor mark: end calories when it brings in a member whose streams it does not read,
// so the restart lists them.  A mark sequenced before this incarnation started names
// a member whose streams the listing did not find, and calories passes over it.
void OnFloor(const std::string &text) {
    hjson::Obj rec;
    if (!hjson::ParseObject(text, rec)) {
        return;
    }
    std::string user = hjson::StrOf(rec, "user");
    bool in = hjson::StrOf(rec, "event") == "in";
    algo::UnTime seq_time = lib_x2cli::_db.c_ckpt->seq_time;
    if (in && !user.empty() && !users.count(user) && seq_time.value > start_time.value) {
        prlog("calories.new_member"
              <<Keyval("user", Ptr(user))
              <<Keyval("comment", "a restart lists the member's streams"));
        lib_x2cli::CkptFail();
        algo_lib::_db.exit_code = 1;
        algo_lib::ReqExitMainLoop();
    }
}

// h_ckpt_input: fold one input record, and take a checkpoint every ckpt_every inputs.
void InputCb(calories::FDb &db, ams::MsgHeader &msg) {
    lib_x2cli::FCkptstream *cur = lib_x2cli::_db.c_ckpt->c_cur;
    auto it = cur ? input_of_name.find(Str(cur->name)) : input_of_name.end();
    bool ok = false;
    std::string text = TextOf(msg, ok);
    if (ok && it != input_of_name.end()) {
        const Input &in = it->second;
        if (in.kind == kFloor) {
            OnFloor(text);
        } else {
            Home &home = homes[in.home];
            std::vector<std::string> out;
            if (in.kind == kHr) {
                calories_rule::OnHr(home.m, text, double(db.cmdline.since), out);
            } else {
                calories_rule::OnProfile(home.m, text);
            }
            for (const std::string &rec : out) {
                Publish(rec, home.out, false);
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

// h_ckpt_snap: one record per member.
void SnapCb(calories::FDb &, lib_x2cli::FCkptstream &) {
    for (const Home &home : homes) {
        Publish(calories_rule::SnapOf(home.dir, home.m), nullptr, true);
    }
    prlog("calories.ckpt"<<Keyval("n_in", n_in)<<Keyval("n_member", u64(homes.size())));
}

// h_ckpt_state: restore one member; a member calories no longer reads is passed over.
void StateCb(calories::FDb &, ams::MsgHeader &msg) {
    bool ok = false;
    std::string text = TextOf(msg, ok);
    std::string dir;
    calories_rule::Member m;
    if (ok && calories_rule::FromSnap(text, dir, m)) {
        auto it = home_of_dir.find(dir);
        if (it != home_of_dir.end()) {
            homes[it->second].m = m;
        }
    }
}

// h_ckpt_reset: empty the state before a resume.
void ResetCb() {
    for (Home &home : homes) {
        home.m = calories_rule::Member();
    }
}

void AuthOkCb() {
    lib_x2cli::CkptBegin();
}

// Add the input PATH, <dir>/<kind>.
void AddInput(const std::string &path) {
    size_t slash = path.rfind('/');
    std::string dir = slash == std::string::npos ? std::string() : path.substr(0, slash);
    std::string name = slash == std::string::npos ? path : path.substr(slash + 1);
    static const std::map<std::string, Kind> kinds = {{"hr", kHr}, {"profile", kProfile}};
    auto kind = kinds.find(name);
    if (dir.empty() || kind == kinds.end() || input_of_name.count(path)) {
        prerr("calories.bad_input"<<Keyval("path", Ptr(path))
              <<Keyval("comment", "an input is <dir>/hr or profile, named once"));
        return;
    }
    auto it = home_of_dir.find(dir);
    if (it == home_of_dir.end()) {
        it = home_of_dir.emplace(dir, int(homes.size())).first;
        homes.push_back(Home());
        homes.back().dir = dir;
        users.insert(UserOf(dir));
    }
    input_of_name[path] = Input{it->second, kind->second};
    lib_x2cli::CkptAddInput(Ptr(path));
}

} // namespace

// Declare the streams, bring up the native-api client, and let MainLoop run the
// checkpoint sequence until the supervisor stops calories.
void calories::Main() {
    start_time = algo::CurrUnTime();
    lib_x2cli::Init();
    lib_x2cli::_db.cmdline.procname = "calories";
    lib_x2cli::_db.cmdline.quiet = true;
    lib_x2cli::CkptInit(_db.cmdline.cut, _db.cmdline.snap);
    // The first output is known by its place alone (lib_x2cli::CkptAddOutput), so it is
    // a stream calories never writes, and members may come and go behind it.
    lib_x2cli::CkptAddOutput(_db.cmdline.anchor);
    for (const std::string &path : SplitCsv(_db.cmdline.in)) {
        AddInput(path);
    }
    for (const std::string &path : SplitCsv(_db.cmdline.floor)) {
        input_of_name[path] = Input{-1, kFloor};
        lib_x2cli::CkptAddInput(Ptr(path));
    }
    for (Home &home : homes) {
        std::string out = home.dir + "/calories";
        home.out = &lib_x2cli::CkptAddOutput(Ptr(out));
    }
    prlog("calories.start"<<Keyval("n_member", u64(homes.size()))<<Keyval("n_input", u64(input_of_name.size())));
    lib_x2cli::h_ckpt_state_Set2(_db, StateCb);
    lib_x2cli::h_ckpt_input_Set2(_db, InputCb);
    lib_x2cli::h_ckpt_snap_Set2(_db, SnapCb);
    lib_x2cli::h_ckpt_reset_Set0(ResetCb);
    lib_x2cli::h_auth_ok_Set0(AuthOkCb);
    lib_x2cli::BeginConnect(_db.cmdline.proc);
    calories::MainLoop();
}
