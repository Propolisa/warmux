/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * The planner: a utility AI over every tool the game has.
 *
 * Targets() weighs each enemy for this team: revenge first (the character
 * who hurt us most, recency weighted; once dead, its team; once gone, the
 * player behind it), then finishing the weak and stopping who threatens
 * us. Tactic generators (ballistic, hitscan, melee, placed, strike, walker,
 * kamikaze, and the setups: teleport, jetpack, walk, girder, dig) queue
 * evaluation tasks; Think() runs them within a work budget per call, so a
 * turn's search spreads over frames, and every candidate is scored by the
 * same utility: expected damage and kills on enemies (by their worth),
 * minus friendly fire and risk to the actor (by its personality), minus the
 * cost of scarce ammo. Skill sets the budget, the search's resolution and
 * the hand's shake. Engine-free and deterministic for a given roll().
 *****************************************************************************/

#ifndef AI_PLANNER_H
#define AI_PLANNER_H

#include <functional>
#include <memory>
#include <string>
#include <vector>
#include "ai/ai_ballistics.h"
#include "ai/ai_plan.h"

namespace ai {

// How good an AI is (the team's "dumb", "default" or "strong").
struct Skill {
  const char* name;
  long budget;        // work units (simulation steps) per turn's search
  int angles, strengths;
  int refine;         // local search rounds around the best shots
  float aim_noise;    // σ of the aim's error (radians)
  float power_noise;  // σ of the charge's error (fraction)
  float blunder;      // chance to play one of the next best plans instead
  int actors;         // how many teammates it considers to play (when it may choose)
  bool setups;        // plans over several turns (teleport, dig, girders...)
  float turn_share;   // of each turn's time it plays (the rest it leaves unused)
  float band;         // a plan this near the best (share of its worth) is the character's to pick by taste
};
const Skill& SkillFor(const std::string& ai_name);

struct Targets {
  std::vector<float> worth;   // per fighter: what hurting it is worth (0: friend or dead)
  int nemesis = -1;           // fighter revenge points at (-1: none alive)
  int nemesis_team = -1;      // team revenge points at
  std::string nemesis_player; // player revenge points at
  float grudge = 0;           // how hot the grudge is (damage, recency weighted)
  int focus = -1;             // the enemy most worth hurting
};
Targets Assess(const World& world, const Memory& memory, int actor);

const float kPressureReach = 250; // px from an enemy a harmless shot may land to be played
const float kSetupThreshold = 12; // below this, a setup beats a feeble attack
const float kShotWorth = 30;      // a clear shot next turn, in damage
// The air hammer digs 15 px a jolt, one as it is pressed and then one each 220 ms
// it is held (MIN_TIME_BETWEEN_JOLT and the swing between): held this long for so
// many jolts (measured: 19 jolts in 4 s, 285 px down).
const float kHammerJoltPx = 15;
inline int HammerHoldMs(float jolts) { return int(std::max(0.f, jolts - 1) * 220 + 110); }
// What being seen at a place costs, in damage: the hurt that comes back through its lines.
inline float SeenHurt(float exposure, float fear) { return 8 * (0.5f + fear) * exposure; }

typedef std::function<float()> Roll; // uniform in [0, 1)

// The way to the enemies, once a turn (ai_reach.cpp): standing spots a column
// apart, linked by walks, jumps, drops and the tools at hand; each spot holds
// the time (ms) from it to an enemy's side.
struct Nav {
  static const int kCol = 16;
  std::vector<Vec> at;
  std::vector<float> ms;
  std::vector<std::vector<int>> cols; // spots by column
  std::vector<std::vector<std::pair<int, float>>> back; // while built: links into each spot (from, ms); last: a teleport's
  // Spots no way leads from to an enemy: how far (px, as the crow flies) the nearest
  // spot one does lead from (none: an enemy) is, or a box, by the best walk there
  // (-1: the spot does lead there); `far`: the longest way (ms).
  std::vector<float> gap;
  std::vector<int> linked; // the spots a way leads from
  std::vector<std::vector<int>> out; // the links out of each spot (last: a teleport's landing)
  float far = 0;
  // Time from p to an enemy's side; -1 when no spot is near p or none leads there.
  float MsFrom(Vec p, float walk_speed) const;
  // From p (a spot cut off), its gap; -1 when none.
  float GapFrom(Vec p) const;
  // Whether a way leads on from `to` (to an enemy) or back to `from`: not a pocket
  // it cannot leave (true when either is on no spot).
  bool Leaves(Vec to, Vec from) const;
  // The spots a way leads to from p's (empty when p is on no spot).
  std::vector<bool> Region(Vec p) const;
  int Near(Vec p, float* d) const; // the spot nearest p (a column either side, 30 px up or down), -1: none
};

class Planner {
public:
  // `field`: the turn's distance field, shared by its moves (built here if need be);
  // none: the planner builds its own.
  // `nested`: a search from another spot for Positions (no moves of its own).
  Planner(const World& world, const Memory& memory, const Skill& skill, int actor, Roll roll,
          DistanceField* field = nullptr, bool nested = false);
  ~Planner();
  // Runs search tasks until `slice` work units are spent; true when done.
  bool Think(long slice);
  bool Done() const { return next >= tasks.size(); }
  // The plan to play (with the hand's shake and blunders), or a setup: never a pass.
  Plan Choose();
  // The last rungs of Choose's ladder: a shot that hurts none of ours, landing as
  // near an enemy as a quick sweep finds (none: empty); a word and the safest hop.
  Plan Speculate(bool desperate = false) const;
  Plan Show() const;
  // Where the chosen plan's retreat goes after a timed blow (-1: it stays), and what it gains.
  Vec retreat{-1, -1};
  float retreat_gain = 0;
  const std::vector<Plan>& Best() const { return best; }
  const std::vector<Plan>& ToolBest() const { return tool_best; } // per tool (empty: none found)
  const Targets& GetTargets() const { return targets; }
  long WorkUsed() const { return work.used; }
  long Budget() const { return budget; }
  long ReachBudget() const { return reach_budget; } // of it, kept for Reach
  long GroundWork() const { return search_start; }   // of it, the turn's ground (distance field)
  // The utility a plan needs to be kept among the best so far.
  float Bar() const;
  // Bias the utility of plans using these tools (a gag's whim: pyromania...).
  void Favor(Tool t, float factor) { favor[t] = factor; }
  // The turn already moved once: no more temperament moves (hiding, charging).
  void Settled() { settled = true; }
  // The move temperament asks for before acting (a coward's cover, a hothead's charge).
  const Plan& Reposition() const { return reposition; }
  float Fear() const { return fear; }   // temperament this turn (logs)
  float Dare() const { return dare; }
  const std::string& SkipWhy() const { return skip_why; } // why Choose() found no blow (logs)
  // Where moves got stuck this turn: plans heading there again are dropped.
  void Blocked(const std::vector<Vec>& goals) { blocked = goals; }
  // The shot a move was made for (Plan::then): scored again first, from here.
  void Follow(const Plan& shot);

  // Utility of an outcome for `actor` using `tool` (exposed for tests).
  float Utility(const Outcome& o, int actor, Tool tool) const;

private:
  void Retreat(Plan& plan);
  const World& world;
  const Memory& memory;
  const Skill& skill;
  int actor;
  Roll roll;
  Targets targets;
  Work work;
  std::vector<std::function<void()>> tasks;
  size_t next = 0;
  size_t finish_from = 0;     // tasks from here on have the last fifth of the budget
  std::vector<Plan> best;     // the best plans so far, best first
  std::vector<Plan> tool_best; // per tool, its best plan so far (the character's choice among them)
  std::vector<float> overused; // per tool, how far past its fair share of the match's shots (Novelty)
  Plan pressure;              // the harmless shot landing nearest an enemy (see Consider)
  float pressure_distance = 1e9f;
  float pressure_rank = 1e9f;  // its distance over the tool's freshness (Novelty)
  std::vector<std::pair<float, Plan>> pressures; // per tool, its harmless shot nearest an enemy (distance, plan)
  void PickPressure();         // of those near enough, the one the character likes and the match has seen least
  float favor[TOOL_COUNT];
  bool settled = false;
  // The active fighter's walk to safety before another one acts (a mid-turn switch).
  Plan Handover(const Plan& next) const;
  float fear = 0, dare = 0;
  Plan reposition;            // played first when temperament wants it enough
  Nav nav;                    // built by Reach's first task
  std::string skip_why;
  std::string reach_note; // where Reach found us: the way to an enemy, or the gap (logs)
  std::vector<Vec> blocked;
  DistanceField own_field;
  DistanceField* field;
  long budget;                // the skill's, and more for Positions when the turn is long
  size_t positions_from = 0;  // its tasks: past the skill's own budget
  bool rescue = false;        // a short turn's Positions: only when nothing here is worth a blow
  size_t reach_from = 0;      // Reach's tasks: a budget of their own (a turn with no blow must still move)
  long reach_budget = 0;
  size_t searched_from = 0;   // the first search task (once the field is ready)
  long search_start = 0;      // the work the field took (the search's budget comes on top)
  // Positions: the same search from spots in walking reach, each in its world.
  struct Spot {
    Vec at;
    Plan move;                // the way there (a walk, a jump)
    World world;
    Skill skill;
    std::unique_ptr<Planner> planner;
  };
  std::vector<std::unique_ptr<Spot>> spots;
  void PositionSpots();
  void PositionThink(size_t k, long slice);
  void Positions();

  void Consider(Plan p);
  Plan Fallback() const;
  // What the board around each fighter is like (Sense: a mask of ai_planner.cpp's
  // Scene), what that makes a plan's tool worth (Flavour), and how tired the
  // fighter and its team are of the tool (Novelty: 1, fresh, down to its taste for reruns).
  std::vector<int> scenes; // per fighter, -1: not sensed yet
  int Sense(int who);
  void Flavour(Plan& p);
  float Novelty(int who, Tool t) const;
  float Taste(int who, Tool t) const; // the character's liking for a tool (its traits')
  bool Usable(Tool t) const { return world.tools[t].usable; }
  float AmmoCost(Tool t) const;
  // A box's worth to `me` (a medkit to the hurt, a crate the more our arsenal is spent),
  // and the boxes picked up on the way: walking from `from` to `to`, or landing at `to` (from == to).
  float BoxWant(const Thing& b, const Fighter& me) const;
  float BoxesOn(const Fighter& me, Vec from, Vec to) const;
  std::vector<int> Actors() const;

  void Ballistic(int who, Tool t, bool right, int angle_index, int strength_index);
  void SteppedSpots(int who);
  void SteppedShot(int who, Tool t, int spot, int angle_index);
  struct StepSpot { Vec at; float drop; };
  int match_shots = 0;          // the match's attack shots so far
  std::vector<bool> capped;     // tools past their share of the match's shots: for kills only
  std::vector<StepSpot> step_spots; // spots a step aside to lob from (SteppedSpots)
  void Hitscan(int who, Tool t);
  // The blows at arm's length; `from`: a world where `who` stands elsewhere (Approach).
  void Melee(int who, Tool t, const World* from = nullptr);
  void Flamer(int who, const World* from = nullptr);
  void Placed(int who, Tool t, const World* from = nullptr);
  // A place a move gets `who` to this turn: on foot either way (`walks`), a jump from
  // here or where a walk stops, a step off the edge there; `ms`: what it takes.
  struct Way { Vec at; Plan move; float ms; };
  std::vector<Way> Ways(int who, float move_ms, float risk, bool walks);
  // Those blows from where a jump or a step off a ledge lands near an enemy: the
  // move, then think again there (Consider turns each into the move, by `via`).
  void Approach(int who, int k); // k: 0 finds the ways, then each close tool
  std::vector<Way> approach_ways;
  const Way* via = nullptr;
  void Strike(int who, Tool t);
  float Fit(const Plan& p, int scene) const;
  void Walker(int who, Tool t, int nth); // at the nth enemy (the one we are after, then the nearest)
  void Penguin(int who, int target);
  TuxMap tux_map;             // the supertux's ways from the actor
  float TuxSeconds() const;
  void Kamikaze(int who);
  void Setups(int who);
  void Reach(int who, int part); // ai_reach.cpp: part of ReachParts()
  void BuildNav(int who, int step); // ai_reach.cpp: the way to the enemies, in slices
  void NavSpots(int who);
  void NavLinks(int who, int spot);
  void NavWays(int who);
  void Temper(int who);
  void Graves(int who);
  void GraveSim(int who, int k);
  void GraveEnd(int who, int k);
  World Aftermath(const Outcome& now, const Terrain* ground);
  struct GraveSetup {
    float score; size_t landing; int victim;
    // GraveSim's half, for GraveEnd: the setup shot, its blast and next turn in the dug ground.
    Plan plan; Outcome now; float u_now = 0, later = 0; int tries = 0;
  };
  std::vector<GraveSetup> grave_setups; // picked by Graves, simulated one per task
  void BarrelShots(int who, Tool t);
  // Every scored shot's landing, for the grave search to pick setups from.
  struct Landing { int who; Tool tool; bool right; float angle, strength; int fuse; Vec at; };
  std::vector<Landing> landings;
public:
  // Turn two of a grave plan: the best finisher on `victim` resting at `at` in
  // `after` (a world with the setup's holes), as a utility for `who`. Blasts tried
  // at most `*tries` (in: the most, out: how many), cut short past kFinisherWork.
  float Finisher(const World& after, int who, int victim, Vec at, Tool* tool, int* tries = nullptr);
private:
  void Refine(size_t k, int round);
  void RefineAround(const Plan& p, int round);
  void RefineTool(Tool t, int round); // the character's favourite tools: refined whatever their rank
  Plan Personal(); // the plan the character likes best among those nearly as good as the best
  float Gauss(float sigma);
};

// Where a character standing near x would be (its centre), from a height hint,
// on ground at most `depth` px below it.
bool StandAt(const World& world, float x, float y_hint, float h, Vec* out, float depth = 120);
// The highest place at x where a character of height h can stand, above the water.
bool LandingAt(const World& world, float x, float h, Vec* out);
// Moves a standing spot so that f's whole box fits there, as teleportation wants.
bool TeleportSpot(const World& world, const Fighter& f, Vec* spot);
// Can `f` walk from its place to x? Gives the place reached (as far as it got,
// when it cannot) and the largest drop on the way: any, under a parachute.
bool Walkable(const World& world, const Fighter& f, float x, Vec* end, float* drop, bool parachute = false);
// A splitting projectile's fragments set off at `at`: the damage each fighter may
// expect from them; `worst`: the most one may do to fighter `who`.
std::vector<float> Fragments(const World& world, const ToolSpec& spec, Vec at, Vec corner, float fuse,
                             Work& work, int who, int* worst);

// What ending up at `at` may cost `me`, in expected damage: barrels and mines
// that may go off by it, an edge over the water or the void a blast would put
// it over, a pit a lob would stay in.
float Peril(const World& world, const Fighter& me, Vec at);
// What a splitting projectile come to rest as `f` may do with its fragments to
// `who` and its friends (weighed as the planner weighs it); `worst`: the most
// one fragment may do to `who`.
float FragmentDread(const World& world, const ToolSpec& spec, const Flight& f, float fuse, int who, Work& work,
                    int* worst);
// Walking from where `me` is to `to`: the mines it would walk over (their damage),
// and the fall off the largest `drop` (px) on the way.
float PathPeril(const World& world, const Fighter& me, Vec to, float drop = 0);
// A jetpack flight's time (ms) over `px` on its fuel; 1e9 out of its reach.
float JetpackMs(const World& world, float px);
// The tanks (each an ammo) it burns: 0 out of its reach.
const int kMaxTanks = 3;
int JetpackTanks(const World& world, float px);
// A jetpack flight's way (FlyToCommand flies it): up to the cruise height, across, down.
// The blowtorch's aim that keeps a tunnel level: its hole (half the bearer's diagonal
// across, `range` ahead of the centre) no lower than the feet, else each step sinks.
inline float TorchLevelAim(const Fighter& me, float range)
{
  float r = std::sqrt(me.w * me.w + me.h * me.h) / 2;
  float s = (me.h / 2 - r - 2) / std::max(1.f, range);
  return std::asin(std::max(-0.7f, std::min(0.f, s)));
}
inline float JetpackCruise(Vec from, Vec to) { return std::min(from.y, to.y) - 20; }
// The body clears that way (its sides and head), through open air.
bool JetpackClear(const World& world, const Fighter& me, Vec to);
// A girder (the construct sprite, kGirderW by kGirderH flat) is laid only where its
// whole box (w by h as turned) is clear of ground, characters and objects (ai_reach.cpp).
extern const float kGirderW, kGirderH;
bool GirderRoom(const World& world, Vec centre, float w, float h);
// How exposed a spot is: for each enemy, a clear line (closer: worse), plus open
// sky above (airstrikes, lobs). 0: hidden.
float Exposure(const World& world, const Fighter& me, Vec at);
// What standing at `at` promises `me` for the next turn: a clear line to an enemy in range, or nearness
// (all that counts with only blows at arm's length: a walk next turn gets there).
float Prospect(const World& world, const Fighter& me, Vec at, bool melee_only = false);
// Ground clearance (px) a rope swing starts from: climbed to before pumping.
extern const float kSwingClearance;
// The tasks a turn's search for a move (Planner::Reach) is cut into.
int ReachParts(const World& world);

// A melee tool's reach (px), and whether `me`'s swing from `stand`, facing right or left,
// at `angle` (relative to the facing, negative is up) touches fighter `e`.
float MeleeReach(const ToolSpec& spec);
// The aim (relative to the facing, clamped to the tool's range) from `stand` at `target`.
float AimAt(const Fighter& me, Vec stand, bool right, Vec target, const ToolSpec& spec);
bool SwingHits(const Fighter& me, Vec stand, bool right, float angle, const ToolSpec& spec, const Fighter& e);

} // namespace ai

#endif
