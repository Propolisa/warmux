/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * The planner (see ai_planner.h).
 *****************************************************************************/

#include <algorithm>
#include <numeric>
#include <functional>
#include "ai/ai_planner.h"
#include "ai/ai_gags.h"

namespace ai {

static const float kPi = 3.14159265f;
// Positions (a long turn's search from other spots): from how much move time
// (ms; a classic turn has none) and per how much more one more budget, up to how
// many times the skill's budget, the spots, slices each,
// the time kept for the shot, how much of its utility a spot's best shot is
// trusted with, and by how much it must beat the best from here.
static const float kPositionsFrom = 60000, kPositionsPer = 40000, kPositionsMax = 2;
static const size_t kPositionSpots = 6;
static const int kPositionSlices = 32;
static const float kPositionsShotMs = 15000;
static const float kPositionTrust = 0.85f, kPositionGain = 10;
// A turn with no blow worth playing from here (every kick would rain its
// fragments back on us): Positions all the same, with this much budget more.
static const float kRescueShare = 1;
static const float kNoveltyFade = 0.93f;   // a turn on, a tool's last use counts this much less
static const int kFairShots = 8;           // match shots before a tool's share of them counts
static const int kMaxQuietTurns = 2;       // own turns in a row that hurt no enemy before a feeble blow will do
static const float kSkyWorthy = 40;        // damage below which a strike is a scratch
static const float kClickShake = 600;      // px of a strike's click off its mark per radian of aim noise
static const float kStrikeSpread = 4;      // an air strike's row of bombs forgives that much more: shaken as much more
static const float kOveruse = 3.0f;
static const float kPriorShots = 20;       // virtual shots, evenly over the tools on offer, a match starts with
static const float kMaxShare = 0.04f;      // a tool's share of the match's shots past which only a kill may use it (pooled, its first use and kills bring it to about 5%)
static const float kKillBonus = 40;        // a kill is worth this much damage on top
static const float kFuelUnitMs = 100;       // a jetpack fuel unit lasts this long (DELTA_FUEL_DOWN)
static const float kSaveShare = 0.3f;        // of a scarce weapon's worth kept for later (the last one, a saver's, early)
static const float kTrapSure = 0.5f;        // a mine on an enemy's way, as sure as a victim meets it at best
static const float kMineFling = 20;        // what a mine's fling may add to its blast (fall damage)
static const size_t kKeep = 8;             // best plans kept (refinement, blunders)
// Mid-turn switching: what a swap of fighters costs, what a walk to safety
// must gain (Exposure and Peril, in damage), the time it may take, and the
// time kept for the next fighter's thinking and acting.
static const float kSwitchPrice = 10, kHandoverGain = 8;
static const float kHandoverMs = 5000, kHandoverReserveMs = 20000, kSwitchMs = 1000;
static const int kGraveSims = 4;           // grave setups simulated per turn
static const long kFinisherWork = 7000;    // a finisher's blasts stop past this much work
static const long kTuxCells = 4000;        // the supertux's map cells searched per task

// ---------------------------------------------------------------------------
// Skill levels

const Skill& SkillFor(const std::string& ai_name)
{
  // turn: the share of each turn's time it moves and shoots in (a slow mind
  // leaves time on the clock); the strong one uses all of it.
  //                              budget  ang str ref  aim    power blunder actors setups turn
  static const Skill dumb    = { "dumb",     80000, 10, 3, 0, 0.110f, 0.10f, 0.35f, 1, false, 0.5f, 0.35f };
  static const Skill normal  = { "default", 200000, 14, 6, 1, 0.025f, 0.035f, 0.06f, 3, true,  0.8f, 0.40f };
  static const Skill strong  = { "strong",  400000, 18, 8, 2, 0.006f, 0.01f, 0.00f, 6, true,  1.0f, 0.70f };
  if (ai_name == "dumb") return dumb;
  if (ai_name == "strong") return strong;
  return normal;
}

// ---------------------------------------------------------------------------
// Targets: revenge (character, then team, then player), finishing, threat

Targets Assess(const World& world, const Memory& memory, int actor)
{
  Targets t;
  const Fighter& me = world.fighters[actor];
  const int team = me.who.team;
  const float grudge_trait = me.traits[GRUDGE];
  t.worth.assign(world.fighters.size(), 0.f);

  // The character responsible: the team's grudge plus this one's own, doubled.
  float top = 0;
  int responsible = -1;
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& f = world.fighters[i];
    if (!world.Enemies(me, f))
      continue;
    // (The loyal take the team's wounds, its fallen above all, to heart as their own.)
    float g = (0.5f + me.traits[LOYALTY]) * memory.GrudgeAgainst(team, f.who) + 2 * memory.PersonalGrudge(me.who, f.who);
    if (g > top) { top = g; responsible = int(i); }
  }
  t.grudge = top;
  if (responsible >= 0) {
    const Fighter& r = world.fighters[responsible];
    t.nemesis_team = r.who.team;
    t.nemesis_player = memory.Player(r.who.team);
    if (r.alive)
      t.nemesis = responsible;
    else if (!(r.who.team < (int)world.teams.size() && world.teams[r.who.team].alive > 0))
      t.nemesis_team = -1; // the team is gone: the player remains
  }

  // How much revenge weighs: the personality's grudge, the grudge's heat.
  float heat = std::min(1.f, top / 40.f);
  float revenge = (0.5f + 2.5f * grudge_trait) * heat; // the grudge-bearer hunts it down
  float best = 0;
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& f = world.fighters[i];
    if (!f.alive || !world.Enemies(me, f))
      continue;
    float w = 1 + 0.3f * (me.traits[AGGRESSION] - 0.5f);
    if (int(i) == t.nemesis)
      w += revenge;
    else if (f.who.team == t.nemesis_team)
      w += 0.5f * revenge;
    else if (!t.nemesis_player.empty() && memory.Player(f.who.team) == t.nemesis_player)
      w += 0.25f * revenge;
    w += 0.3f * std::max(0.f, 1 - float(f.energy) / world.start_energy); // finish the weak
    for (const Fighter& friend_ : world.fighters)        // stop who threatens us
      if (friend_.alive && !world.Enemies(me, friend_) && friend_.pos.Dist(f.pos) < 150) {
        w += 0.15f * (1 + me.traits[LOYALTY]);
        break;
      }
    t.worth[i] = w;
    if (w > best) { best = w; t.focus = int(i); }
  }
  return t;
}

// ---------------------------------------------------------------------------
// Terrain helpers

bool StandAt(const World& world, float x, float y_hint, float h, Vec* out, float depth)
{
  int top = std::max(0, int(y_hint) - 40);
  int ground = -1;
  for (int y = top; y < std::min(float(world.height), y_hint + depth); y++) {
    if (float(y) >= world.water_y)
      return false;
    if (world.Solid(int(x), y) && (y == top || !world.Solid(int(x), y - 1))) { ground = y; break; }
  }
  if (ground < 0)
    return false;
  *out = Vec(x, ground - h / 2 - 1);
  return world.Fits(*out, 10, h - 4);
}

bool LandingAt(const World& world, float x, float h, Vec* out)
{
  int bottom = std::min(world.height, int(world.water_y) - 40);
  for (int y = 1; y < bottom; y++)
    if (world.Solid(int(x), y) && !world.Solid(int(x), y - 1)) {
      *out = Vec(x, y - h / 2 - 1);
      if (world.Fits(*out, 10, h - 4))
        return true;
    }
  return false;
}

bool TeleportSpot(const World& world, const Fighter& f, Vec* spot)
{
  // The game wants the whole box free (Teleportation::CanLandAt, asked when the
  // ground is the game's): lift it a little off the ground.
  for (float lift = 2; lift <= 10; lift += 4) {
    Vec s = *spot - Vec(0, lift);
    bool lands = false;
    if (world.terrain && world.terrain->RulesTeleport(s, &lands) ? lands : world.Fits(s, f.w + 2, f.h + 2)) {
      *spot = s;
      return true;
    }
  }
  return false;
}

// A step to `from` with the parachute taken (Parachute::Refresh): off an edge, it
// drops until falling fast enough to open it, stops, then sinks, blown by the wind
// and pushed over x by the keys (WalkToCommand) until it lands.
static bool Parachuted(const World& world, const Fighter& f, Vec from, float x, Vec* out)
{
  const ToolSpec& chute = world.tools[PARACHUTE];
  const Ballistics& b = world.fighter_body;
  const float g = world.gravity * b.gravity_factor, k = kAirResistance * chute.body.air_resist, dt = 0.02f;
  Vec pos(from.x, from.y + world.safe_fall * world.safe_fall / (2 * g) * kPixelPerMeter), v;
  if (StandAt(world, from.x, from.y, f.h, out, world.height) && out->y <= pos.y)
    return true; // down before it opens, unhurt
  for (float t = 0; t < world.MoveMs() / 1000.f; t += dt) {
    float side = x > pos.x ? chute.strength : -chute.strength;
    v.x += (world.wind * chute.body.wind_factor + side - k * v.x) / b.mass * dt;
    v.y += (g * b.mass - k * v.y) / b.mass * dt;
    Vec next = pos + v * (dt * kPixelPerMeter);
    if (world.Outside(next) || world.InWater(next))
      return false;
    if (!world.Fits(next, 10, f.h - 4))
      return StandAt(world, pos.x, pos.y, f.h, out, world.height);
    pos = next;
  }
  return false;
}

bool Walkable(const World& world, const Fighter& f, float x, Vec* end, float* drop, bool parachute)
{
  const float kClimb = 30; // the game's MAX_CLIMBING_HEIGHT: a step it walks up
  Vec pos = f.pos;
  float worst = 0;
  float dir = x > pos.x ? 1.f : -1.f;
  while ((x - pos.x) * dir > 0) {
    Vec next;
    float nx = pos.x + 4 * dir;
    // Down a slope too steep to find ground under the middle: as the game does, the
    // box steps on in the air and drops until it rests.
    bool stands = parachute ? Parachuted(world, f, Vec(nx, pos.y), x, &next) : StandAt(world, nx, pos.y, f.h, &next, 120);
    if (!stands && world.Fits(Vec(nx, pos.y), 10, f.h - 4)) {
      next = Vec(nx, pos.y);
      while (next.y - pos.y < 40 && world.Fits(next + Vec(0, 2), 10, f.h - 4))
        next.y += 2;
      stands = next.y - pos.y < 40 && !world.InWater(next);
    }
    // Blocked: how far it got.
    bool body = false; // characters do not walk through each other, nor through barrels
    float bx = dir > 0 ? std::min(nx, x) : std::max(nx, x);
    for (const Fighter& c : world.fighters)
      body = body || (c.alive && !(c.who == f.who) && std::fabs(c.pos.x - bx) < (c.w + f.w) / 2 &&
                      std::fabs(c.pos.y - pos.y) < f.h && std::fabs(c.pos.x - bx) < std::fabs(c.pos.x - pos.x));
    for (const Thing& t : world.things)
      body = body || (t.kind == Thing::BARREL && bx + f.w / 2 > t.pos.x + t.lo.x && bx - f.w / 2 < t.pos.x + t.hi.x &&
                      std::fabs(t.pos.y - pos.y) < f.h && std::fabs(t.pos.x - bx) < std::fabs(t.pos.x - pos.x));
    if (body || !stands || next.y < pos.y - kClimb) { // no ground, a step too high (a wall), someone
      *end = pos;
      *drop = worst;
      return false;
    }
    worst = std::max(worst, next.y - pos.y);
    pos = next;
  }
  *end = pos;
  *drop = worst;
  return true;
}

// ---------------------------------------------------------------------------
// Plans

Plan& Plan::Shoot(Tool t, bool right, float angle, float strength, int fuse)
{
  Select(t).Face(right).Aim(angle);
  if (fuse > 0)
    Fuse(fuse);
  return Fire(strength);
}

bool MoveGoal(const Plan& plan, Vec* goal)
{
  for (const Step& s : plan.steps) {
    if (s.kind == Step::WALK_TO) { *goal = Vec(s.a, -1); return true; }
    if (s.kind == Step::FLY_TO || s.kind == Step::SWING_TO) { *goal = s.p; return true; }
    if (s.kind == Step::CLICK && plan.tool == TELEPORTATION) { *goal = s.p; return true; }
    if ((s.kind == Step::JUMP || s.kind == Step::HIGH_JUMP || s.kind == Step::BACK_JUMP) && plan.impact.x >= 0) {
      *goal = plan.impact; // where it was to land
      return true;
    }
  }
  return false;
}

bool Validate(const World& world, const Plan& plan, std::string* why)
{
  auto fail = [&](const std::string& w) { if (why) *why = w; return false; };
  if (plan.actor < 0 || plan.actor >= (int)world.fighters.size())
    return fail("no actor");
  const Fighter& me = world.fighters[plan.actor];
  if (!me.alive)
    return fail("actor dead");
  if (!me.active && !world.can_choose_character)
    return fail("actor not selectable");
  if (plan.steps.empty())
    return fail("no steps");
  Tool selected = NO_TOOL;
  for (const Step& s : plan.steps) {
    switch (s.kind) {
    case Step::SELECT:
      if (s.tool < 0 || s.tool >= TOOL_COUNT || !world.tools[s.tool].usable)
        return fail("tool not usable");
      selected = s.tool;
      break;
    case Step::AIM: {
      if (selected == NO_TOOL)
        return fail("aim before select");
      const ToolSpec& t = world.tools[selected];
      if (-s.a < t.min_angle - 1e-3f || -s.a > t.max_angle + 1e-3f)
        return fail("angle out of range");
      break;
    }
    case Step::FIRE: case Step::CLICK: case Step::HOLD_FIRE: case Step::FUSE: case Step::GIRDER_ANGLE:
      if (selected == NO_TOOL)
        return fail("fire before select");
      if (s.kind == Step::FIRE && s.a > world.tools[selected].max_strength + 1e-3f)
        return fail("too strong");
      break;
    case Step::WALK_TO:
      if (s.a < 0 || s.a >= world.width)
        return fail("walk off the map");
      break;
    case Step::BARK:
      if (s.i < 0)
        return fail("bark without a line");
      break;
    default:
      break;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// The planner

// 0..n-1 coarse to fine (the middle, the quarters, the eighths...): a search
// the budget cuts short has still swept the whole range, only more coarsely.
static std::vector<int> SpreadOrder(int n)
{
  std::vector<int> order;
  std::vector<bool> seen(size_t(std::max(0, n)), false);
  for (unsigned k = 0; int(order.size()) < n; k++) {
    float f = 0.5f; // van der Corput, from the middle: 1/2, 0, 3/4, 1/4, 5/8...
    float half = 1;
    for (unsigned b = k; b; b >>= 1) {
      half /= 2;
      if (b & 1) f += half;
    }
    int i = std::min(n - 1, int((f >= 1 ? f - 1 : f) * n));
    if (!seen[size_t(i)]) {
      seen[size_t(i)] = true;
      order.push_back(i);
    }
  }
  return order;
}

Planner::Planner(const World& w, const Memory& m, const Skill& s, int a, Roll r, DistanceField* f, bool nested)
  : world(w), memory(m), skill(s), actor(a), roll(r), field(f ? f : &own_field), budget(s.budget)
{
  std::fill(favor, favor + TOOL_COUNT, 1.f);
  tool_best.assign(TOOL_COUNT, Plan());
  // The match's shots so far, tool by tool, against a fair share of them (one over
  // the attack tools this game offers): what the field has seen too much of.
  overused.assign(TOOL_COUNT, 0.f);
  {
    int offered = 0, shots = 0;
    for (int t = 0; t < TOOL_COUNT; t++)
      offered += IsAttack(Tool(t)) && Usable(Tool(t));
    std::vector<int> fired(TOOL_COUNT, 0);
    for (const TurnRecord& r : memory.Turns())
      if (r.fired && r.tool >= 0 && r.tool < TOOL_COUNT && IsAttack(Tool(r.tool))) {
        fired[r.tool]++;
        shots++;
      }
    if (shots >= kFairShots)
      for (int t = 0; t < TOOL_COUNT; t++)
        overused[t] = std::max(0.f, float(fired[t]) * offered / shots - 1);
    // Past its share of the match's shots, a tool is done for the match but for a
    // kill: the character's taste picks what else (unless nothing else is left).
    // The match starts as if kPriorShots had gone round all the tools on offer evenly.
    match_shots = shots;
    capped.assign(TOOL_COUNT, false);
    bool other = false;
    const float prior = kPriorShots / std::max(1, offered);
    for (int t = 0; t < TOOL_COUNT; t++) {
      capped[t] = IsAttack(Tool(t)) && fired[t] + prior > kMaxShare * (shots + kPriorShots);
      other = other || (IsAttack(Tool(t)) && Usable(Tool(t)) && t != SUICIDE && !capped[t]);
    }
    if (!other)
      capped.assign(TOOL_COUNT, false);
  }
  pressures.assign(TOOL_COUNT, std::make_pair(1e9f, Plan()));
  targets = Assess(world, memory, actor);

  tasks.push_back([=] { Temper(actor); }); // first: cheap, and never cut short by the budget
  // The distance field the flights step through, a few rows per task (once a turn).
  if (!field->Ready()) {
    tasks.push_back([=] { field->Start(world); });
    for (int r = 0; r < world.height; r += 8 * DistanceField::kCell)
      tasks.push_back([=] { field->Step(world, 8, &work.used); });
  }
  // The field is the turn's ground, not its search: what it cost is added to the
  // budget (a large map's field would otherwise leave no search at all).
  tasks.push_back([=] {
    world.field = field->Ready() ? field : nullptr;
    search_start = work.used;
    budget += search_start;
  });
  searched_from = tasks.size();
  // Every tool gets its look before the budget runs out: the one-task blows first
  // (guns, swings, placed, strikes, walkers: cheap), then the lobs and rockets
  // interleaved, tool by tool at each aim, so that a search cut short has seen each
  // of them coarsely rather than the first few in full and the rest never.
  // Each character looks first (and longest) at what it likes and has not seen much of
  // lately, so a pyromaniac's flamer is never what the budget cut, and a stale rocket is.
  std::vector<std::pair<int, Tool>> lobs;
  for (int who : Actors()) {
    std::vector<Tool> liked;
    for (int t = 0; t < TOOL_COUNT; t++)
      liked.push_back(Tool(t));
    std::vector<float> appeal(TOOL_COUNT); // what it likes and has not seen much of lately: first
    for (int t = 0; t < TOOL_COUNT; t++)
      appeal[t] = Taste(who, Tool(t)) * Novelty(who, Tool(t));
    std::stable_sort(liked.begin(), liked.end(), [&](Tool a, Tool b) { return appeal[a] > appeal[b]; });
    for (Tool tool : liked) {
      int t = tool;
      if (!Usable(tool))
        continue;
      switch (tool) {
      case BAZOOKA: case CLUZOOKA: case GRENADE: case DISCO_GRENADE:
      case CLUSTER_BOMB: case FOOTBOMB: case BOUNCE_BALL: case RIOT_BOMB:
        lobs.push_back(std::make_pair(who, tool));
        break;
      case GUN: case SHOTGUN: case SUBMACHINE_GUN: case SNIPE_RIFLE: case RAIL_GUN:
        tasks.push_back([=] { Hitscan(who, tool); });
        break;
      case BASEBALL: case SLAP: case SYRINGE:
        tasks.push_back([=] { Melee(who, tool); });
        break;
      case FLAMETHROWER:
        tasks.push_back([=] { Flamer(who); });
        break;
      case DYNAMITE: case MINE:
        tasks.push_back([=] { Placed(who, tool); });
        break;
      case AIR_ATTACK: case ANVIL: case AUTO_BAZOOKA:
        tasks.push_back([=] { Strike(who, tool); });
        break;
      case GNU: case POLECAT: // (long runs: after the lobs, below)
        break;
      case SUPERTUX:
        if (who != actor || world.tools[t].speed <= 0)
          break;
        // Its ways (in slices of the map), then a flight to each enemy.
        tasks.push_back([=] { tux_map.Start(world, world.tools[SUPERTUX], world.fighters[who].pos, TuxSeconds()); });
        for (int c = 0; c < (world.width / DistanceField::kCell + 1) * (world.height / DistanceField::kCell + 1); c += kTuxCells)
          tasks.push_back([=] { tux_map.Step(kTuxCells, work); });
        for (size_t i = 0; i < world.fighters.size(); i++)
          tasks.push_back([=] { Penguin(who, int(i)); });
        break;
      case SUICIDE:
        tasks.push_back([=] { Kamikaze(who); });
        break;
      default: // the setups below, or not an attack (skip turn)
        break;
      }
    }
  }
  // (The active fighter's first, then each teammate's.)
  for (int who : Actors())
    for (int a : SpreadOrder(skill.angles)) // small tasks: Think() slices evenly
      for (int si : SpreadOrder(skill.strengths))
        for (const auto& l : lobs) {
          Tool tool = l.second;
          if (l.first != who || si >= (world.tools[tool].max_strength > 0 ? skill.strengths : 1))
            continue;
          tasks.push_back([=] { Ballistic(who, tool, true, a, si); });
          tasks.push_back([=] { Ballistic(who, tool, false, a, si); });
        }
  // What builds on the search above gets a share of the budget kept for it.
  finish_from = tasks.size();
  // First the dearer looks, that the lobs above must not starve: the walkers' long
  // runs (a task at each of the few enemies), the close blows a jump away.
  for (int who : Actors())
    for (Tool t : { GNU, POLECAT })
      if (Usable(t))
        for (int k = 0; k < 3; k++)
          tasks.push_back([=] { Walker(who, t, k); });
  if (skill.setups && !nested)
    for (int k = 0; k <= 5; k++) // the ways, then a close tool each
      tasks.push_back([=] { Approach(actor, k); });
  // A step aside first, for the active fighter's three liked lobs (who plans setups).
  if (skill.setups) {
    tasks.push_back([=] { SteppedSpots(actor); });
    int n = 0;
    for (const auto& l : lobs)
      if (l.first == actor && n++ < 3)
        for (int a = 0; a < 5; a++)
          for (int spot = 0; spot < 2; spot++)
            tasks.push_back([=] { SteppedShot(actor, l.second, spot, a); });
  }
  if (skill.setups) {
    tasks.push_back([=] { Graves(actor); });
    for (int k = 0; k < kGraveSims; k++) { // half a simulated setup per task: even slices
      tasks.push_back([=] { GraveSim(actor, k); });
      tasks.push_back([=] { GraveEnd(actor, k); });
    }
  }
  for (Tool t : { GUN, SHOTGUN, SNIPE_RIFLE, SUBMACHINE_GUN, RAIL_GUN })
    if (Usable(t) && !world.things.empty())
      tasks.push_back([=] { BarrelShots(actor, t); });
  for (int r = 0; r < skill.refine; r++)
    for (size_t k = 0; k < kKeep; k++)
      tasks.push_back([=] { Refine(k, r); });
  // The character's favourite lobs: refined too, a round more, ranked or not.
  for (const auto& l : lobs)
    if (l.first == actor && Taste(actor, l.second) > 1.2f)
      for (int r = 0; r <= skill.refine; r++)
        tasks.push_back([=] { RefineTool(l.second, r); });
  if (skill.setups)
    tasks.push_back([=] { Setups(actor); });
  if (nested)
    return;
  // Reach (when no blow is worth playing, a move toward one): its own share on top,
  // so that a long search for a shot that is not there never leaves the turn idle.
  reach_from = tasks.size();
  // (However slow the mind, a way out takes as much looking for as an ordinary one's.)
  reach_budget = std::max(skill.budget, SkillFor("default").budget) / 3;
  budget += reach_budget;
  for (int k = 0; k < ReachParts(world); k++)
    tasks.push_back([=] { Reach(actor, k); });
  // A long turn's spare time: think again from spots in walking reach, walk to
  // the best and shoot from there (more time, a better shot, not a worse one).
  positions_from = tasks.size();
  // A short turn's: the same, only when nothing here is worth a blow (rather than pass).
  float spare = std::min(kPositionsMax, (world.MoveMs() - kPositionsFrom) / kPositionsPer);
  rescue = !(skill.setups && spare > 0);
  if (rescue)
    spare = kRescueShare;
  else
    budget += long(skill.budget * spare);
  tasks.push_back([=] { PositionSpots(); });
  for (size_t k = 0; k < kPositionSpots; k++)
    for (int i = 0; i < kPositionSlices; i++)
      tasks.push_back([=] { PositionThink(k, long(skill.budget * spare) / (kPositionSpots * kPositionSlices)); });
  tasks.push_back([=] { Positions(); });
}

Planner::~Planner()
{
  if (world.field == field)
    world.field = nullptr;
}

std::vector<int> Planner::Actors() const
{
  // The active character, then (when the game lets us choose) the teammates
  // nearest to the enemy most worth hurting.
  std::vector<int> list(1, actor);
  if (!world.can_choose_character || skill.actors <= 1)
    return list;
  const Fighter& me = world.fighters[actor];
  std::vector<std::pair<float, int>> mates;
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& f = world.fighters[i];
    if (int(i) == actor || !f.alive || f.who.team != me.who.team ||
        std::find(world.played.begin(), world.played.end(), int(i)) != world.played.end())
      continue;
    float d = targets.focus >= 0 ? f.pos.Dist(world.fighters[targets.focus].pos) : 0;
    mates.push_back(std::make_pair(d, int(i)));
  }
  std::sort(mates.begin(), mates.end());
  if (world.owed >= 0) // the fighter a handover made way for: first
    for (auto& m : mates)
      if (m.second == world.owed)
        m.first = -1;
  std::sort(mates.begin(), mates.end());
  for (size_t i = 0; i < mates.size() && (int)list.size() < skill.actors; i++)
    list.push_back(mates[i].second);
  return list;
}

bool Planner::Think(long slice)
{
  long until = work.used + slice;
  // (The ground first, whatever it costs; a rescue's first task runs past the budget:
  // it grants its own, or ends the search.)
  while (next < tasks.size() && work.used < until &&
         (next < searched_from || work.used < budget || (rescue && next == positions_from))) {
    long spent = work.used - search_start;
    if (next >= searched_from && next < finish_from && spent >= skill.budget * 4 / 5) {
      next = finish_from; // the rest of the budget for graves, refinement and setups
      continue;
    }
    if (reach_from && next >= searched_from && next < reach_from && spent >= skill.budget) {
      next = reach_from; // the skill's own budget spent: Reach's share
      continue;
    }
    if (next >= searched_from && next < positions_from && spent >= skill.budget + reach_budget) {
      next = positions_from; // and Reach's: the rest is a long turn's
      continue;
    }
    tasks[next++]();
  }
  if (next >= searched_from && work.used >= budget)
    next = tasks.size(); // out of time: go with what we have
  return Done();
}

// What a weapon's next use is worth at best: its blast (all its bombs,
// fragments), or its bullets; 0 for a tool that hurts no one itself.
static float ToolWorth(const ToolSpec& spec, Tool t)
{
  float blast = spec.blast.damage * std::max(1, spec.count) * (t == CLUSTER_BOMB || t == FOOTBOMB ? 1.4f : 1.f);
  return std::min(150.f, std::max(blast, float(spec.damage * std::max(1, spec.units))));
}

// A medkit for the hurt, a crate for more ammo (what it holds is a lottery, worth
// more the scarcer our arsenal).
float Planner::BoxWant(const Thing& b, const Fighter& me) const
{
  if (b.kind == Thing::MEDKIT)
    return 4 + 30 * std::max(0.f, 1 - float(me.energy) / world.start_energy);
  if (b.kind != Thing::WEAPON_CRATE)
    return 0;
  int spent = 0; // strong weapons used up
  for (int k = 0; k < TOOL_COUNT; k++)
    spent += world.tools[k].ammo == 0 && ToolWorth(world.tools[k], Tool(k)) > 40;
  return 6 + std::min(6.f, 2.f * spent);
}

float Planner::BoxesOn(const Fighter& me, Vec from, Vec to) const
{
  float lo = std::min(from.x, to.x) - 15, hi = std::max(from.x, to.x) + 15, sum = 0;
  float dx = to.x - from.x;
  for (const Thing& b : world.things) {
    float y = std::fabs(dx) < 1 ? to.y : from.y + (to.y - from.y) * std::max(0.f, std::min(1.f, (b.pos.x - from.x) / dx));
    bool on = from.x == to.x && from.y == to.y ? b.pos.Dist(to) < 30
                                               : b.pos.x > lo && b.pos.x < hi && std::fabs(b.pos.y - y) < 40;
    if (on)
      sum += BoxWant(b, me);
  }
  return sum;
}

// Spending a shot of a scarce tool: what it could do later, as much as the
// character cares to save (the cautious and the cunning hoard, the reckless and
// the show-off spend), the less the more are left (a full stock costs next to
// nothing) and the later in the match (saving the last air strike for a crowd
// that never comes is no fun). The unlimited bazooka costs nothing. A box may bring more.
float Planner::AmmoCost(Tool t) const
{
  const ToolSpec& spec = world.tools[t];
  if (spec.ammo < 0)
    return 0.f;
  const Traits& p = world.fighters[actor].traits;
  float thrift = std::max(0.1f, 1 + 1.2f * (p[CAUTION] - 0.5f) + 0.4f * (p[CUNNING] - 0.5f) -
                                    0.8f * (p[RECKLESSNESS] - 0.5f) - 0.6f * (p[SHOWMANSHIP] - 0.5f));
  float late = 1 / (1 + memory.Turns().size() / 20.f);
  float left = float(std::max(1, spec.ammo));
  return thrift * late * (4.f + kSaveShare * ToolWorth(spec, t)) / (left * left);
}

// Tools a trait has a taste for, so that who a character is shows in what it
// picks: fire to the pyromaniac, a trick shot to the show-off, a trap to the
// cunning, a blow in the face to the hothead, a shot from afar to the timid.
// The plain bazooka and grenade are nobody's: anyone's taste for something
// else wins over them when the blow is close. Each taste scales a blow's worth
// by exp(kTaste (trait - 0.5)): about 0.5x to 2x over the traits names make.
struct ToolStyle { Tool tool; Trait trait; };
static const float kTaste = 2.4f;
static const ToolStyle kToolStyles[] = {
  { FLAMETHROWER, PYROMANIA }, { DYNAMITE, PYROMANIA }, { CLUSTER_BOMB, PYROMANIA }, { RIOT_BOMB, PYROMANIA },
  { BOUNCE_BALL, SHOWMANSHIP }, { DISCO_GRENADE, SHOWMANSHIP }, { BASEBALL, SHOWMANSHIP }, { SUPERTUX, SHOWMANSHIP },
  { FOOTBOMB, DRAMA }, { SUICIDE, DRAMA }, { ANVIL, DRAMA }, { BASEBALL, DRAMA }, { SUPERTUX, DRAMA },
  { MINE, CUNNING }, { POLECAT, CUNNING }, { GNU, CUNNING }, { AIR_ATTACK, CUNNING }, { RAIL_GUN, CUNNING },
  { AUTO_BAZOOKA, CUNNING },
  { SHOTGUN, AGGRESSION }, { SUBMACHINE_GUN, AGGRESSION }, { SLAP, AGGRESSION }, { BASEBALL, AGGRESSION },
  { DYNAMITE, RECKLESSNESS }, { SLAP, RECKLESSNESS }, { SHOTGUN, RECKLESSNESS }, { FLAMETHROWER, RECKLESSNESS },
  { SNIPE_RIFLE, CAUTION }, { GUN, CAUTION }, { MINE, CAUTION },
  { SNIPE_RIFLE, COWARDICE }, { RAIL_GUN, COWARDICE }, { GUN, COWARDICE },
  { SNIPE_RIFLE, LOYALTY }, { RAIL_GUN, LOYALTY }, { GUN, LOYALTY }, // precise: no friend in the blast
  { SYRINGE, GRUDGE }, // a slow, personal one
};

// Nobody's tool: in no trait's taste (the bazooka, the grenade...).
static bool Plain(Tool t)
{
  for (const ToolStyle& st : kToolStyles)
    if (st.tool == t)
      return false;
  return true;
}

// A character's taste for a tool; its strongest trait is its signature, tasted
// half as much again (who it is shows first).
float Planner::Taste(int who, Tool t) const
{
  const Traits& p = world.fighters[who].traits;
  int top = 0;
  for (int k = 1; k < TRAIT_COUNT; k++)
    if (p[Trait(k)] > p[Trait(top)])
      top = k;
  float taste = 1;
  for (const ToolStyle& st : kToolStyles)
    if (st.tool == t)
      taste *= std::exp(kTaste * (p[st.trait] - 0.5f) * (st.trait == top ? 1.5f : 1.f));
  return taste;
}

float Planner::Utility(const Outcome& o, int who, Tool tool) const
{
  const Fighter& me = world.fighters[who];
  const Traits& p = me.traits;
  float self_weight = std::max(0.3f, 1.2f + 1.5f * p[CAUTION] + p[COWARDICE] - p[RECKLESSNESS]);
  float friend_weight = std::max(0.2f, 0.8f + p[LOYALTY] - 0.5f * p[RECKLESSNESS]);
  // Never one's own death, but for a kamikaze (whose plan weighs that itself),
  // nor a blow that would be with a little less luck: the hand shakes, a blast
  // a few pixels nearer hurts a lot more.
  if (tool != SUICIDE && who < (int)o.harm.size() &&
      (o.harm[who].killed || (o.harm[who].damage > 0 && o.harm[who].damage * 1.6f + 8 >= me.energy)))
    return -1e9f;
  // Nor a third of our life for a blow that kills nobody: what hurts us that
  // much hurts us more for a few pixels' error, and the enemy has a turn to come.
  bool kills = false;
  for (size_t i = 0; i < o.harm.size(); i++)
    kills = kills || (o.harm[i].killed && int(i) != who && world.Enemies(me, world.fighters[i]));
  if (tool != SUICIDE && who < (int)o.harm.size() && !kills && o.harm[who].damage * 3 > me.energy)
    return -1e9f;
  float u = 0;
  int felled = 0;
  for (size_t i = 0; i < o.harm.size(); i++) {
    const Harm& h = o.harm[i];
    if (h.damage <= 0 && !h.killed)
      continue;
    const Fighter& f = world.fighters[i];
    float hurt = h.damage + (h.killed ? kKillBonus : 0);
    if (int(i) == who)
      u -= self_weight * (hurt + (h.killed ? 3 * kKillBonus : 0));
    else if (!world.Enemies(me, f))
      u -= friend_weight * hurt;
    else {
      // The show: into the water or off the map to the show-off and the drama queen,
      // the finishing blow and a second kill in one blow to the drama queen.
      if (h.killed && h.drowned)
        hurt += kKillBonus * (p[SHOWMANSHIP] + p[DRAMA]);
      if (h.killed)
        hurt += 0.5f * kKillBonus * p[DRAMA];
      if (h.killed && felled++)
        hurt += kKillBonus * p[DRAMA];
      u += targets.worth[i] * hurt;
    }
  }
  if (tool >= 0) {
    if (u > 0) {
      // Range by temperament: the timid like it from afar, the reckless up close.
      int victim = -1;
      for (size_t i = 0; i < o.harm.size(); i++)
        if (world.Enemies(me, world.fighters[i]) && o.harm[i].damage > 0 &&
            (victim < 0 || o.harm[i].damage > o.harm[victim].damage))
          victim = int(i);
      if (victim >= 0) {
        float style = 0.5f * (p[COWARDICE] + p[CAUTION] - p[RECKLESSNESS] - p[AGGRESSION]);
        float far = std::min(1.f, std::max(-1.f, (world.fighters[victim].pos.Dist(me.pos) - 300) / 300));
        u *= 1 + 0.8f * style * far;
      }
      u *= favor[tool];
      u *= Taste(who, tool);
    }
    u -= AmmoCost(tool);
  }
  return u;
}

// ---------------------------------------------------------------------------
// Situational worth: what the board around a fighter makes a tool worth beyond
// what its blast does (the search prices the blast; the scene prices the fit).
// One table, read by Flavour for every plan Consider() keeps: a blow's utility
// grows by the share, a move's (a tool that hurts no one) by that share of a setup.

enum Scene {
  ADJACENT,  // an enemy at arm's length
  UNSEEN,    // no enemy in a clear line
  EXPOSED,   // an enemy under the open sky
  CLUSTERED, // enemies bunched together
  FAR_LINE,  // an enemy in a clear line, far off
  CONFINED,  // boxed in: no walk either way, no enemy in sight
};
struct SceneWorth { Scene scene; Tool tool; float share; };
static const SceneWorth kSceneWorth[] = {
  // Up close: swings, a blast in the face, a lit stick left at its feet.
  { ADJACENT, BASEBALL, .6f }, { ADJACENT, SLAP, .6f }, { ADJACENT, SHOTGUN, .4f }, { ADJACENT, FLAMETHROWER, .4f },
  { ADJACENT, SYRINGE, .4f }, { ADJACENT, DYNAMITE, .4f },
  // Out of sight: what goes around, over or along the ground to it, and the ways to a vantage.
  { UNSEEN, GRENADE, .2f }, { UNSEEN, CLUSTER_BOMB, .3f }, { UNSEEN, BOUNCE_BALL, .5f }, { UNSEEN, GNU, .5f },
  { UNSEEN, POLECAT, .5f }, { UNSEEN, SUPERTUX, .5f }, { UNSEEN, AUTO_BAZOOKA, .4f },
  { UNSEEN, TELEPORTATION, .5f }, { UNSEEN, JETPACK, .4f }, { UNSEEN, GRAPPLE, .4f }, { UNSEEN, BLOWTORCH, .4f },
  // Under the sky: what falls from it (a modest edge: the taste for it is the cunning's, the show-off's).
  { EXPOSED, AIR_ATTACK, .15f }, { EXPOSED, ANVIL, .15f },
  // A crowd: what spreads.
  { CLUSTERED, MINE, .4f }, { CLUSTERED, DYNAMITE, .4f }, { CLUSTERED, CLUSTER_BOMB, .3f }, { CLUSTERED, AIR_ATTACK, .1f },
  // A long clear line: the marksman's guns.
  { FAR_LINE, SNIPE_RIFLE, .5f }, { FAR_LINE, RAIL_GUN, .5f }, { FAR_LINE, GUN, .3f },
  // Boxed in: dig, fly, swing, burn or blink out (and the digging bomb).
  { CONFINED, AIR_HAMMER, .8f }, { CONFINED, TELEPORTATION, .6f }, { CONFINED, JETPACK, .5f }, { CONFINED, GRAPPLE, .5f },
  { CONFINED, BLOWTORCH, .6f }, { CONFINED, RIOT_BOMB, .3f }, { CONFINED, CONSTRUCT, .3f },
};

int Planner::Sense(int who)
{
  if (scenes.empty())
    scenes.assign(world.fighters.size(), -1);
  if (scenes[who] >= 0)
    return scenes[who];
  const Fighter& me = world.fighters[who];
  int mask = 0;
  bool seen = false;
  std::vector<const Fighter*> enemies;
  for (const Fighter& e : world.fighters)
    if (e.alive && world.Enemies(me, e))
      enemies.push_back(&e);
  for (const Fighter* e : enemies) {
    float d = e->pos.Dist(me.pos);
    if (d < (me.w + e->w) / 2 + 24 && std::fabs(e->pos.y - me.pos.y) < 40)
      mask |= 1 << ADJACENT;
    bool line = world.ClearLine(me.pos + Vec(0, -8), e->pos);
    seen = seen || line;
    if (line && d > 500)
      mask |= 1 << FAR_LINE;
    if (world.ClearLine(e->pos, Vec(e->pos.x, 0)))
      mask |= 1 << EXPOSED;
    for (const Fighter* o : enemies)
      if (o != e && o->pos.Dist(e->pos) < 120)
        mask |= 1 << CLUSTERED;
  }
  if (!seen) {
    mask |= 1 << UNSEEN;
    bool boxed = true;
    for (float dir : { -1.f, 1.f }) {
      Vec end;
      float drop;
      work.Spend(60);
      Walkable(world, me, me.pos.x + dir * 150, &end, &drop);
      boxed = boxed && std::fabs(end.x - me.pos.x) < 40;
    }
    if (boxed)
      mask |= 1 << CONFINED;
  }
  return scenes[who] = mask;
}

// Turns of the team's last few blows that used this tool (the fighter's own count
// double): the show-off and the drama queen hate a rerun, the cautious mind it least.
float Planner::Novelty(int who, Tool t) const
{
  // What everyone has been firing lately, fading turn by turn: its own blows most,
  // its team's, then the whole match's (a tool the field has seen a lot of is no
  // fun to anyone). The rotation it makes is the match's, no tool is ever barred.
  const Fighter& me = world.fighters[who];
  const std::vector<TurnRecord>& past = memory.Turns();
  float reruns = 0, fade = 1;
  for (size_t k = past.size(); k-- > 0 && fade > 0.05f; fade *= kNoveltyFade) {
    const TurnRecord& r = past[k];
    if (r.fired && r.tool == t)
      reruns += fade * (r.actor == me.who ? 1.f : r.actor.team == me.who.team ? 0.7f : 0.6f);
  }
  reruns += kOveruse * overused[t]; // and the whole match's: past its fair share
  const Traits& p = me.traits;
  float bored = std::max(0.f, 0.35f + 0.3f * p[SHOWMANSHIP] + 0.15f * p[DRAMA] - 0.1f * p[CAUTION]);
  return 1 / (1 + bored * reruns);
}

// How well a blow fits the scene that prices it, 0 to 1 (1 for a move, which sets
// the scene up rather than meets it): what falls from the sky by the share of its
// victim open to it (none under a roof or an overhang), a spread on a crowd only
// if it reaches two of them.
float Planner::Fit(const Plan& p, int scene) const
{
  if (!IsAttack(p.tool))
    return 1;
  if (scene == CLUSTERED)
    return p.reached >= 2 ? 1.f : 0.f;
  if (scene == EXPOSED) {
    if (p.victim < 0)
      return 0;
    const Fighter& v = world.fighters[p.victim];
    const int cols = 5;
    int open = 0;
    bool over = true;
    for (int k = 0; k < cols; k++) {
      float x = v.pos.x - v.w / 2 + v.w * k / (cols - 1);
      bool sky = world.ClearLine(Vec(x, v.pos.y - v.h / 2 - 2), Vec(x, 0));
      open += sky;
      if (k == cols / 2) over = sky;
    }
    return over ? float(open) / cols : 0.f;
  }
  return 1;
}

void Planner::Flavour(Plan& p)
{
  if (p.tool < 0 || p.actor < 0 || p.tool == SKIP_TURN)
    return;
  int mask = Sense(p.actor);
  float share = 0;
  for (const SceneWorth& w : kSceneWorth)
    if (w.tool == p.tool && (mask >> w.scene & 1))
      share += w.share * Fit(p, w.scene);
  if (!IsAttack(p.tool)) {
    p.utility += share * kSetupThreshold;
    return;
  }
  // The character's own taste in tools already weighs here (half of it): a blow it
  // relishes is worth a little more to it than the same blow with a tool it doesn't
  // (a kill is a kill, whatever does it).
  if (p.utility > 0)
    p.utility *= (1 + share) * Novelty(p.actor, p.tool) * (p.kills ? 1.f : std::sqrt(Taste(p.actor, p.tool)));
  // A plane (an anvil) called in for a scratch is a show wasted: worth it for a real blow.
  if ((p.tool == AIR_ATTACK || p.tool == ANVIL) && p.utility > 0 && p.kills == 0 && p.damage < kSkyWorthy)
    p.utility *= p.damage / kSkyWorthy;
}

static void Tally(const World& world, const Fighter& me, const Outcome& o, Plan& plan)
{
  plan.damage = 0;
  plan.kills = 0;
  plan.reached = 0;
  for (size_t i = 0; i < o.harm.size(); i++)
    if (&world.fighters[i] == &me)
      plan.self_harm = o.harm[i].damage;
  float most = 0;
  for (size_t i = 0; i < o.harm.size(); i++)
    if (world.Enemies(me, world.fighters[i])) {
      plan.damage += o.harm[i].damage;
      plan.kills += o.harm[i].killed;
      plan.reached += o.harm[i].damage > 0;
      if (o.harm[i].damage > most) { most = float(o.harm[i].damage); plan.victim = int(i); }
    }
}

float Planner::Bar() const
{
  return best.size() < kKeep ? -1e8f : best.back().utility;
}

void Planner::Consider(Plan p)
{
  if (p.utility <= -1e8f)
    return;
  if (via) { // a blow from where a move lands (Approach): the move, worth the blow a little less
    Plan m = via->move;
    m.actor = p.actor;
    m.tool = p.tool;
    m.victim = p.victim;
    m.damage = p.damage;
    m.kills = p.kills;
    m.reached = p.reached;
    m.self_harm = p.self_harm;
    m.utility = p.utility * kPositionTrust - 3 * Exposure(world, world.fighters[p.actor], via->at);
    m.tactic = "approach-" + p.tactic;
    m.impact = via->at;
    m.ends_turn = false; // there, think again
    m.then = std::make_shared<Plan>(std::move(p));
    p = std::move(m);
  }
  if (p.tool >= 0 && p.tool < TOOL_COUNT && capped[p.tool] && p.kills == 0)
    return; // seen too much this match: for a kill only

  Flavour(p);
  // A switch mid-turn has to be worth it: no fighter swapped in for a trifle.
  // After a walk out of the way, the fighter it was made for is the one expected.
  if (settled && p.actor != (world.owed >= 0 ? world.owed : actor))
    p.utility -= kSwitchPrice;
  // A move that got stuck this turn: not the same way again (jump, fly, go elsewhere).
  Vec goal;
  if (!blocked.empty() && MoveGoal(p, &goal))
    for (Vec b : blocked)
      if (NearGoal(goal.y < 0 ? Vec(goal.x, b.y) : goal, b, 20))
        return;
  // Harmless shots that land close to an enemy: if nothing better turns up,
  // they dig at its cover rather than skip turn after turn. Nearness counts as
  // the tool's freshness and the character's taste for it do (a tool the team
  // keeps using, or one it has no taste for, is "farther").
  if ((p.tactic == "ballistic" || p.tactic == "homing" || p.tactic == "walker" || p.tactic == "airstrike" ||
       p.tactic == "anvil") && p.tool >= 0 && p.utility + AmmoCost(p.tool) >= 0 && !p.kills &&
      p.impact.x >= 0) { // harmless to ours (what the shot costs in ammo is weighed in PickPressure)
    float stale = 1 / (Novelty(p.actor, p.tool) * Taste(p.actor, p.tool));
    for (const Fighter& f : world.fighters)
      if (f.alive && world.Enemies(world.fighters[p.actor], f) && f.pos.Dist(p.impact) < pressures[p.tool].first) {
        pressures[p.tool] = std::make_pair(f.pos.Dist(p.impact), p);
        pressures[p.tool].second.tactic = "pressure";
        pressures[p.tool].second.victim = int(&f - &world.fighters[0]);
      }
    for (const Fighter& f : world.fighters)
      if (f.alive && world.Enemies(world.fighters[p.actor], f) && f.pos.Dist(p.impact) * stale < pressure_rank) {
        pressure_rank = f.pos.Dist(p.impact) * stale;
        pressure_distance = f.pos.Dist(p.impact);
        pressure = p;
        pressure.tactic = "pressure";
        pressure.victim = int(&f - &world.fighters[0]);
      }
  }
  if (p.tool >= 0 && p.tool < TOOL_COUNT && IsAttack(p.tool) && p.utility > tool_best[p.tool].utility)
    tool_best[p.tool] = p;
  auto at = std::find_if(best.begin(), best.end(), [&](const Plan& b) { return p.utility > b.utility; });
  if (best.size() >= kKeep && at == best.end())
    return;
  best.insert(at, std::move(p));
  if (best.size() > kKeep)
    best.pop_back();
}

// Where a shot leaves the gun: the hand, then the barrel along the aim.
static Vec Muzzle(const Fighter& f, bool right, float world_angle)
{
  return f.Hand(f.pos, right) + Vec(std::cos(world_angle), std::sin(world_angle)) * 18.f;
}

static float WorldAngle(bool right, float angle) { return right ? angle : kPi - angle; }

// A jetpack flight as FlyToCommand flies it, over `px` as the crow flies: up, across
// and down (a fifth more) at its cruising speed, then settling; the thrust is on
// for part of it (kJetpackDuty), against gravity and to steer.
static const float kJetpackCruise = 4.5f * kPixelPerMeter, kJetpackDuty = 0.7f; // px/s, of the time
static float JetpackFlightMs(float px) { return 1.2f * std::max(0.f, px) / kJetpackCruise * 1000 + 1000; }
static float JetpackThrustMs(const World&, float px) { return kJetpackDuty * JetpackFlightMs(px); }

// The tanks a flight over `px` burns, as a player flies it: a full one to start
// (picking the jetpack again refills a spent one), and, while there is ammo, a
// switch off and on again in the air for a fresh one (each an ammo); 0 when the
// ammo runs out first. At most kMaxTanks: the turn's time runs out anyway.
int JetpackTanks(const World& world, float px)
{
  const ToolSpec& jet = world.tools[JETPACK];
  if (jet.ammo == 0)
    return 0;
  int have = jet.ammo < 0 ? kMaxTanks : std::min(kMaxTanks, jet.ammo);
  float tank = std::max(1, jet.units) * kFuelUnitMs, ms = JetpackThrustMs(world, px);
  int need = std::max(1, int(std::ceil(ms / tank)));
  return need <= have ? need : 0;
}

// Its time on the fuel there is: 1e9 when the fuel runs out first.
float JetpackMs(const World& world, float px)
{
  return JetpackTanks(world, px) > 0 ? JetpackFlightMs(px) : 1e9f;
}

bool JetpackClear(const World& world, const Fighter& me, Vec to)
{
  float cruise = JetpackCruise(me.pos, to);
  Vec up(me.pos.x, cruise), over(to.x, cruise), down = to + Vec(0, -6);
  for (Vec o : { Vec(-me.w / 2 - 2, 0), Vec(me.w / 2 + 2, 0), Vec(0, -me.h / 2 - 2) })
    if (!world.ClearLine(me.pos + o, up + o) || !world.ClearLine(up + o, over + o) || !world.ClearLine(over + o, down + o))
      return false;
  return true;
}

float Peril(const World& world, const Fighter& me, Vec at)
{
  float cost = 0;
  for (const Thing& t : world.things) {
    float d = t.pos.Dist(at);
    if (t.kind == Thing::BARREL)       // goes off when anything blows near it
      cost += 0.6f * t.blast.DamageAt(d);
    else if (t.kind == Thing::MINE) {  // goes off when walked near, or blown
      float hurt = t.blast.DamageAt(d);
      cost += (d < t.trigger ? 0.9f : 0.4f) * hurt;
      if (d < t.trigger && hurt + kMineFling >= me.energy)
        cost += 1000; // its blast, then the landing it flings one to
    }
  }
  // An edge: the ground falls away to the water or off the map close by.
  float feet = at.y + me.h / 2;
  for (float dx : { -36.f, 36.f }) {
    float g = world.GroundBelow(Vec(at.x + dx, feet));
    if (g >= world.water_y - 1 || g >= world.height || at.x + dx < 0 || at.x + dx >= world.width) {
      cost += 0.35f * me.energy;
      break;
    }
  }
  // A pit: walls on both sides, what is lobbed in stays.
  if (world.Solid(int(at.x - 24), int(at.y - 18)) && world.Solid(int(at.x + 24), int(at.y - 18)))
    cost += 8;
  return cost;
}

float PathPeril(const World& world, const Fighter& me, Vec to, float drop)
{
  float lo = std::min(me.pos.x, to.x) - 20, hi = std::max(me.pos.x, to.x) + 20, cost = 0;
  // Stepping off a ledge on the way: hitting the ground too hard (Character::Collision).
  int fall = FallHurt(world, drop);
  cost += fall >= me.energy ? 1000.f : float(fall);
  for (const Thing& t : world.things)
    if (t.kind == Thing::MINE && t.pos.x > lo && t.pos.x < hi &&
        std::fabs(t.pos.y - (me.pos.y + to.y) / 2) < 50 + std::fabs(to.y - me.pos.y) / 2)
      cost += t.blast.DamageAt(10);
  return cost;
}

float Exposure(const World& world, const Fighter& me, Vec at)
{
  float e = 0;
  Vec eye = at + Vec(0, -8);
  for (const Fighter& o : world.fighters) {
    if (!o.alive || !world.Enemies(me, o))
      continue;
    float d = o.pos.Dist(at);
    if (d < 1500 && world.ClearLine(o.pos + Vec(0, -8), eye))
      e += 1.2f - 0.8f * d / 1500;              // in its sights
    else
      e += 0.1f * std::max(0.f, 1 - d / 1000);  // a lob away
  }
  if (world.ClearLine(eye, Vec(at.x, std::max(1.f, at.y - 250))))
    e += 0.25f;                                 // nothing overhead
  return e;
}

float MeleeReach(const ToolSpec& spec) { return std::max(20.f, spec.range); }

float AimAt(const Fighter& me, Vec stand, bool right, Vec target, const ToolSpec& spec)
{
  Vec hand = me.Hand(stand, right);
  float wa = std::atan2(target.y - hand.y, target.x - hand.x);
  float angle = right ? wa : kPi - wa;
  if (angle > kPi) angle -= 2 * kPi;
  return std::min(-spec.min_angle, std::max(-spec.max_angle, angle));
}

bool SwingHits(const Fighter& me, Vec stand, bool right, float angle, const ToolSpec& spec, const Fighter& e)
{
  // The weapon checks points along its range, from the hand (where it swings from).
  float reach = MeleeReach(spec);
  Vec hand = me.Hand(stand, right, spec.shape, angle);
  float wa = WorldAngle(right, angle);
  // The engine's test: a point of the swing inside the victim's test rectangle.
  // A grazing swing counts as a miss: the hand moves with the body's animation.
  const float margin = 3;
  Vec lo = e.pos + e.hit_lo + Vec(margin, margin), hi = e.pos + e.hit_hi - Vec(margin, margin);
  for (float r = 1; r <= reach; r += 1) {
    Vec p = hand + Vec(std::cos(wa), std::sin(wa)) * r;
    if (p.x >= lo.x && p.x <= hi.x && p.y >= lo.y && p.y <= hi.y)
      return true;
  }
  return false;
}

// A rough value of a weapon's spread fragments (cluster bombs, cluzooka, footbomb).
static float FragmentFactor(Tool t)
{
  return t == CLUSTER_BOMB || t == FOOTBOMB ? 1.4f : t == CLUZOOKA ? 1.25f : 1.f;
}

// One ballistic shot: fly, explode, score.
struct BallisticShot { bool right; float angle, strength; int fuse; };

// Whether a drawn fragment (its generations hopping on) may come down on us or
// a friend: inside the envelope of every throw at the top speed from `at`
// (a fall from high up reaches far), whatever the angle.
static const int kReachAngles = 7, kReachSpeeds = 3;
static const float kFragmentDread = 2; // see ScoreShot
static bool FragmentsReach(const World& world, const ToolSpec& spec, Vec at, int who)
{
  const ToolSpec::Split& sp = spec.split;
  float v2 = sp.max_speed * sp.max_speed * kPixelPerMeter * kPixelPerMeter * sp.depth;
  float g = world.gravity * spec.body.gravity_factor * kPixelPerMeter;
  if (g <= 0)
    return true;
  const Fighter& me = world.fighters[who];
  for (const Fighter& f : world.fighters) {
    if (!f.alive || world.Enemies(me, f))
      continue;
    float dx = std::max(0.f, std::fabs(f.pos.x - at.x) - spec.blast.range), dy = f.pos.y - at.y;
    if (dy >= g * dx * dx / (2 * v2) - v2 / (2 * g))
      return true;
  }
  return false;
}

// A splitting projectile's fragments (the footbomb's, the cluster bomb's): the
// damage each fighter can expect from them, all generations of them, judged
// from a few of the first, flown from `at` across the angles and speeds the
// engine draws from. `worst`: the most one of them may do to fighter `who`
// (a later generation's taken where the first's would send it on).
std::vector<float> Fragments(const World& world, const ToolSpec& spec, Vec at, Vec corner, float fuse,
                             Work& work, int who, int* worst)
{
  const ToolSpec::Split& sp = spec.split;
  struct Sample { float angle, speed; }; // rad off straight up; fraction of the speed range
  std::vector<Sample> samples;
  bool fine = false;
  if (sp.fixed) { // ClusterBomb: one per angle across the spread, each at a speed drawn
    for (int i = 0; i < sp.count; i++)
      for (float v : { 0.25f, 0.75f })
        samples.push_back({ 2 * sp.spread * i / sp.count - sp.spread, v });
  } else if (!FragmentsReach(world, spec, at, who)) { // FootBomb: angles and speeds both drawn
    static const float kAngle[] = { -0.75f, -0.25f, 0.25f, 0.75f }, kSpeed[] = { 0.75f, 0.25f, 0.25f, 0.75f };
    for (int k = 0; k < 4; k++)
      samples.push_back({ sp.spread * kAngle[k], kSpeed[k] });
  } else { // ... and they may come down on us: a finer grid over the draws
    fine = true;
    for (int a = 0; a < kReachAngles; a++)
      for (int v = 0; v < kReachSpeeds; v++)
        samples.push_back({ sp.spread * ((2 * a + 1.f) / kReachAngles - 1), (v + 0.5f) / kReachSpeeds });
  }
  std::vector<float> hurt(world.fighters.size(), 0.f);
  const Fighter& me = world.fighters[who];
  // Each one flown from where its parent rests (its corner: DoExplosion), weighed
  // for the fragments it stands for; the second generation flown on from where
  // the first comes to rest (a couple of draws each, one on the fine grid), any
  // later one taken where the second would send it on.
  const int children = sp.depth > 1 ? (fine ? 1 : 2) : 0;
  std::function<void(Vec, Vec, float, float, int, float)> fly = [&](Vec from, Vec parent, float angle, float speed,
                                                                      int gen, float weight) {
    Dug crater(world, parent, spec.blast.range); // its parent's, dug before it spawns
    Flight f = Fragment(world, spec, from, sp.min_speed + (sp.max_speed - sp.min_speed) * speed, -kPi / 2 + angle,
                        fuse, sp.on_contact, work);
    if (f.end == Flight::WATER || f.end == Flight::OUTSIDE)
      return;
    Outcome o = Explode(world, f.pos, spec.blast, work, false);
    *worst = std::max(*worst, o.harm[who].drowned ? me.energy : o.harm[who].damage);
    for (size_t i = 0; i < hurt.size(); i++)
      hurt[i] += weight * float(o.harm[i].drowned ? world.fighters[i].energy : o.harm[i].damage);
    if (gen >= sp.depth)
      return;
    if (gen >= 2 || !children) { // later generations: where this one would send them on
      *worst = std::max(*worst, int(spec.blast.DamageAt(me.pos.Dist(f.pos + (f.pos - parent)))));
      return;
    }
    for (int c = 0; c < children; c++) {
      float side = children == 1 ? (angle > 0 ? -0.5f : 0.5f) : (c ? 0.5f : -0.5f);
      fly(f.corner, f.pos, sp.spread * side, 0.5f, gen + 1, weight * sp.count / children);
    }
  };
  // Each first-generation draw stands for count/N of them.
  for (const Sample& sm : samples)
    fly(corner, at, sm.angle, sm.speed, 1, float(sp.count) / float(samples.size()));
  return hurt;
}

float FragmentDread(const World& world, const ToolSpec& spec, const Flight& f, float fuse, int who, Work& work,
                    int* worst)
{
  Vec corner = f.corner.x >= 0 ? f.corner : f.pos - Vec(spec.shape.w / 2.f, spec.shape.h / 2.f);
  std::vector<float> hurt = Fragments(world, spec, f.pos, corner, fuse, work, who, worst);
  const Fighter& me = world.fighters[who];
  float dread = 0;
  for (size_t i = 0; i < hurt.size(); i++)
    if (world.fighters[i].alive && !world.Enemies(me, world.fighters[i]))
      dread += kFragmentDread * hurt[i];
  return dread;
}

// `split`: its fragments' expected damage (Fragments); none: a rough factor on its blast.
static Plan ScoreShot(const World& world, const Planner& planner, Work& work,
                      int who, Tool t, const BallisticShot& s, const std::vector<float>* split = nullptr)
{
  const ToolSpec& spec = world.tools[t];
  const Fighter& me = world.fighters[who];
  float wa = WorldAngle(s.right, s.angle);
  Launch l;
  l.from = Muzzle(me, s.right, wa);
  l.speed = LaunchSpeed(wa, s.strength);
  l.body = spec.body;
  l.timeout = s.fuse > 0 ? float(s.fuse) : spec.timeout;
  l.ignore = who;
  l.max_time = l.timeout > 0 ? l.timeout : 6;
  Plan plan;
  // The engine's own projectile motion when its shape is known (always in a game).
  Flight f = spec.shape.known ? Shot(world, spec, who, s.right, s.angle, s.strength, l.timeout, work) : Fly(world, l, work);
  if (f.end == Flight::WATER || f.end == Flight::OUTSIDE)
    return plan;
  if (l.timeout <= 0 && f.end == Flight::TIMEOUT)
    return plan; // still flying: lost in the sky
  Blast blast = spec.blast;
  if (!split)
    blast.damage *= FragmentFactor(t);
  // Our own life is judged pessimistically: the model is not the engine near
  // the muzzle (bounces, fragments, the crater's edge), so a blast that would
  // kill us a little closer, or blow us off an edge, is never fired.
  float margin = 20 + (FragmentFactor(t) > 1 ? 50 : 0);
  float near = std::max(0.f, f.pos.Dist(me.pos) - margin);
  plan.self_harm = me.energy; // if vetoed: as bad as it gets (Choose shakes again)
  // A bounce off the ground at our feet straight away: the engine may as well
  // leave it lying there (stuck in the slope) as send it where the model does.
  if (FeetBounce(f, me.pos))
    return plan;
  if (blast.DamageAt(near) >= me.energy ||
      (blast.ForceAt(near) > 0 && Peril(world, me, me.pos) >= 0.35f * me.energy))
    return plan;
  if (blast.damage == 0 && near < blast.range + me.h) // a digger (riot bomb): never the ground under us
    return plan;
  plan.self_harm = 0;
  Outcome o = Explode(world, f.pos, blast, work);
  // Fragments are a gamble on the draws: what they may do to us and ours weighs double.
  for (size_t i = 0; split && i < split->size(); i++)
    if (world.fighters[i].alive)
      o.Add(world, int(i), int((*split)[i] * (world.Enemies(me, world.fighters[i]) ? 1 : kFragmentDread) + 0.5f), false);
  plan.actor = who;
  plan.tool = t;
  plan.utility = planner.Utility(o, who, t);
  Tally(world, me, o, plan);
  plan.tactic = "ballistic";
  plan.impact = f.pos;
  plan.corner = f.corner.x >= 0 ? f.corner : f.pos - Vec(spec.shape.w / 2.f, spec.shape.h / 2.f);
  plan.Shoot(t, s.right, s.angle, s.strength, spec.timer_settable && s.fuse > 0 ? s.fuse : -1);
  return plan;
}

// A shot is worth what its neighbours are worth: hands shake, and the model
// is not quite the engine (a lob that lands on the target or on our head
// depending on a degree is a bad shot). Shots good enough to be kept are
// scored again as the mean over a small cross of aims and charges.
static const float kShakeAngle = 0.03f, kShakePower = 0.03f;

static Plan ScoreBallistic(const World& world, const Planner& planner, Work& work,
                           int who, Tool t, const BallisticShot& s)
{
  Plan plan = ScoreShot(world, planner, work, who, t, s);
  if (plan.Empty() || plan.utility <= planner.Bar())
    return plan;
  // Fragments only weigh a shot down (what they add on the enemy is in its blast
  // already, FragmentFactor): one worth nothing without them is not flown for them,
  // which leaves the search the budget for many more shots.
  const ToolSpec& spec = world.tools[t];
  const bool split_tool = spec.split.count > 0 && spec.split.depth > 0;
  if (split_tool && plan.utility <= 0)
    return plan;
  // A shot worth keeping is judged again with its fragments flown (the shakes share them).
  std::vector<float> frags;
  if (split_tool) {
    int worst = 0;
    frags = Fragments(world, spec, plan.impact, plan.corner, s.fuse > 0 ? float(s.fuse) : spec.timeout, work, who, &worst);
    if (worst >= world.fighters[who].energy) // a fragment that could kill us: never kicked
      return Plan();
    plan = ScoreShot(world, planner, work, who, t, s, &frags);
    if (plan.Empty())
      return plan;
  }
  const std::vector<float>* split = frags.empty() ? nullptr : &frags;
  float sum = plan.utility;
  const BallisticShot cross[4] = {
    { s.right, s.angle - kShakeAngle, s.strength, s.fuse }, { s.right, s.angle + kShakeAngle, s.strength, s.fuse },
    { s.right, s.angle, s.strength * (1 - kShakePower), s.fuse }, { s.right, s.angle, s.strength * (1 + kShakePower), s.fuse } };
  for (const BallisticShot& n : cross) {
    Plan p = ScoreShot(world, planner, work, who, t, n, split);
    sum += p.Empty() ? 0.f : p.utility; // lost in the water or the sky: worth nothing
  }
  plan.utility = sum / 5;
  return plan;
}

static bool ShotOf(const Plan& p, BallisticShot* s)
{
  bool aimed = false, fired = false;
  s->fuse = -1;
  for (const Step& st : p.steps) {
    if (st.kind == Step::FACE) s->right = st.a > 0;
    if (st.kind == Step::AIM) { s->angle = st.a; aimed = true; }
    if (st.kind == Step::FUSE) s->fuse = st.i;
    if (st.kind == Step::FIRE) { s->strength = st.a; fired = true; }
  }
  return aimed && fired;
}

void Planner::Ballistic(int who, Tool t, bool right, int ai, int si)
{
  const ToolSpec& spec = world.tools[t];
  const Fighter& me = world.fighters[who];
  // Only toward enemies (with some slack for bounces and wind).
  bool any = false;
  for (const Fighter& f : world.fighters)
    if (f.alive && world.Enemies(me, f) && (right ? f.pos.x > me.pos.x - 40 : f.pos.x < me.pos.x + 40))
      any = true;
  if (!any)
    return;
  std::vector<int> fuses(1, -1);
  if (spec.timer_settable && spec.timeout > 0)
    fuses = std::vector<int>{ 2, int(spec.timeout + 0.5f) };
  // A fixed aim (the bounce ball's): its aims are its fuses instead, 1 s up to its
  // own: where each bounce has carried it by then.
  if (spec.max_angle - spec.min_angle < 0.01f) {
    if (!spec.timer_settable || spec.timeout <= 0) {
      if (ai > 0)
        return;
    } else {
      int longest = int(spec.timeout + 0.5f);
      fuses.assign(1, 1 + (skill.angles > 1 ? ai * (longest - 1) / (skill.angles - 1) : 0));
      if (ai > 0 && fuses[0] == 1 + (ai - 1) * (longest - 1) / (skill.angles - 1))
        return; // as the last aim's
    }
  }
  float angle = -spec.max_angle + (spec.max_angle - spec.min_angle) * (ai + 0.5f) / skill.angles;
  float strength = spec.max_strength > 0 ? spec.max_strength * (si + 1) / skill.strengths : 10.f;
  for (int fuse : fuses) {
    Plan p = ScoreBallistic(world, *this, work, who, t, { right, angle, strength, fuse });
    if (!p.Empty())
      landings.push_back({ who, t, right, angle, strength, fuse, p.impact });
    Consider(p);
  }
}

// A step aside, then the lob (the same turn): out from behind the rise that stops
// every lob from here. A spot each way within the turn's walk, a coarse look with
// the character's favourite lobs; the walk and the spot's peril priced in.
void Planner::SteppedSpots(int who)
{
  const Fighter& me = world.fighters[who];
  float reach = std::min(world.WalkReach(world.MoveMs()), 320.f);
  for (float dir : { -1.f, 1.f })
    for (float d : { reach, reach * 0.5f }) {
      Vec end;
      float drop = 0;
      work.Spend(60);
      if (!Walkable(world, me, me.pos.x + dir * d, &end, &drop) || std::fabs(end.x - me.pos.x) < 60 || drop > 60)
        continue;
      step_spots.push_back({ end, drop });
      break; // the farthest each way
    }
}

void Planner::SteppedShot(int who, Tool t, int spot, int ai)
{
  if (spot >= int(step_spots.size()))
    return;
  const ToolSpec& spec = world.tools[t];
  const Fighter& me = world.fighters[who];
  Vec stand = step_spots[spot].at;
  World there = world;
  there.fighters[who].pos = stand;
  float cost = 0.02f * std::fabs(stand.x - me.pos.x) +
               0.5f * (Peril(there, there.fighters[who], stand) + PathPeril(world, me, stand, step_spots[spot].drop));
  const int angles = 5, strengths = std::max(2, skill.strengths / 2);
  float angle = -spec.max_angle + (spec.max_angle - spec.min_angle) * (ai + 0.5f) / angles;
  for (bool right : { true, false })
    for (int si = 0; si < (spec.max_strength > 0 ? strengths : 1); si++) {
      float strength = spec.max_strength > 0 ? spec.max_strength * (si + 1) / strengths : 10.f;
      Plan p = ScoreBallistic(there, *this, work, who, t, { right, angle, strength, -1 });
      if (p.Empty() || p.utility <= 0)
        continue;
      p.utility -= cost;
      p.tactic = "step-shot";
      p.steps.insert(p.steps.begin(), Step());
      p.steps.front().kind = Step::WALK_TO;
      p.steps.front().a = stand.x;
      Consider(p);
    }
}

void Planner::Refine(size_t k, int round)
{
  // Local search around the k-th best plan, if a ballistic shot: half the
  // grid's spacing, then a quarter...
  if (k < best.size())
    RefineAround(Plan(best[k]), round);
}

void Planner::RefineTool(Tool t, int round)
{
  if (!tool_best[t].Empty())
    RefineAround(Plan(tool_best[t]), round);
}

void Planner::RefineAround(const Plan& p, int round)
{
  BallisticShot s;
  if (p.tactic == "ballistic" && ShotOf(p, &s)) {
    const ToolSpec& spec = world.tools[p.tool];
    float da = (spec.max_angle - spec.min_angle) / skill.angles / float(2 << round);
    float ds = spec.max_strength / std::max(1, skill.strengths) / float(2 << round);
    for (int i = -1; i <= 1; i++)
      for (int j = -1; j <= 1; j++) {
        if (!i && !j)
          continue;
        BallisticShot n = s;
        n.angle = std::min(-spec.min_angle, std::max(-spec.max_angle, s.angle + i * da));
        n.strength = std::min(spec.max_strength, std::max(0.5f, s.strength + j * ds));
        if (spec.max_strength <= 0)
          n.strength = s.strength;
        Consider(ScoreBallistic(world, *this, work, p.actor, p.tool, n));
      }
  }
}

// A gun's clip, emptied at `angle` (what is left of it, mid-use).
static void Volley(Plan& plan, const ToolSpec& spec, Tool t, bool right, float angle)
{
  plan.Select(t).Face(right).Aim(angle);
  for (int s = 0; s < std::max(1, spec.left); s++) {
    if (s) plan.Wait(t == SUBMACHINE_GUN ? 100 : 1000);
    plan.Fire(0);
  }
}

void Planner::Hitscan(int who, Tool t)
{
  const ToolSpec& spec = world.tools[t];
  const Fighter& me = world.fighters[who];
  float reach = t == SHOTGUN ? 250.f : t == SUBMACHINE_GUN ? 500.f : t == GUN ? 600.f : 2000.f;
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& e = world.fighters[i];
    if (!e.alive || !world.Enemies(me, e))
      continue;
    bool right = e.pos.x >= me.pos.x;
    Vec hand = me.Hand(me.pos, right);
    float wa = std::atan2(e.pos.y - hand.y, e.pos.x - hand.x);
    float angle = right ? wa : kPi - wa;
    if (angle > kPi) angle -= 2 * kPi;
    if (-angle < spec.min_angle || -angle > spec.max_angle)
      continue;
    float d = hand.Dist(e.pos);
    if (d > reach || !world.ClearLine(Muzzle(me, right, wa), e.pos))
      continue;
    work.Spend(int(d / 8));
    // Nobody else in the way (a friend would take it).
    bool blocked = false;
    for (const Fighter& o : world.fighters)
      if (&o != &me && &o != &e && o.alive && o.pos.Dist(hand) < d &&
          std::fabs((o.pos.x - hand.x) * std::sin(wa) - (o.pos.y - hand.y) * std::cos(wa)) < o.w / 2)
        blocked = true;
    if (blocked)
      continue;
    int shots = std::max(1, spec.left); // mid-use, what is left of the clip
    float per = float(spec.damage) * (t == SHOTGUN ? 4 : 1);
    float spread = t == SHOTGUN || t == SUBMACHINE_GUN ? std::max(0.3f, 1 - d / reach) : 1.f;
    Outcome o;
    o.Resize(world.fighters.size());
    o.Add(world, int(i), int(per * shots * spread), false);
    Plan plan;
    plan.actor = who;
    plan.tool = t;
    plan.utility = Utility(o, who, t);
    Tally(world, me, o, plan);
    plan.tactic = "hitscan";
    Volley(plan, spec, t, right, angle);
    Consider(plan);
  }
}

// Poison's worth: so much at each turn's end (all teams'), for so many turns (0:
// until cured or dead), the later the less sure, and no more than the victim has.
static int PoisonWorth(int per_turn, int turns, int energy)
{
  float worth = 0, sure = 1;
  for (int k = 0; (turns <= 0 || k < turns) && k * per_turn < energy; k++, sure *= 0.9f)
    worth += sure * std::min(per_turn, energy - k * per_turn);
  return int(worth);
}

void Planner::Melee(int who, Tool t, const World* from)
{
  const World& world = from ? *from : this->world;
  const ToolSpec& spec = world.tools[t];
  const Fighter& me = world.fighters[who];
  float reach = MeleeReach(spec);
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& e = world.fighters[i];
    if (!e.alive || !world.Enemies(me, e) || std::fabs(e.pos.y - me.pos.y) > 400)
      continue;
    if (t == SYRINGE && e.poisoned)
      continue;
    // Stand next to it, facing it: bodies touching, not overlapping (from inside
    // its box a swing can start past it), so step back first if need be.
    bool right = e.pos.x >= me.pos.x;
    float x = e.pos.x + (right ? -1 : 1) * ((me.w + e.w) / 2 + 2);
    Vec stand = me.pos;
    float drop = 0;
    bool walks = std::fabs(x - me.pos.x) <= 6 ||
                 (std::fabs(x - me.pos.x) <= world.WalkReach(world.MoveMs()) + 6 && // in the time left
                  Walkable(world, me, x, &stand, &drop));
    if (!walks || drop > 60 || std::fabs(stand.x - x) > 8 || std::fabs(e.pos.y - stand.y) > 40) { // level with it, after the walk
      // Else from here: no room to step back, or up or down a pit's side (the swing's reach checks it).
      if (me.pos.Dist(e.pos) > reach + me.w)
        continue;
      stand = me.pos;
      drop = 0;
    }
    work.Spend(20 + int(std::fabs(stand.x - me.pos.x) / 4));
    // A walk stops within a few pixels of its mark: the swing must land from either side of it.
    float slack = stand.Dist(me.pos) > 1 ? 3 : 0;
    auto lands = [&](float angle) {
      for (float dx : { -slack, 0.f, slack })
        if (!SwingHits(me, stand + Vec(dx, 0), right, angle, spec, e))
          return false;
      return true;
    };
    std::vector<float> angles(1, AimAt(me, stand, right, e.pos, spec)); // through its middle
    for (int k = 0; t != SYRINGE && k < 6; k++)
      angles.push_back(-spec.max_angle + (spec.max_angle - spec.min_angle) * k / 5);
    for (float angle : angles) {
      float wa = WorldAngle(right, angle);
      if (!lands(angle))
        continue;
      World moved_world; // the outcome is judged from where we will stand
      const World* w = &world;
      if (stand.Dist(me.pos) > 1) {
        moved_world = world;
        moved_world.fighters[who].pos = stand;
        w = &moved_world;
      }
      Outcome o;
      if (t == BASEBALL || t == SLAP)
        o = Push(*w, int(i), wa, spec.strength / w->fighter_body.mass, t == SLAP ? spec.damage : 0, work);
      else {
        o.Resize(world.fighters.size());
        o.Add(world, int(i), PoisonWorth(spec.damage, spec.turns, e.energy), false);
      }
      Plan plan;
      plan.actor = who;
      plan.tool = t;
      plan.utility = Utility(o, who, t) - 0.02f * std::fabs(stand.x - me.pos.x) -
                     0.5f * (Peril(*w, me, stand) + PathPeril(world, me, stand, drop));
      Tally(world, me, o, plan);
      plan.tactic = o.harm[i].drowned ? "bat-into-water" : "melee";
      if (std::fabs(stand.x - me.pos.x) > 6)
        plan.Walk(stand.x);
      plan.Select(t).Face(right).Aim(angle);
      plan.Fire(0);
      Consider(plan);
    }
  }
}

// The flamethrower: held, it throws its units' flames one every 60 ms at 10 m/s
// (FlameThrower::p_Shoot, uncharged), each spread up to 0.03 pi either way
// (RandomizeShoot), arcing a little (gravity 0.2) and blown by the wind, each set
// off on the first fighter it meets for its damage. Aimed at each enemy, straight
// and lifted for the arc: the flames that meet anyone, over the spread, hurt.
void Planner::Flamer(int who, const World* from)
{
  const World& world = from ? *from : this->world;
  ToolSpec spec = world.tools[FLAMETHROWER];
  spec.max_strength = 0; // its flames leave at their speed, uncharged
  const float kSpeed = 10, kSpread = 0.03f * kPi, kEveryMs = 60;
  const int kRays = 5;
  const Fighter& me = world.fighters[who];
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& e = world.fighters[i];
    if (!e.alive || !world.Enemies(me, e))
      continue;
    bool right = e.pos.x >= me.pos.x;
    float aim = AimAt(me, me.pos, right, e.pos, spec);
    for (float lift : { 0.f, 0.1f, 0.2f, 0.35f }) {
      float angle = std::max(-spec.max_angle, aim - lift);
      std::vector<int> met(world.fighters.size(), 0);
      for (int r = 0; r < kRays; r++) {
        Flight f = Shot(world, spec, who, right, angle + kSpread * (2.f * r / (kRays - 1) - 1), kSpeed, 0, work);
        if (f.end == Flight::FIGHTER)
          met[f.fighter]++;
      }
      if (!met[i])
        continue;
      Outcome o;
      o.Resize(world.fighters.size());
      for (size_t k = 0; k < met.size(); k++)
        if (met[k])
          o.Add(world, int(k), int(std::lround(spec.damage * spec.left * met[k] / float(kRays))), false);
      Plan plan;
      plan.actor = who;
      plan.tool = FLAMETHROWER;
      plan.utility = Utility(o, who, FLAMETHROWER);
      Tally(world, me, o, plan);
      plan.tactic = "flame";
      plan.Select(FLAMETHROWER).Face(right).Aim(angle).Hold(spec.left * kEveryMs + 300);
      Consider(plan);
    }
  }
}

void Planner::Placed(int who, Tool t, const World* from)
{
  const World& world = from ? *from : this->world;
  const ToolSpec& spec = world.tools[t];
  const Fighter& me = world.fighters[who];
  // Where to drop it, and how sure a victim is to meet it there:
  //  - by an enemy we can walk to and still drop it in time (dynamite goes off by
  //    its fuse; a mine sets itself off by its victim, a dud one time in ten): beside
  //    it, or on the ledge over it, tossed down onto it;
  //  - a mine where an enemy will come: on its way to us, or by a box it will want.
  // Both leave the hand tossed ahead (Dynamite::p_Shoot 3 m/s, Mine::Add 1 m/s, at
  // 45 degrees up the way we face): off an edge, they fall to whoever is below.
  struct Spot { Vec at; int victim; float sure; bool right; };
  std::vector<Spot> spots;
  for (bool right : { true, false })
    spots.push_back(Spot{ me.pos, -1, t == MINE ? 0.f : 1.f, right });
  const float walk = world.WalkReach(world.MoveMs());
  auto walkable = [&](float x, Vec* stand) {
    float drop = 0;
    return std::fabs(x - me.pos.x) <= walk && Walkable(world, me, x, stand, &drop) && drop <= 40 &&
           std::fabs(stand->x - x) <= 8 && Peril(world, me, *stand) + PathPeril(world, me, *stand, drop) <= 10;
  };
  const float toss = t == DYNAMITE ? 3.f : 1.f;
  auto tossed = [&](Vec at, bool right) {
    Launch l;
    l.from = me.Hand(at, right);
    l.speed = Vec((right ? 1 : -1) * toss * 0.7071f, -toss * 0.7071f);
    l.body = spec.body;
    l.timeout = t == DYNAMITE ? spec.timeout : 2;
    l.max_time = l.timeout;
    l.hits_fighters = false;
    return Fly(world, l, work);
  };
  const float range = std::max(spec.blast.range, 20.f);
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& e = world.fighters[i];
    if (!e.alive || !world.Enemies(me, e) || targets.worth[i] <= 0)
      continue;
    float dir = e.pos.x > me.pos.x ? 1.f : -1.f;
    // Beside it or up to a blast's reach off it, either side, facing it (from above:
    // what falls off the edge lands by it), if the toss from there lands in reach.
    if (std::fabs(e.pos.x - me.pos.x) <= walk + range && e.pos.y - me.pos.y > -60 && e.pos.y - me.pos.y < 400)
      for (float off : { 1.f, 2.2f, -1.f })
        for (bool beside : { true, false }) {
          if (!beside && off < 0)
            continue;
          float x = e.pos.x - dir * (beside ? off * ((me.w + e.w) / 2 + 2) : off * range * 0.4f);
          Vec stand;
          if (!(std::fabs(e.pos.y - me.pos.y) <= 60 || !beside))
            continue;
          work.Spend(10 + int(std::fabs(x - me.pos.x) / 4)); // the walk there, pixel by pixel
          if (walkable(x, &stand) && stand.Dist(me.pos) > 6) {
            bool right = e.pos.x > stand.x;
            Flight f = tossed(stand, right);
            if (f.end != Flight::WATER && f.end != Flight::OUTSIDE && f.pos.Dist(e.pos) < range)
                spots.push_back(Spot{ stand, int(i), t == MINE ? 0.9f : 1.f, right });
          }
        }
    // Or where a walk toward it stops: an edge over it (tossed off there), or the wall
    // between us (its blast reaches through: a closed map's cells).
    if (std::fabs(e.pos.x - me.pos.x) <= walk + range && std::fabs(e.pos.x - me.pos.x) > 30) {
      Vec edge;
      float drop = 0;
      work.Spend(20 + int(std::fabs(e.pos.x - me.pos.x) / 4));
      Walkable(world, me, e.pos.x, &edge, &drop);
      if (drop <= 40 && edge.Dist(me.pos) > 6 && std::fabs(edge.x - me.pos.x) <= walk &&
          Peril(world, me, edge) + PathPeril(world, me, edge, drop) <= 10) {
        bool right = e.pos.x > edge.x;
        Flight f = tossed(edge, right);
        if (f.end != Flight::WATER && f.end != Flight::OUTSIDE && f.pos.Dist(e.pos) < range)
          spots.push_back(Spot{ edge, int(i), t == MINE ? 0.9f : 1.f, right });
      }
    }
    if (t != MINE)
      continue;
    // On its way here: the nearer to it, the surer it comes by.
    for (float k : { 0.4f, 0.8f }) {
      float x = me.pos.x + dir * k * std::min(walk, std::fabs(e.pos.x - me.pos.x) - 60);
      Vec stand;
      if (std::fabs(x - me.pos.x) > 60 && walkable(x, &stand))
        spots.push_back(Spot{ stand, int(i), kTrapSure * std::max(0.f, 1 - std::fabs(e.pos.x - stand.x) / 600), dir > 0 });
    }
  }
  if (t == MINE && targets.focus >= 0) // a box: whoever wants it walks onto it
    for (const Thing& b : world.things) {
      Vec stand;
      if ((b.kind == Thing::MEDKIT || b.kind == Thing::WEAPON_CRATE) && walkable(b.pos.x, &stand))
        spots.push_back(Spot{ stand, targets.focus, 0.6f * kTrapSure, b.pos.x > me.pos.x });
    }
  // Then away from it in the move after the drop, the farther the better for its blast.
  const float reach = world.WalkReach(world.after_fire_ms);
  auto friends_near = [&](Vec at) { // a trap our own may walk onto first
    for (const Fighter& c : world.fighters)
      if (c.alive && !world.Enemies(me, c) && !(c.who == me.who) && c.pos.Dist(at) < 150)
        return true;
    return false;
  };
  // (Many spots by now: only the few a victim is surest to meet, and the drops at our feet.)
  std::stable_sort(spots.begin(), spots.end(), [](const Spot& a, const Spot& b) { return a.victim >= 0 && b.victim < 0; });
  int judged = 0;
  for (const Spot& spot : spots) {
    if (spot.sure <= 0 || (t == MINE && spot.sure < 0.8f && friends_near(spot.at)))
      continue;
    if (spot.victim >= 0 && judged++ >= 5)
      continue;
    Fighter there = me;
    there.pos = spot.at;
    Flight f = tossed(spot.at, spot.right);
    if (f.end == Flight::WATER || f.end == Flight::OUTSIDE)
      continue;
    bool trap = t == MINE && spot.sure < 0.8f; // set off later, by the victim walking onto it
    for (int side = -1; side <= 1; side += 2)
      for (float k : { 1.f, 0.6f }) {
        Vec fled;
        float drop = 0;
        if (reach < 20 || !Walkable(world, there, spot.at.x + side * k * reach, &fled, &drop) || drop > 50)
          continue;
        World after = world;
        after.fighters[who].pos = fled;
        if (trap) // the victim where the mine is, when it comes by
          after.fighters[spot.victim].pos = f.pos + Vec(0, -after.fighters[spot.victim].h / 2 + 4);
        Outcome o = Explode(after, f.pos, spec.blast, work);
        if (t == MINE)
          for (size_t i = 0; i < o.harm.size(); i++) {
            Harm& h = o.harm[i];
            if (trap && int(i) != spot.victim && int(i) != who) h = Harm(); // only the one we expect
            h.damage = int(h.damage * spot.sure);
            h.killed = h.killed && spot.sure > 0.8f;
            h.drowned = h.drowned && h.killed;
          }
        Plan plan;
        plan.actor = who;
        plan.tool = t;
        plan.victim = spot.victim;
        plan.impact = f.pos;
        plan.utility = Utility(o, who, t) - 0.5f * (Peril(after, there, fled) + PathPeril(world, there, fled, drop)) -
                       0.002f * std::fabs(spot.at.x - me.pos.x);
        Tally(world, me, o, plan);
        plan.tactic = t != MINE ? "dynamite-drop" : trap ? "mine-trap" : "mine-beside";
        if (spot.at.Dist(me.pos) > 6)
          plan.Walk(spot.at.x);
        plan.Select(t).Face(spot.right).Fire(0).Walk(fled.x);
        Consider(plan);
      }
  }
}

// An anvil takes this much energy from whoever it lands on (Anvil::SignalObjectCollision).
static const int kAnvilDamage = 200;
static const float kSkyAfter = 0.9f; // a strike's victims: worth this share of the keenest grudge

// The air attack's bombs on `target`, the plane flying right (dir 1) or left
// (Plane::Shoot, Refresh, DropBomb): the first let go `distance_to_release`
// short of the target (flying left, OnTopOfTarget counts from its tail: 100 px
// later), each next once the last has fallen clear of the plane. `push`: DropBomb's
// random push across, -50 to 0 (its FORCE_X range), backwards.
static std::vector<Launch> AirStrikeBombs(const World& world, const ToolSpec& spec, Vec target, float dir, float push)
{
  const float plane_h = 65, clear = 60; // px: the plane's height (bombs start under it), the fall a bomb waits for
  const float plane_w = 200, nose = 100;          // px: the plane, Plane::obus_dx
  const float vx = dir * (spec.speed + push / 30), vy = 20.f / 30; // DropBomb's push (its mean down)
  float release = spec.speed * std::sqrt(2 * target.y);
  if (dir > 0 ? release > target.x : release > world.width - target.x - nose)
    release = 0;
  float first = dir > 0 ? target.x - release : target.x + release + plane_w - nose;
  // Each bomb waits for the last to fall `clear` px: t with g t²/2 + vy t = clear (m).
  float g = world.gravity, h = clear / kPixelPerMeter;
  float wait = (-vy + std::sqrt(vy * vy + 2 * g * h)) / g;
  std::vector<Launch> bombs;
  for (int k = 0; k < spec.count; k++) {
    Launch l;
    l.from = Vec(first + dir * k * spec.speed * wait * kPixelPerMeter, plane_h);
    l.speed = Vec(vx, vy);
    l.body = spec.body;
    l.max_time = 8;
    bombs.push_back(l);
  }
  return bombs;
}

// One run of the strike's bombs: a fighter the first bomb reached has likely been
// thrown clear of the next (the search's world stands still), so those count less.
static Outcome AirStrikeRun(const World& world, const ToolSpec& spec, Vec target, float dir, float push, Work& work)
{
  Outcome run;
  run.Resize(world.fighters.size());
  std::vector<int> hits(world.fighters.size(), 0);
  for (const Launch& l : AirStrikeBombs(world, spec, target, dir, push)) {
    Flight f = Fly(world, l, work);
    if (f.end == Flight::WATER || f.end == Flight::OUTSIDE)
      continue;
    Outcome one = Explode(world, f.pos, spec.blast, work);
    for (size_t k = 0; k < one.harm.size(); k++)
      if (one.harm[k].damage || one.harm[k].killed) {
        int dealt = hits[k]++ ? int(one.harm[k].damage * 0.6f) : one.harm[k].damage;
        run.Add(world, int(k), dealt, one.harm[k].drowned);
      }
  }
  return run;
}

void Planner::Strike(int who, Tool t)
{
  const ToolSpec& spec = world.tools[t];
  const Fighter& me = world.fighters[who];
  if ((t == AIR_ATTACK || t == ANVIL) && !world.open_sky)
    return;
  // What falls from the sky reaches anyone: it is called on the ones this character
  // is after (its grudge, its focus), not whoever on the map it would pay most to hit.
  float keenest = 0;
  for (size_t i = 0; i < world.fighters.size(); i++)
    keenest = std::max(keenest, targets.worth[i]);
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& e = world.fighters[i];
    if (!e.alive || !world.Enemies(me, e))
      continue;
    if ((t == AIR_ATTACK || t == ANVIL) && int(i) != targets.nemesis && targets.worth[i] < kSkyAfter * keenest)
      continue;
    Outcome o;
    o.Resize(world.fighters.size());
    Vec click = e.pos;
    Vec impact(-1, -1);
    bool plane_right = true;
    if (t == ANVIL) {
      // Falls straight down, the whole anvil: 92 x 63 px, its left edge at the click
      // (AnvilLauncher::p_Shoot); the first one its box meets (their test boxes) is
      // flattened, any ledge or object under it stops it. Dropped centred on the
      // victim, or a little to a side where that clears a ledge over it; judged over
      // where the hand's shake puts the click (kClickShake), a hit as sure as most
      // of those land it.
      const float wide = 92, tall = 63;
      auto first = [&](float left) {
        for (int y = 0; y < world.height; y += 2, work.Spend(1)) {
          float bottom = y + tall;
          for (float x = left; x <= left + wide; x += 4)
            if (world.Solid(int(x), int(bottom)))
              return -1;
          for (const Thing& th : world.things)
            if (th.Blocks() && th.pos.x + th.hi.x > left && th.pos.x + th.lo.x < left + wide &&
                bottom >= th.pos.y + th.lo.y && y <= th.pos.y + th.hi.y)
              return -1;
          for (size_t k = 0; k < world.fighters.size(); k++) {
            const Fighter& f = world.fighters[k];
            if (f.alive && f.pos.x + f.hit_hi.x > left && f.pos.x + f.hit_lo.x < left + wide &&
                bottom >= f.pos.y + f.hit_lo.y && y <= f.pos.y + f.hit_hi.y)
              return int(k);
          }
        }
        return -1;
      };
      const float sigma = skill.aim_noise * kClickShake;
      static const float kOff[3] = { 0, -1.2f, 1.2f }, kWeight[3] = { 0.5f, 0.25f, 0.25f };
      std::vector<float> share, top_share;
      float top = 0;
      for (float side : { 0.f, -30.f, 30.f, -44.f, 44.f }) {
        float left = e.pos.x - wide / 2 + side;
        share.assign(world.fighters.size(), 0.f);
        for (int k = 0; k < 3; k++) {
          int hit = first(left + kOff[k] * sigma);
          if (hit >= 0)
            share[hit] += kWeight[k];
          if (sigma < 0.5f)
            break;
        }
        if (sigma < 0.5f)
          for (float& v : share) v = v > 0 ? 1.f : 0.f;
        float mine = share[i] + 0.25f * std::accumulate(share.begin(), share.end(), 0.f);
        if (mine > top) {
          top = mine;
          top_share = share;
          click.x = left;
        }
        if (share[i] >= 0.99f)
          break;
      }
      if (top <= 0)
        continue;
      for (size_t k = 0; k < top_share.size(); k++)
        if (top_share[k] > 0) {
          // A sure flattening kills (or takes its 200); a likely one, its share of it.
          int dmg = top_share[k] >= 0.9f ? kAnvilDamage : int(kAnvilDamage * top_share[k]);
          o.Add(world, int(k), std::min(dmg, top_share[k] >= 0.9f ? kAnvilDamage : world.fighters[k].energy - 1), false);
        }
    } else if (t == AIR_ATTACK) {
      // A row of bombs from the plane, flying the better way (the way we face),
      // judged at its middling push; then that way at its push's spread (the
      // bombs drift a metre or two over a long fall), what it deals on average,
      // a kill or a drowning only if most runs make it.
      Outcome way[2];
      for (int w = 0; w < 2; w++)
        way[w] = AirStrikeRun(world, spec, e.pos, w ? -1.f : 1.f, -25, work);
      plane_right = Utility(way[0], who, t) >= Utility(way[1], who, t);
      float dir = plane_right ? 1.f : -1.f;
      Outcome runs[3] = { way[plane_right ? 0 : 1], AirStrikeRun(world, spec, e.pos, dir, -42, work),
                          AirStrikeRun(world, spec, e.pos, dir, -8, work) };
      o.Resize(world.fighters.size());
      for (size_t k = 0; k < world.fighters.size(); k++) {
        int sum = 0, drowned = 0;
        for (const Outcome& r : runs) {
          sum += r.harm[k].damage;
          drowned += r.harm[k].drowned;
        }
        if (drowned >= 2)
          o.Add(world, int(k), 0, true);
        else if (sum)
          o.Add(world, int(k), std::min(sum / 3, world.fighters[k].energy - 1), false);
        if (drowned < 2 && sum && runs[0].harm[k].killed + runs[1].harm[k].killed + runs[2].harm[k].killed >= 2)
          o.Add(world, int(k), world.fighters[k].energy, false);
      }
    } else if (spec.shape.known) {
      // AUTO_BAZOOKA: shot as a bazooka, then homing on the click (Homing).
      bool right = e.pos.x >= me.pos.x;
      Flight f = Homing(world, spec, who, right, std::max(-spec.max_angle, -0.9f), spec.max_strength * 0.5f,
                        click, work);
      if (f.end == Flight::WATER || f.end == Flight::OUTSIDE || f.end == Flight::TIMEOUT)
        continue;
      o = Explode(world, f.pos, spec.blast, work);
      impact = f.pos;
    } else { // AUTO_BAZOOKA, its shape unknown: homes on the target once lit
      Vec up = me.pos + Vec(0, -60);
      if (!world.Free(up) || !world.ClearLine(up, e.pos))
        continue;
      o = Explode(world, e.pos, spec.blast, work);
      for (Harm& h : o.harm) h.damage = int(h.damage * 0.85f);
    }
    Plan plan;
    plan.actor = who;
    plan.tool = t;
    plan.utility = Utility(o, who, t);
    Tally(world, me, o, plan);
    plan.tactic = t == AIR_ATTACK ? "airstrike" : t == ANVIL ? "anvil" : "homing";
    plan.impact = impact;
    bool right = t == AIR_ATTACK ? plane_right : e.pos.x >= me.pos.x;
    plan.Select(t).Face(right);
    if (t == AUTO_BAZOOKA)
      plan.Click(click).Aim(std::max(-spec.max_angle, -0.9f)).Fire(spec.max_strength * 0.5f);
    else if (t == ANVIL)
      plan.Click(click).Fire(0); // dropped on the fire button, once aimed
    else
      plan.Click(click);
    Consider(plan);
  }
}

void Planner::Walker(int who, Tool t, int nth)
{
  const ToolSpec& spec = world.tools[t];
  const Fighter& me = world.fighters[who];
  ToolSpec run = spec;
  if (spec.timer_settable && spec.timeout > 0)
    run.timeout = std::max(spec.timeout, std::min(2 * spec.timeout, std::floor(world.LastMoveMs() / 1000 - 1)));
  else if (run.timeout <= 0)
    run.timeout = 15;
  // (A long run each: only at the nearest few, and the one we are after.)
  std::vector<std::pair<float, int>> near;
  for (size_t i = 0; i < world.fighters.size(); i++)
    if (world.fighters[i].alive && world.Enemies(me, world.fighters[i]))
      near.push_back(std::make_pair(int(i) == targets.focus || int(i) == targets.nemesis ? 0.f : me.pos.Dist(world.fighters[i].pos), int(i)));
  std::sort(near.begin(), near.end());
  if (nth >= int(near.size()))
    return;
  {
    const size_t i = size_t(near[nth].second);
    const Fighter& e = world.fighters[i];
    bool right = e.pos.x >= me.pos.x;
    // They hop along the ground: 2 to 5 m/s (gnu) or 1 to 2 (polecat) across, at
    // random, at most every 0.6 s (gnu) or 0.4 (polecat), for their fuse
    // (RandomSync's ranges, TIME_BETWEEN_REBOUND). Too far at the best hops: no
    // need to look; else it must get there at its middling hops and its slowest.
    float slow = t == GNU ? 2.f : 1.f, fast = t == GNU ? 5.f : 2.f, pause = t == GNU ? 0.6f : 0.4f;
    // Its fuse may be set up to twice its own (WeaponProjectile::SetTimeOut), as long
    // as the turn lets it run; and the launch may lob it onto a ledge, over a rise or
    // into a tunnel's mouth before it hops: a few launches, the one that gets there.
    if (me.pos.Dist(e.pos) > fast * kPixelPerMeter * run.timeout + 800)
      return;
    static const float kLaunches[][2] = { { -0.5f, 0.4f }, { -0.9f, 0.6f }, { -1.2f, 0.85f } };
    float angle = 0, strength = 0;
    Flight f;
    bool there = false;
    for (const auto& l : kLaunches) {
      angle = std::min(-spec.min_angle, std::max(-spec.max_angle, l[0]));
      strength = spec.max_strength * l[1];
      there = true;
      for (float hop : { (slow + fast) / 2, slow })
        if (there) {
          f = Hopping(world, run, who, right, angle, strength, hop, pause, e.pos, kWalkerNear, work);
          there = f.end == Flight::TIMEOUT && f.pos.Dist(e.pos) < kWalkerNear && f.time * 1000 < world.LastMoveMs();
        }
      if (there)
        break;
    }
    if (!there)
      return;
    Outcome o = Explode(world, f.pos, spec.blast, work);
    // Its random hops may set it off anywhere that near its target: each of ours
    // is hurt as if it went off on the side toward them.
    for (size_t k = 0; k < world.fighters.size(); k++) {
      const Fighter& c = world.fighters[k];
      float d = c.pos.Dist(e.pos);
      if (!c.alive || world.Enemies(me, c) || d > std::max(spec.blast.range, spec.blast.blast_range) + kWalkerNear)
        continue;
      Outcome w = Explode(world, e.pos + (c.pos - e.pos) * std::min(1.f, kWalkerNear / std::max(1.f, d)), spec.blast, work);
      o.harm[k] = std::max(o.harm[k], w.harm[k], [](const Harm& a, const Harm& b) { return a.damage < b.damage; });
    }
    for (Harm& h : o.harm) { h.damage = int(h.damage * 0.75f); h.killed = h.killed && h.drowned; }
    // Set off next to it, the polecat farts every half second till its fuse: a
    // whiff poisons anyone for good, 5 a turn (PolecatFart::Refresh); say half
    // the time within its blast's range.
    if (t == POLECAT)
      for (size_t k = 0; k < world.fighters.size(); k++) {
        const Fighter& c = world.fighters[k];
        if (c.alive && !c.poisoned && c.pos.Dist(f.pos) < spec.blast.range)
          o.Add(world, int(k), PoisonWorth(5, 0, c.energy) / 2, false);
      }
    Plan plan;
    plan.actor = who;
    plan.tool = t;
    plan.utility = Utility(o, who, t);
    Tally(world, me, o, plan);
    plan.tactic = "walker";
    plan.impact = f.pos;
    plan.Select(t).Face(right).Aim(angle);
    if (run.timeout != spec.timeout)
      plan.Fuse(int(run.timeout));
    plan.Fire(strength).DetonateNear(int(i), std::min(world.LastMoveMs(), f.time * 1000 + 1000));
    Consider(plan);
  }
}

// The supertux's flight time: its timeout, or what is left of the turn once aimed.
float Planner::TuxSeconds() const
{
  float left = std::max(0.f, world.time_left_ms - 3000) / 1000;
  return world.tools[SUPERTUX].timeout > 0 ? std::min(world.tools[SUPERTUX].timeout, left) : left;
}

// The supertux, piloted along its fastest way to an enemy (through the air, or
// underwater beneath the ground to where no shot reaches), set off at the end.
void Planner::Penguin(int who, int target)
{
  const ToolSpec& spec = world.tools[SUPERTUX];
  const Fighter& me = world.fighters[who];
  const Fighter& e = world.fighters[target];
  TuxRoute route;
  if (!e.alive || !world.Enemies(me, e) || !tux_map.Route(e.pos, &route))
    return;
  // Shot along the route's first leg, or steeper (it starts in a rectangle as tall
  // as it, which a slope may touch at once), the pilot bringing it onto the route.
  Vec first = route.path[1];
  bool right = first.x >= me.pos.x;
  float seconds = TuxSeconds();
  for (float lift : { 0.f, 0.5f, 1.f, 1.5f }) {
    float angle = std::max(-spec.max_angle, AimAt(me, me.pos, right, first, spec) - lift);
    Flight f = Tux(world, spec, who, right, angle, route, seconds, work);
    if (f.end != Flight::GROUND && f.end != Flight::FIGHTER && f.end != Flight::TIMEOUT)
      continue;
    Outcome o = Explode(world, f.pos, spec.blast, work);
    for (Harm& h : o.harm) // the pilot's hand is not the simulation's
      h.damage = int(h.damage * 0.85f);
    Plan plan;
    plan.actor = who;
    plan.tool = SUPERTUX;
    plan.utility = Utility(o, who, SUPERTUX);
    Tally(world, me, o, plan);
    plan.tactic = route.swims ? "tux-swim" : "tux";
    plan.impact = f.pos;
    plan.route = route.path;
    plan.Select(SUPERTUX).Face(right).Aim(angle).Fire(0).Steer(seconds * 1000);
    Consider(plan);
  }
}

void Planner::Kamikaze(int who)
{
  const Fighter& me = world.fighters[who];
  // Where it stands, or walked up against an enemy first, in the time left.
  std::vector<Vec> stands(1, me.pos);
  for (const Fighter& e : world.fighters) {
    if (!e.alive || !world.Enemies(me, e))
      continue;
    float x = e.pos.x + (e.pos.x >= me.pos.x ? -1 : 1) * ((me.w + e.w) / 2 + 2);
    Vec stand;
    float drop = 0;
    if (std::fabs(x - me.pos.x) > 6 && std::fabs(x - me.pos.x) <= world.WalkReach(world.MoveMs()) &&
        Walkable(world, me, x, &stand, &drop))
      stands.push_back(stand);
  }
  for (Vec stand : stands) {
    work.Spend(20);
    Outcome o = Explode(world, stand, world.tools[SUICIDE].blast, work);
    Outcome others = o;
    o.Add(world, who, me.energy, false);
    others.harm[who] = Harm();
    Plan plan;
    plan.actor = who;
    plan.tool = SUICIDE;
    // A last stand: the doomed (and the dramatic, the reckless) count their own life as spent.
    float doom = me.energy < 30 ? std::min(1.f, 0.4f + me.traits[DRAMA] + 0.5f * me.traits[RECKLESSNESS]) : 0.f;
    plan.utility = doom * 0.8f * Utility(others, who, SUICIDE) + (1 - doom) * Utility(o, who, SUICIDE) -
                   0.02f * std::fabs(stand.x - me.pos.x);
    Tally(world, me, o, plan);
    plan.tactic = "kamikaze";
    if (stand.Dist(me.pos) > 1)
      plan.Walk(stand.x);
    plan.Select(SUICIDE).Fire(0).Wait(FuseWait(world, SUICIDE));
    Consider(plan);
  }
}

// ---------------------------------------------------------------------------
// Temperament: before acting, a coward low on health gets out of the line of
// fire, a hothead closes in on its target. Both leave the turn going: what to
// do from there is planned afresh.

static const float kTemperDesire = 0.45f;  // how much a move must be wanted to be played first

static bool InLineOfFire(const World& world, const Fighter& me, Vec at)
{
  for (const Fighter& o : world.fighters)
    if (o.alive && world.Enemies(me, o) && o.pos.Dist(at) < 700 && world.ClearLine(o.pos + Vec(0, -8), at + Vec(0, -8)))
      return true;
  return false;
}

void Planner::Temper(int who)
{
  const Fighter& me = world.fighters[who];
  const Traits& t = me.traits;
  float hurt = std::min(1.f, std::max(0.f, (70.f - me.energy) / 50.f));
  fear = (t[COWARDICE] + 0.5f * t[CAUTION] - 0.5f * t[RECKLESSNESS]) * hurt;
  dare = 0.75f * (t[RECKLESSNESS] + t[AGGRESSION]) - 0.5f * (t[COWARDICE] + t[CAUTION]);
  if (settled)
    return;
  auto dry = [&](Vec v) { return v.y < world.water_y - 30; };
  // What a spot costs a fighter afraid for its life: being seen, and what may go off by it.
  auto danger = [&](Vec at, Vec from) {
    return 3 * Exposure(world, me, at) + (Peril(world, me, at) + PathPeril(world, me, from)) / 15;
  };
  Vec end;
  float drop;
  if (fear >= kTemperDesire) {
    // Hiding: every spot in walking reach, and (afraid enough, and with one)
    // every spot a teleport reaches; the least exposed wins if it is worth it.
    float here = danger(me.pos, me.pos), best_cost = here - 0.6f;
    for (float d = 30; d <= world.WalkReach(world.LastMoveMs()); d += std::max(30.f, d / 4)) // finer near
      for (float dir : { -1.f, 1.f }) {
        work.Spend(60);
        if (!Walkable(world, me, me.pos.x + dir * d, &end, &drop) || drop > 40 || !dry(end))
          continue;
        float cost = danger(end, end) + d / 600;
        if (cost < best_cost) {
          best_cost = cost;
          Plan p;
          p.actor = who;
          p.utility = fear;
          p.ends_turn = false;
          p.tactic = "take-cover";
          p.Walk(end.x);
          reposition = p;
        }
      }
    if (Usable(TELEPORTATION) && fear >= 0.7f)
      for (float dx = -900; dx <= 900; dx += 75) {
        Vec spot;
        if (std::fabs(dx) < 300 || !LandingAt(world, me.pos.x + dx, me.h, &spot) || !TeleportSpot(world, me, &spot))
          continue;
        work.Spend(80);
        float cost = danger(spot, me.pos) + 0.4f + AmmoCost(TELEPORTATION) / 20;
        if (cost < best_cost) {
          best_cost = cost;
          Plan p;
          p.actor = who;
          p.tool = TELEPORTATION;
          p.utility = fear;
          p.tactic = "hide-teleport"; // the whole turn, to get out of sight
          p.Select(TELEPORTATION).Click(spot);
          reposition = p;
        }
      }
    if (!reposition.Empty())
      return;
  }
  int goal = targets.nemesis >= 0 ? targets.nemesis : targets.focus;
  if (dare < kTemperDesire || goal < 0)
    return;
  const Fighter& e = world.fighters[goal];
  float gap = std::fabs(e.pos.x - me.pos.x);
  float dir = e.pos.x > me.pos.x ? 1.f : -1.f;
  // As far toward it as the ground allows (stopping short of bumping into
  // it), but never onto a mine, by a barrel or at the edge of the water.
  for (float step = std::min(0.8f * world.WalkReach(world.MoveMs()), gap - 50); step >= 40; step -= 40) {
    work.Spend(60);
    if (Walkable(world, me, me.pos.x + dir * step, &end, &drop) && drop <= 60 && dry(end) &&
        Peril(world, me, end) + PathPeril(world, me, end, drop) < 4 + 10 * dare) { // the bold accept some
      Plan p;
      p.actor = who;
      p.victim = goal;
      p.utility = dare;
      p.tactic = "charge";
      p.ends_turn = false;
      p.Walk(end.x);
      reposition = p;
      return;
    }
  }
}

// ---------------------------------------------------------------------------
// Graves: plans that use the ground against a victim. One search over
// (setup, finisher) pairs: a setup is a shot already scored that lands by the
// victim's feet (its crater undermines the ledge, opens a slope to the water or
// digs a pit around it); its finisher is next turn's best blow on the victim
// where the setup leaves it, in the ground the setup leaves (a lob that stays
// in the pit, a bat over the new edge). Cheap geometry picks the victims and
// the setups; only the best few are simulated, with the same physics as shots.

static const float kNextTurn = 0.5f;   // a finisher is a turn away: the victim may move, others play

// How much a fighter's spot lends itself to a grave: an edge over the water or
// the void close by, a thin floor, a slope. 0: solid flat ground far from any edge.
static float GravePotential(const World& world, const Fighter& e)
{
  float feet = e.pos.y + e.h / 2, g = 0;
  for (float dx = 20; dx <= 120; dx += 20)
    for (float side : { -1.f, 1.f }) {
      float x = e.pos.x + side * dx;
      float below = world.GroundBelow(Vec(x, feet));
      if (x < 0 || x >= world.width || below >= world.water_y - 1 || below >= world.height) {
        g = std::max(g, 1.2f - dx / 120);
        break;
      }
    }
  int floor = 0;
  while (floor < 60 && world.Solid(int(e.pos.x), int(feet) + 2 + floor)) floor++;
  if (floor < 40) g += 0.5f * (1 - floor / 40.f);    // a thin ledge: dig through it
  float slope = std::fabs(world.GroundBelow(Vec(e.pos.x + 16, e.pos.y)) - world.GroundBelow(Vec(e.pos.x - 16, e.pos.y))) / 32;
  return g + std::min(0.5f, slope) + 0.3f;            // anyone can be put in a pit
}

static bool Bouncy(Tool t) { return t == GRENADE || t == CLUSTER_BOMB || t == BOUNCE_BALL || t == DISCO_GRENADE; }

float Planner::Finisher(const World& after, int who, int victim, Vec at, Tool* tool, int* tries)
{
  const long start = work.used;
  int tried = 0;
  const Fighter& me = after.fighters[who];
  float best = 0;
  // A pit: ground both sides of it, at its height, close by.
  auto wall = [&](float side) {
    for (float dx = 12; dx <= 50; dx += 4)
      if (after.Solid(int(at.x + side * dx), int(at.y - 4)))
        return true;
    return false;
  };
  bool pit = wall(-1) && wall(1);
  for (Tool t : { GRENADE, CLUSTER_BOMB, BOUNCE_BALL, DISCO_GRENADE, BAZOOKA, DYNAMITE }) {
    if ((tries && tried >= *tries) || work.used - start > kFinisherWork)
      break; // a fighter blown about a shaft is a long flight: the same few blasts dug and undug
    if (!Usable(t))
      continue;
    tried++;
    // In a pit what bounces stays with it; out in the open a lob lands only near.
    float sure = pit ? (Bouncy(t) ? 1.f : 0.75f) : (t == DYNAMITE ? 0.3f : 0.6f);
    Blast blast = after.tools[t].blast;
    blast.damage *= FragmentFactor(t);
    Outcome o = Explode(after, at + Vec(0, 6), blast, work);
    o.harm[who] = Harm(); // thrown from elsewhere
    float u = sure * Utility(o, who, t);
    if (u > best) { best = u; *tool = t; }
  }
  if (Usable(BASEBALL) || Usable(SLAP)) {
    Tool t = Usable(BASEBALL) ? BASEBALL : SLAP;
    for (float side : { -1.f, 1.f }) {
      float wa = side > 0 ? -0.5f : kPi + 0.5f;
      Outcome o = Push(after, victim, wa, after.tools[t].strength / after.fighter_body.mass, after.tools[t].damage, work);
      float u = 0.8f * Utility(o, who, t);
      if (u > best) { best = u; *tool = t; }
    }
  }
  (void)me;
  if (tries) *tries = tried;
  return best;
}

void Planner::Graves(int who)
{
  const Fighter& me = world.fighters[who];
  // The victims: worth hurting, and standing somewhere the ground can be used.
  std::vector<std::pair<float, int>> victims;
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& e = world.fighters[i];
    if (e.alive && world.Enemies(me, e) && targets.worth[i] > 0)
      victims.push_back(std::make_pair(-targets.worth[i] * GravePotential(world, e), int(i)));
  }
  std::sort(victims.begin(), victims.end());
  if (victims.size() > 2)
    victims.resize(2);
  // The setups: landings by a victim's feet, nearest first.
  std::vector<GraveSetup> setups;
  for (const auto& v : victims) {
    const Fighter& e = world.fighters[v.second];
    Vec feet = e.pos + Vec(0, e.h / 2);
    for (size_t k = 0; k < landings.size(); k++) {
      // Where a bouncing, fused weapon comes to rest is too uncertain to dig with.
      if (landings[k].who != who || world.tools[landings[k].tool].timeout > 0)
        continue;
      float d = landings[k].at.Dist(feet);
      const Blast& b = world.tools[landings[k].tool].blast;
      if (d >= b.range + e.w / 2)
        continue;
      // Two kinds of setups: right under its feet (the floor goes), and on the
      // crater's rim beyond the blast's push (it slides into the hole and stays).
      float rim = std::fabs(d - (b.blast_range + b.range) / 2);
      GraveSetup g;
      g.score = std::min(d, rim) + 40 * v.first; g.landing = k; g.victim = v.second;
      setups.push_back(g);
    }
    work.Spend(int(landings.size() / 8));
  }
  std::sort(setups.begin(), setups.end(), [](const GraveSetup& a, const GraveSetup& b) { return a.score < b.score; });
  // Shots landing on the same spot are the same setup: one each.
  for (const GraveSetup& g : setups) {
    if ((int)grave_setups.size() >= kGraveSims)
      break;
    bool seen = false;
    for (const GraveSetup& o : grave_setups)
      seen = seen || landings[o.landing].at.Dist(landings[g.landing].at) < 10;
    if (!seen)
      grave_setups.push_back(g);
  }
}

void Planner::GraveSim(int who, int k)
{
  if (k >= (int)grave_setups.size())
    return;
  const GraveSetup& s = grave_setups[k];
  const Fighter& me = world.fighters[who];
  // Taste: show-offs and tricksters love a plan; brutes would rather just hit.
  float taste = 0.6f + 0.5f * (me.traits[SHOWMANSHIP] + me.traits[CUNNING]);
  const Landing& l = landings[s.landing];
  Blast blast = world.tools[l.tool].blast;
  blast.damage *= FragmentFactor(l.tool);
  Outcome now = Explode(world, l.at, blast, work);
  float u_now = Utility(now, who, l.tool);
  if (u_now <= -1e8f)
    return;
  Plan plan;
  plan.actor = who;
  plan.tool = l.tool;
  plan.victim = s.victim;
  plan.impact = l.at;
  Tally(world, me, now, plan);
  plan.Shoot(l.tool, l.right, l.angle, l.strength, world.tools[l.tool].timer_settable && l.fuse > 0 ? l.fuse : -1);
  if (now.harm[s.victim].killed) {
    // The crater did it: the same blast over undug ground would not have drowned it.
    if (!now.harm[s.victim].drowned || Explode(world, l.at, blast, work, false).harm[s.victim].drowned)
      return; // a plain kill, already among the shots
    plan.tactic = "grave:undermine";
    plan.utility = u_now * (0.8f + 0.3f * taste);
    Consider(plan);
    return;
  }
  // Turn two, in the ground the setup leaves: what the hole is worth is next
  // turn's best blow there, over the same blow in the ground as it is (GraveEnd).
  Overlay ground(world.terrain);
  ground.holes.push_back({ l.at, blast.range });
  // (the distance field stays: holes only take ground away, so it is still a lower bound)
  World after = Aftermath(now, &ground);
  Tool finisher = NO_TOOL;
  int tries = 99;
  float later = Finisher(after, who, s.victim, after.fighters[s.victim].pos, &finisher, &tries);
  if (finisher == NO_TOOL)
    return;
  GraveSetup& g = grave_setups[k];
  g.plan = plan; g.now = now; g.u_now = u_now; g.later = later; g.tries = tries;
}

void Planner::GraveEnd(int who, int k)
{
  if (k >= (int)grave_setups.size() || grave_setups[k].plan.steps.empty())
    return;
  GraveSetup& g = grave_setups[k];
  World after = Aftermath(g.now, world.terrain);
  after.fighters[g.victim].pos = world.fighters[g.victim].pos; // undug: where it stood
  Tool plain_finisher = NO_TOOL;
  float plain = Finisher(after, who, g.victim, after.fighters[g.victim].pos, &plain_finisher, &g.tries);
  if (g.later - plain < 5)
    return;
  const Fighter& me = world.fighters[who];
  float taste = 0.6f + 0.5f * (me.traits[SHOWMANSHIP] + me.traits[CUNNING]);
  Plan plan = g.plan;
  plan.tactic = "grave:pit";
  plan.utility = g.u_now + kNextTurn * taste * (g.later - plain);
  Consider(plan);
}

// The world after a blast: its harm done, everyone where it left them, on `ground`.
World Planner::Aftermath(const Outcome& now, const Terrain* ground)
{
  World after = world;
  work.Spend(long(after.fighters.size()) * 8);
  after.terrain = ground;
  for (size_t i = 0; i < after.fighters.size(); i++) {
    after.fighters[i].energy -= now.harm[i].damage;
    after.fighters[i].alive = after.fighters[i].alive && !now.harm[i].killed;
    if (!now.rest.empty()) after.fighters[i].pos = now.rest[i];
  }
  return after;
}

// A barrel by an enemy: shoot the barrel, not the enemy (and what it sets off).
void Planner::BarrelShots(int who, Tool t)
{
  const ToolSpec& spec = world.tools[t];
  const Fighter& me = world.fighters[who];
  int shots = std::max(1, spec.left);
  if (spec.damage * (t == SHOTGUN ? 4 : 1) * shots < kBarrelEnergy)
    return;
  float reach = t == SHOTGUN ? 250.f : t == SUBMACHINE_GUN ? 500.f : t == GUN ? 600.f : 2000.f;
  for (const Thing& b : world.things) {
    if (b.kind != Thing::BARREL)
      continue;
    bool near = false; // only barrels by an enemy are worth a bullet
    for (const Fighter& e : world.fighters)
      near = near || (e.alive && world.Enemies(me, e) && e.pos.Dist(b.pos) < b.blast.range + 30);
    bool right = b.pos.x >= me.pos.x;
    Vec hand = me.Hand(me.pos, right);
    float wa = std::atan2(b.pos.y - hand.y, b.pos.x - hand.x);
    float angle = right ? wa : kPi - wa;
    if (angle > kPi) angle -= 2 * kPi;
    float d = hand.Dist(b.pos);
    if (!near || -angle < spec.min_angle || -angle > spec.max_angle || d > reach ||
        !world.ClearLine(Muzzle(me, right, wa), b.pos))
      continue;
    work.Spend(int(d / 8));
    Outcome o = Explode(world, b.pos, b.blast, work);
    Plan plan;
    plan.actor = who;
    plan.tool = t;
    plan.utility = Utility(o, who, t);
    Tally(world, me, o, plan);
    plan.tactic = "barrel-shot";
    plan.impact = b.pos;
    plan.Select(t).Face(right).Aim(angle);
    for (int s = 0; s < shots; s++) {
      if (s) plan.Wait(t == SUBMACHINE_GUN ? 100 : 1000);
      plan.Fire(0);
    }
    Consider(plan);
  }
}

// ---------------------------------------------------------------------------
// Positions: with a long turn, the search again from spots a walk away (each in
// slices of its share of the extra budget); the best of them, clearly better
// than any shot from here, is walked to, and the turn thinks again there.

void Planner::PositionSpots()
{
  if (rescue) {
    if (!best.empty() && best.front().utility > 0) {
      next = tasks.size();
      return;
    }
    budget = std::max(budget, work.used) + long(skill.budget * kRescueShare);
  }
  const Fighter& me = world.fighters[actor];
  // What is left once there: the shot, its flight and the retreat after it.
  const float move_ms = world.MoveMs() - kPositionsShotMs;
  auto been = [&](Vec v) { // back where this turn has stood or got stuck
    for (Vec b : blocked)
      if (NearGoal(v, b, 30)) return true;
    return v.Dist(me.pos) < 40;
  };
  const float risk = Peril(world, me, me.pos) + 5; // no worse off there (an edge is an edge)
  std::vector<Way> ways;
  for (const Way& w : Ways(actor, move_ms, risk, true))
    if (!been(w.at))
      ways.push_back(w);
  // A few, spread: one per 60 px (the nearest way there), then evenly by distance.
  std::sort(ways.begin(), ways.end(), [&](const Way& a, const Way& b) { return a.at.Dist(me.pos) < b.at.Dist(me.pos); });
  std::vector<Way> apart;
  for (const Way& w : ways) {
    bool near = false;
    for (const Way& o : apart)
      near = near || o.at.Dist(w.at) < 60;
    if (!near)
      apart.push_back(w);
  }
  for (size_t i = 0; i < std::min(apart.size(), kPositionSpots); i++) {
    const Way& w = apart[apart.size() <= kPositionSpots ? i : i * (apart.size() - 1) / (kPositionSpots - 1)];
    std::unique_ptr<Spot> sp(new Spot{ w.at, w.move, world, skill, nullptr });
    sp->world.fighters[actor].pos = w.at;
    sp->world.time_left_ms -= w.ms;
    sp->skill.setups = false;
    sp->skill.actors = 1;
    sp->skill.refine = std::min(1, skill.refine);
    sp->skill.angles = std::max(6, skill.angles / 2);
    sp->skill.strengths = std::max(3, skill.strengths / 2);
    sp->skill.budget = 1L << 40; // bounded by its slices
    sp->planner.reset(new Planner(sp->world, memory, sp->skill, actor, roll, field, true));
    spots.push_back(std::move(sp));
  }
}

std::vector<Planner::Way> Planner::Ways(int who, float move_ms, float risk, bool walks)
{
  const Fighter& me = world.fighters[who];
  auto dry = [&](Vec v) { return v.y < world.water_y - 40; };
  std::vector<Way> ways;
  // On foot, as far as it gets either way (a wall, a slope it cannot climb, an edge too deep)...
  std::vector<Vec> froms(1, me.pos);
  static const float kWalks[] = { 100, 250, 450 };
  for (float dir : { -1.f, 1.f })
    for (float dx : kWalks) {
      Vec end;
      float drop = 0;
      work.Spend(40 + int(std::min(dx, world.WalkReach(move_ms)) / 4));
      Walkable(world, me, me.pos.x + dir * std::min(dx, world.WalkReach(move_ms)), &end, &drop);
      bool stopped = dx == kWalks[2] || std::fabs(end.x - me.pos.x) < dx - 20;
      if (stopped && drop <= 60 && std::fabs(end.x - me.pos.x) > 6) {
        froms.push_back(end);
        // A run-up: a jump from right at a wall's foot only bumps into it.
        for (float run : { 20.f, 40.f }) {
          Vec back;
          float d2 = 0;
          if (std::fabs(end.x - me.pos.x) > run + 10 && Walkable(world, me, end.x - dir * run, &back, &d2) && d2 <= 60)
            froms.push_back(back);
        }
      }
      if (walks && drop <= 60 && dry(end) && Peril(world, me, end) + PathPeril(world, me, end, drop) <= risk) {
        Plan p;
        p.Walk(end.x);
        ways.push_back({ end, p, 1000 * std::fabs(end.x - me.pos.x) / (0.8f * world.walk_speed) });
      }
      if (stopped)
        break;
    }
  // ... and a jump from here or from where a walk stops: up a ledge, out of a pit;
  // or off the edge where it stops, down onto the ledge below.
  static const Step::Kind kJumps[3] = { Step::JUMP, Step::HIGH_JUMP, Step::BACK_JUMP };
  for (Vec from : froms) {
    float walk_ms = 1000 * std::fabs(from.x - me.pos.x) / (0.8f * world.walk_speed);
    if (from.Dist(me.pos) > 6 && Peril(world, me, from) + PathPeril(world, me, from) > risk)
      continue;
    for (int j = 0; j < 3; j++)
      for (bool right : { true, false }) {
        const World::JumpSpec& js = world.jumps[j];
        float wa = right ? js.angle : kPi - js.angle;
        Flight f = Knock(world, who, from, LaunchSpeed(wa, js.strength), work);
        float ms = f.time * 1000 + 1500 + walk_ms;
        if (f.end != Flight::GROUND || f.impact_speed > world.safe_fall - 3 || ms > move_ms || !dry(f.pos) ||
            f.pos.Dist(from) < 20 || Peril(world, me, f.pos) > risk)
          continue;
        Plan p;
        if (from.Dist(me.pos) > 6)
          p.Walk(from.x);
        p.Face(right).Jump(kJumps[j]);
        ways.push_back({ f.pos, p, ms });
      }
    if (from.Dist(me.pos) <= 6)
      continue;
    float dir = from.x > me.pos.x ? 1.f : -1.f;
    Flight f = Knock(world, who, from + Vec(dir * 4, 0), Vec(dir * 1.5f, 0), work);
    float ms = f.time * 1000 + 500 + walk_ms;
    if (f.end != Flight::GROUND || f.impact_speed > world.safe_fall - 3 || ms > move_ms || !dry(f.pos) ||
        f.pos.y < from.y + 30 || Peril(world, me, f.pos) > risk)
      continue;
    Plan p;
    p.Walk((f.pos.x - from.x) * dir > 12 ? f.pos.x : from.x + dir * 12); // on past the edge, to where it lands
    ways.push_back({ f.pos, p, ms });
  }
  return ways;
}

void Planner::Approach(int who, int k)
{
  static const Tool kClose[] = { BASEBALL, SLAP, SYRINGE, DYNAMITE, FLAMETHROWER };
  const Fighter& me = world.fighters[who];
  if (k == 0) { // the ways, once (no enemy a walk and a jump away: no need to look)
    bool any = false;
    for (const Fighter& e : world.fighters)
      any = any || (e.alive && world.Enemies(me, e) &&
                    std::fabs(e.pos.x - me.pos.x) < std::min(world.WalkReach(world.MoveMs()), 450.f) + 250 &&
                    std::fabs(e.pos.y - me.pos.y) < 400);
    if (!any)
      return;
    // The few that land nearest an enemy, apart.
    std::vector<std::pair<float, Way>> near;
    for (const Way& w : Ways(who, world.MoveMs(), Peril(world, me, me.pos) + 5, false))
      for (const Fighter& e : world.fighters)
        if (e.alive && world.Enemies(me, e) && std::fabs(e.pos.x - w.at.x) < 200 && std::fabs(e.pos.y - w.at.y) < 80) {
          near.push_back(std::make_pair(e.pos.Dist(w.at), w));
          break;
        }
    std::sort(near.begin(), near.end(), [](const std::pair<float, Way>& a, const std::pair<float, Way>& b) { return a.first < b.first; });
    for (const auto& n : near)
      if (approach_ways.size() < 3 &&
          std::none_of(approach_ways.begin(), approach_ways.end(), [&](const Way& o) { return o.at.Dist(n.second.at) < 40; }))
        approach_ways.push_back(n.second);
    return;
  }
  Tool t = kClose[k - 1];
  if (!Usable(t))
    return;
  for (const Way& w : approach_ways) {
    World there = world;
    there.fighters[who].pos = w.at;
    there.time_left_ms -= w.ms;
    via = &w;
    t == FLAMETHROWER ? Flamer(who, &there) : t == DYNAMITE ? Placed(who, t, &there) : Melee(who, t, &there);
    via = nullptr;
  }
}

void Planner::Follow(const Plan& f)
{
  BallisticShot shot;
  if ((f.actor != actor && f.actor != world.owed) || f.tactic != "ballistic" || !ShotOf(f, &shot))
    return;
  Tool t = f.tool;
  int who = f.actor;
  tasks.insert(tasks.begin() + searched_from, [=] { Consider(ScoreBallistic(world, *this, work, who, t, shot)); });
  finish_from++;
  if (reach_from) reach_from++;
  if (positions_from) positions_from++;
}

void Planner::PositionThink(size_t k, long slice)
{
  if (k >= spots.size() || spots[k]->planner->Done())
    return;
  long before = spots[k]->planner->WorkUsed();
  spots[k]->planner->Think(slice);
  work.Spend(spots[k]->planner->WorkUsed() - before);
}

void Planner::Positions()
{
  float here = best.empty() ? 0.f : best.front().utility;
  const Fighter& me = world.fighters[actor];
  for (const std::unique_ptr<Spot>& sp : spots) {
    const std::vector<Plan>& there = sp->planner->Best();
    if (there.empty() || !IsAttack(there.front().tool))
      continue;
    // Discounted for the walk (the world moves on, the spot may differ a little).
    float u = there.front().utility * kPositionTrust - 3 * Exposure(world, me, sp->at);
    if (u <= here + std::max(kPositionGain, 0.15f * std::fabs(here)))
      continue;
    Plan p;
    p.actor = actor;
    p.victim = there.front().victim;
    p.utility = u;
    p.tactic = "position";
    p.impact = sp->at;
    p.ends_turn = false; // go there, think again, shoot
    p.steps = sp->move.steps;
    p.then = std::make_shared<Plan>(there.front());
    Consider(p);
  }
}

// ---------------------------------------------------------------------------
// Setups: when no attack is worth it, get in position for the next turns.

void Planner::Setups(int who)
{
  if (!best.empty() && best.front().utility >= kSetupThreshold)
    return;
  const Fighter& me = world.fighters[who];
  int goal = targets.nemesis >= 0 ? targets.nemesis : targets.focus;

  if (goal < 0)
    return;
  const Fighter& e = world.fighters[goal];
  float worth = targets.worth[goal];
  // A vantage point: ground near the target, a clear line to it, dry feet.
  auto vantage = [&](Vec* spot) {
    float best_score = -1;
    static const float offsets[] = { -160, -120, -90, 90, 120, 160 };
    for (float dx : offsets) {
      Vec s;
      if (!StandAt(world, e.pos.x + dx, e.pos.y - 80, me.h, &s))
        continue;
      work.Spend(40);
      if (s.y > world.water_y - 30 || !world.ClearLine(s + Vec(0, -8), e.pos))
        continue;
      float score = 100 - std::fabs(std::fabs(dx) - 110) - 3 * Peril(world, me, s); // not by a mine or a barrel
      for (const Fighter& o : world.fighters) // keep away from the other enemies
        if (o.alive && world.Enemies(me, o) && &o != &e && o.pos.Dist(s) < 120)
          score -= 30;
      if (score > best_score) { best_score = score; *spot = s; }
    }
    return best_score > 0;
  };
  Vec spot;
  bool has_spot = vantage(&spot);
  bool can_see = world.ClearLine(me.pos + Vec(0, -8), e.pos);

  Vec landing = spot;
  if (has_spot && !can_see && Usable(TELEPORTATION) && TeleportSpot(world, me, &landing)) {
    Plan p;
    p.actor = who; p.tool = TELEPORTATION; p.victim = goal;
    p.utility = 6 + 6 * worth * me.traits[CUNNING] - AmmoCost(TELEPORTATION);
    p.tactic = "teleport-to-vantage";
    p.Select(TELEPORTATION).Click(landing);
    Consider(p);
  }
  if (has_spot && !can_see && Usable(JETPACK) && JetpackMs(world, spot.Dist(me.pos)) + 2000 <= world.MoveMs() &&
      JetpackClear(world, me, spot)) {
    Plan p;
    p.actor = who; p.tool = JETPACK; p.victim = goal;
    int tanks = JetpackTanks(world, spot.Dist(me.pos));
    p.utility = 5 + 5 * worth * (me.traits[RECKLESSNESS] + me.traits[SHOWMANSHIP]) / 2 - tanks * AmmoCost(JETPACK);
    p.tactic = "jetpack-to-vantage";
    p.ends_turn = false; // fly there, then think again and shoot
    p.Select(JETPACK).Fire(0).FlyTo(spot, world.MoveMs() - 2000, tanks);
    Consider(p);
  }
  // Walk toward the target (with a parachute for big drops), then think again.
  // A wall or a gap in the way: walk up to it and jump (the engine's own jump,
  // landing unhurt, nearer, out of the water), then think again.
  // No way toward it: toward the nearest other enemies instead.
  auto approach = [&](int goal) {
    const Fighter& e = world.fighters[goal];
    bool found = false;
    // Up to beside it (in reach of a swing), as far as the turn's time allows while
    // leaving it a shot: none when what is left is for the shot.
    float leg = world.WalkReach(world.MoveMs());
    float x = me.pos.x + (e.pos.x > me.pos.x ? 1 : -1) * std::min(leg, std::fabs(e.pos.x - me.pos.x) - (me.w + e.w) / 2 - 2);
    Vec end;
    float drop = 0;
    float advance = 3 + 2 * me.traits[AGGRESSION] - me.traits[COWARDICE];
    // No worse off than standing here (an edge is an edge, wherever it is met).
    const float risk = Peril(world, me, me.pos) + 4;
    bool walks = std::fabs(x - me.pos.x) > 20 && Walkable(world, me, x, &end, &drop, Usable(PARACHUTE));
    // Under the parachute taken for a big drop, it lands unhurt.
    if (walks && !(drop > 60 && !Usable(PARACHUTE)) && Peril(world, me, end) + PathPeril(world, me, end, drop > 60 ? 0 : drop) < risk) {
      Plan p;
      p.actor = who; p.victim = goal;
      p.utility = advance;
      p.tactic = "advance";
      p.ends_turn = false;
      if (drop > 60) { p.tool = PARACHUTE; p.Select(PARACHUTE); p.impact = end; } // where it lands (the log checks it)
      p.Walk(end.x);
      Consider(p);
      found = true;
    } else if (std::fabs(x - me.pos.x) > 20 && !walks) {
      // `end`: as far as the walk got.
      Vec from = end;
      float before = std::fabs(e.pos.x - from.x);
      static const Step::Kind kJumps[3] = { Step::JUMP, Step::HIGH_JUMP, Step::BACK_JUMP };
      // No jump gets on: low gravity (LowGrav::p_Shoot, the jumper's alone) carries
      // one further. Lit already (earlier this turn), every jump has it.
      std::vector<float> gravities(1, 0.f); // as it is
      bool lit = me.gravity < world.fighter_body.gravity_factor;
      if (Usable(LOWGRAV) && !lit)
        gravities.push_back(kLowGravity);
      for (float gravity : gravities)
      for (int j = 0; j < 3 && !(gravity > 0 && found); j++)
        for (bool right : { true, false }) {
          const World::JumpSpec& js = world.jumps[j];
          Flight f = Knock(world, who, from, LaunchSpeed(WorldAngle(right, js.angle), js.strength), work, gravity);
          float gain = before - std::fabs(e.pos.x - f.pos.x);
          // Unhurt with a margin, and well out of the water: a jump is only as sure as its take-off.
          if (f.end != Flight::GROUND || f.impact_speed > world.safe_fall - 3 || gain < 24 ||
              f.time * 1000 + 1500 > world.MoveMs() ||
              f.pos.y > world.water_y - 40 || Peril(world, me, f.pos) >= risk)
            continue;
          Plan p;
          p.actor = who; p.victim = goal;
          p.utility = advance - 0.5f + 0.005f * gain;
          p.tactic = gravity > 0 || lit ? "hop-lowgrav" : "hop";
          p.impact = f.pos; // where it lands (the log checks it)
          p.ends_turn = false;
          // From the end of a walk: walk there first (no worse off there either,
          // nor on the way down), and jump from where it really stops.
          if (from.Dist(me.pos) > 6 && Peril(world, me, from) + PathPeril(world, me, from, drop) >= risk)
            continue;
          if (from.Dist(me.pos) > 6)
            p.Walk(from.x), p.impact = from;
          else {
            if (gravity > 0) { p.tool = LOWGRAV; p.Select(LOWGRAV).Fire(0); }
            p.Face(right).Jump(kJumps[j]);
          }
          Consider(p);
          found = true;
        }
    }
    return found;
  };
  if (!approach(goal)) {
    std::vector<std::pair<float, int>> others;
    for (size_t i = 0; i < world.fighters.size(); i++)
      if (int(i) != goal && world.fighters[i].alive && world.Enemies(me, world.fighters[i]))
        others.push_back(std::make_pair(world.fighters[i].pos.Dist(me.pos), int(i)));
    std::sort(others.begin(), others.end());
    for (size_t k = 0; k < others.size() && k < 2; k++)
      if (approach(others[k].second))
        break;
  }
  // A box in walking reach, then think again.
  for (const Thing& b : world.things) {
    if (b.kind != Thing::MEDKIT && b.kind != Thing::WEAPON_CRATE)
      continue;
    Vec end;
    float drop = 0;
    if (std::fabs(b.pos.x - me.pos.x) > world.WalkReach(world.LastMoveMs()) || std::fabs(b.pos.y - me.pos.y) > 120 ||
        !Walkable(world, me, b.pos.x, &end, &drop) || std::fabs(end.x - b.pos.x) > 10 || drop > 60)
      continue;
    float want = BoxWant(b, me);
    Plan p;
    p.actor = who;
    p.utility = want - std::fabs(end.x - me.pos.x) / 200 - 3 * Exposure(world, me, end) -
                Peril(world, me, end) - PathPeril(world, me, end, drop);
    p.tactic = b.kind == Thing::MEDKIT ? "medkit-run" : "crate-run";
    p.ends_turn = false;
    p.Walk(end.x);
    Consider(p);
  }
  // Under fire with nothing to do: dig in, or put a girder in the way.
  bool exposed = false;
  for (const Fighter& o : world.fighters)
    if (o.alive && world.Enemies(me, o) && o.pos.Dist(me.pos) < 500 && world.ClearLine(o.pos, me.pos))
      exposed = true;
  if (exposed && Usable(CONSTRUCT)) {
    // Upright beside us, standing on the ground there.
    float x = me.pos.x + (e.pos.x > me.pos.x ? 1 : -1) * (me.w / 2 + kGirderH / 2 + 6);
    Vec at(x, world.GroundBelow(Vec(x, me.pos.y - me.h / 2)) - kGirderW / 2 - 2);
    for (int lift = 0; lift < 3 && !GirderRoom(world, at, kGirderH, kGirderW); lift++)
      at.y -= 8; // over a slope: a little higher
    if (at.y < me.pos.y + me.h && GirderRoom(world, at, kGirderH, kGirderW)) {
      Plan p;
      p.actor = who; p.tool = CONSTRUCT;
      p.utility = 2 + 6 * me.traits[CAUTION] - AmmoCost(CONSTRUCT);
      p.tactic = "girder-cover";
      p.Select(CONSTRUCT).GirderAngle(kPi / 2 + 0.01f).Click(at); // the game floors the angle to its twelve turns
      Consider(p);
    }
  }
  // Out of their sights but under an open sky, weak: a girder roof over our head
  // takes the air attacks, anvils and lobs that come down on us.
  if (!exposed && me.energy < 60 && Usable(CONSTRUCT) && world.ClearLine(me.pos, me.pos - Vec(0, 400))) {
    Vec at = me.pos - Vec(0, me.h / 2 + kGirderH / 2 + 8);
    if (GirderRoom(world, at, kGirderW, kGirderH)) {
      Plan p;
      p.actor = who; p.tool = CONSTRUCT;
      p.utility = 1 + 5 * me.traits[CAUTION] * (1 - me.energy / 60.f) - AmmoCost(CONSTRUCT);
      p.tactic = "girder-roof";
      p.Select(CONSTRUCT).GirderAngle(0).Click(at);
      Consider(p);
    }
  }
  // An enemy down a pit: a girder lid over its head keeps it in, and its shots
  // (lobs, rockets) off those of ours it could see.
  if (Usable(CONSTRUCT)) {
    for (size_t i = 0; i < world.fighters.size(); i++) {
      const Fighter& v = world.fighters[i];
      if (!v.alive || !world.Enemies(me, v))
        continue;
      bool walled = true;
      for (float dir : { -1.f, 1.f }) {
        Vec stop;
        float drop;
        work.Spend(40);
        walled = walled && !Walkable(world, v, v.pos.x + dir * 120, &stop, &drop) && std::fabs(stop.x - v.pos.x) < 80;
      }
      Vec lid = v.pos - Vec(0, v.h / 2 + kGirderH / 2 + 4);
      if (!walled || !GirderRoom(world, lid, kGirderW, kGirderH))
        continue;
      Overlay laid(world.terrain);
      laid.slabs.push_back({ lid - Vec((kGirderW - kGirderH) / 2, 0), lid + Vec((kGirderW - kGirderH) / 2, 0), kGirderH / 2 });
      int shielded = 0;
      for (const Fighter& f : world.fighters) {
        if (!f.alive || world.Enemies(me, f) || !world.ClearLine(v.pos, f.pos))
          continue;
        const Terrain* saved = world.terrain;
        world.terrain = &laid;
        shielded += !world.ClearLine(v.pos, f.pos);
        world.terrain = saved;
      }
      work.Spend(200);
      if (!shielded) // walled in a closed cell already, seeing none of ours: a lid keeps nothing out
        continue;
      Plan p;
      p.actor = who; p.tool = CONSTRUCT; p.victim = int(i);
      p.utility = 1 + 3 * me.traits[CUNNING] + 2 * shielded - AmmoCost(CONSTRUCT);
      p.tactic = "girder-lid";
      p.impact = lid;
      p.Select(CONSTRUCT).GirderAngle(0).Click(lid);
      Consider(p);
    }
  }
  // A pit as deep as we are tall, jolt by jolt, in rock all the way and a floor under
  // it, above the water, and out of the sights we are in: not a shaft deeper each
  // turn, down into a cave or the sea.
  if (exposed && me.energy < 50 && Usable(AIR_HAMMER)) {
    float feet = me.pos.y + me.h / 2, depth = me.h;
    bool rock = feet + depth + 30 < world.water_y - 40;
    for (float y = feet + 4; rock && y < feet + depth + 30; y += 2) // (the feet's own row may be a slope's)
      for (float dx : { -me.w / 4, 0.f, me.w / 4 })
        rock = rock && world.Solid(int(me.pos.x + dx), int(y));
    Vec head = me.pos + Vec(0, depth - me.h / 2);
    // (Not from one a short walk away: it looks down into the pit from its rim.)
    bool hidden = rock;
    for (const Fighter& o : world.fighters)
      if (hidden && o.alive && world.Enemies(me, o) && (world.ClearLine(o.pos, head) || o.pos.Dist(me.pos) < 150))
        hidden = false;
    if (hidden) {
      Plan p;
      p.actor = who; p.tool = AIR_HAMMER;
      // Worth the hurt it hides from, on the scale of a move (Reach's).
      p.utility = std::min(kSetupThreshold - 1, SeenHurt(Exposure(world, me, me.pos), fear)) - AmmoCost(AIR_HAMMER);
      p.tactic = "dig-in";
      p.Select(AIR_HAMMER).Hold(HammerHoldMs(std::ceil(depth / kHammerJoltPx)));
      Consider(p);
    }
  }
  // Rock between us, down below: hammer a shaft into its chamber, drop in on it next time.
  const float shaft = Usable(AIR_HAMMER) ? world.tools[AIR_HAMMER].units * kHammerJoltPx : 0;
  if (!can_see && shaft > 0 && std::fabs(e.pos.x - me.pos.x) < 150 && e.pos.y - me.pos.y > me.h) {
    float feet = me.pos.y + me.h / 2, y = feet + 4;
    while (y < feet + shaft && world.Solid(int(me.pos.x), int(y)))
      y += 2;
    work.Spend(40);
    if (y < feet + shaft && y < world.water_y - 40 && y - feet > 6) { // through, into air above the water
      Plan p;
      p.actor = who; p.tool = AIR_HAMMER; p.victim = goal;
      p.utility = std::min(kSetupThreshold - 1, (0.4f + 0.3f * me.traits[CUNNING] + 0.3f * me.traits[RECKLESSNESS]) *
                                                    kShotWorth * worth) - AmmoCost(AIR_HAMMER);
      p.tactic = "shaft";
      p.Select(AIR_HAMMER).Hold(HammerHoldMs(std::ceil((y - feet) / kHammerJoltPx)));
      Consider(p);
    }
  }
  // A wall between us: torch through it, level or slanting toward it (down as steep as
  // the fall into the hole takes us, up only as steep as a walk climbs), shoot or
  // charge through the hole next time.
  const float dy = e.pos.y - me.pos.y, gap_x = std::fabs(e.pos.x - me.pos.x);
  const float slant = std::fabs(dy) < 80 ? 0.f : std::atan2(dy, gap_x);
  if (!can_see && Usable(BLOWTORCH) && gap_x < 600 && slant < 0.8f && slant > -0.35f) {
    bool right = e.pos.x > me.pos.x;
    Plan p;
    p.actor = who; p.tool = BLOWTORCH; p.victim = goal;
    // The torch digs as its bearer walks: lit, walked on through the wall, put out; then think again.
    float gap = gap_x;
    float through = std::min(gap - (me.w + e.w) / 2 - 4, 200.f);
    if (through < 20)
      return;
    // Worth the shot it opens for next turn, the more of the way it digs (surer to the
    // cunning, dearer to the hothead who charges through), on the scale of a move (Reach's).
    p.utility = std::min(kSetupThreshold - 1, (0.4f + 0.3f * me.traits[CUNNING] + 0.3f * me.traits[RECKLESSNESS]) *
                                                  kShotWorth * worth * std::min(1.f, 0.4f + through / gap)) - AmmoCost(BLOWTORCH);
    p.tactic = "tunnel";
    p.ends_turn = false;
    const ToolSpec& torch = world.tools[BLOWTORCH];
    const float aim = std::max(-torch.max_angle, std::min(-torch.min_angle, slant > 0 ? slant : TorchLevelAim(me, torch.range) + slant));
    p.Select(BLOWTORCH).Face(right).Aim(aim).Fire(0).Walk(me.pos.x + (right ? through : -through)).Fire(0);
    Consider(p);
  }
}

// ---------------------------------------------------------------------------

float Planner::Gauss(float sigma)
{
  float u1 = std::max(1e-6f, roll()), u2 = roll();
  return sigma * std::sqrt(-2 * std::log(u1)) * std::cos(2 * kPi * u2);
}

// A plan whose blow is a ballistic shot (the hand shakes, the landing is predicted).
static bool Lobbed(const Plan& p)
{
  return p.tactic == "ballistic" || p.tactic == "pressure" || p.tactic == "step-shot" || p.tactic.compare(0, 6, "grave:") == 0;
}

// A harmless shot to dig at their cover: any tool's that lands near enough will
// do, so the character's liking and the match's boredom pick which (a confined
// map's turns are mostly these: always the same rocket otherwise).
void Planner::PickPressure()
{
  const float reach = kPressureReach * std::max(0.f, 0.5f + dare);
  float best_score = 0;
  for (const auto& tp : pressures) {
    if (tp.second.Empty() || tp.first >= reach)
      continue;
    const Plan& p = tp.second;
    if (capped[p.tool])
      continue;
    const float fresh = Novelty(p.actor, p.tool); // twice: a stale rocket's precision must not win it back
    float score = fresh * fresh * Taste(p.actor, p.tool) / (1 + (tp.first + 10 * AmmoCost(p.tool)) / kPressureReach);
    if (score > best_score) {
      best_score = score;
      pressure = p;
      pressure_distance = tp.first;
    }
  }
}

static bool Moves(const Plan& p);

Plan Planner::Choose()
{
  PickPressure();
  if (!reposition.Empty() && reposition.utility >= kTemperDesire)
    return reposition;
  // No blow worth it: a move that leads to one first (a tunnel, a shaft, a vantage, a
  // walk: Setups and Reach), then a harmless shot near an enemy that digs at its
  // cover, to the bold (the timid would rather move: the ladder below).
  // A feeble blow (a scratch and no kill) counts as none here: the move, the dig;
  // but not after two of its own turns in a row that hurt no enemy (then it strikes).
  int idle = 0;
  const std::vector<TurnRecord>& past = memory.Turns();
  for (size_t k = past.size(); k-- > 0 && idle < kMaxQuietTurns;) {
    if (!(past[k].actor == world.fighters[actor].who))
      continue;
    if (past[k].damage_to_enemies > 0)
      break;
    idle++;
  }
  bool feeble = best.empty() || best.front().utility <= 0 ||
                (best.front().utility < kSetupThreshold && best.front().kills == 0 && IsAttack(best.front().tool) &&
                 idle < kMaxQuietTurns);
  if (feeble)
    for (const Plan& p : best)
      if (!IsAttack(p.tool) && Moves(p) && p.utility > -kSetupThreshold)
        return p;
  if (feeble && !pressure.Empty() && pressure_distance < kPressureReach * std::max(0.f, 0.5f + dare))
    return pressure;
  if (best.empty() || best.front().utility <= 0) {
    skip_why = best.empty() ? "nothing planned"
                            : "best " + best.front().tactic + " at " + std::to_string(int(best.front().utility));
    if (!pressure.Empty())
      skip_why += ", pressure " + std::to_string(int(pressure_distance)) + " px off";
    if (!reach_note.empty())
      skip_why += ", " + reach_note;
    return Fallback();
  }
  // A blunder: one of the next best (still a sensible plan).
  size_t pick = 0;
  if (best.size() > 1 && roll() < skill.blunder)
    pick = 1 + size_t(roll() * std::min<size_t>(best.size() - 1, 3));
  Plan chosen = pick ? best[pick] : Personal();
  if (chosen.utility <= 0)
    chosen = best.front();
  // A tool spent for the match came in for its kill: another tool that makes the
  // same kills does it instead (the character's favourite of them).
  if (chosen.tool >= 0 && chosen.tool < TOOL_COUNT && capped[chosen.tool] && chosen.kills > 0) {
    const Plan* other = nullptr;
    for (const Plan& p : tool_best)
      if (!p.Empty() && p.tool >= 0 && !capped[p.tool] && p.kills >= chosen.kills && p.utility > 0 &&
          p.self_harm <= std::max(10, chosen.self_harm) &&
          (!other || p.utility * Taste(p.actor, p.tool) > other->utility * Taste(other->actor, other->tool)))
        other = &p;
    if (other)
      chosen = *other;
  }
  // The hand's shake: a miss is fine, a shake that would blow us up (or lose the
  // shot with us by it) is a hand that would have held still: shaken again.
  Plan plan;
  for (int tries = 0; tries < 4; tries++) {
    plan = chosen;
    for (Step& s : plan.steps) {
      if (s.kind == Step::AIM && Lobbed(plan))
        s.a += Gauss(skill.aim_noise);
      if (s.kind == Step::AIM && plan.tactic == "hitscan")
        s.a += Gauss(skill.aim_noise * 0.5f);
      if (s.kind == Step::AIM && plan.tactic == "flame") // the flames' arc, misjudged as a lob's
        s.a += Gauss(skill.aim_noise);
      if (s.kind == Step::FIRE && s.a > 0)
        s.a = std::min(world.tools[plan.tool].max_strength, s.a * (1 + Gauss(skill.power_noise)));
      // What falls from the sky lands where the hand clicked: a shaky one, off its mark.
      if (s.kind == Step::CLICK && (plan.tool == AIR_ATTACK || plan.tool == ANVIL))
        s.p.x += Gauss(skill.aim_noise * kClickShake * (plan.tool == AIR_ATTACK ? kStrikeSpread : 1.f));
      if (s.kind == Step::CLICK && plan.tool == AUTO_BAZOOKA) // the homing rocket's mark, as shaky
        s.p = s.p + Vec(Gauss(skill.aim_noise * kClickShake), Gauss(skill.aim_noise * kClickShake));
    }
    if (plan.tool >= 0) {
      const ToolSpec& spec = world.tools[plan.tool];
      for (Step& s : plan.steps)
        if (s.kind == Step::AIM)
          s.a = std::min(-spec.min_angle, std::max(-spec.max_angle, s.a));
    }
    // Where the shaken shot is expected to land (the logs check it against the engine).
    BallisticShot shot;
    if (!Lobbed(plan) || !ShotOf(plan, &shot))
      break;
    Work scratch;
    World there; // from where it will stand (a step first)
    const World* from = &world;
    if (!plan.steps.empty() && plan.steps.front().kind == Step::WALK_TO) {
      there = world;
      const Fighter& me = world.fighters[plan.actor];
      StandAt(world, plan.steps.front().a, me.pos.y, me.h, &there.fighters[plan.actor].pos);
      from = &there;
    }
    const World& world = *from;
    Plan shaken = ScoreShot(world, *this, scratch, plan.actor, plan.tool, shot);
    // Its fragments too, from where the shaken shot comes to rest.
    const ToolSpec& spec = world.tools[plan.tool];
    if (!shaken.Empty() && spec.split.count > 0 && spec.split.depth > 0) {
      int worst = 0;
      std::vector<float> frags = Fragments(world, spec, shaken.impact, shaken.corner,
                                           shot.fuse > 0 ? float(shot.fuse) : spec.timeout, scratch, plan.actor, &worst);
      Plan split = ScoreShot(world, *this, scratch, plan.actor, plan.tool, shot, &frags);
      if (!split.Empty())
        shaken = split;
      if (worst >= world.fighters[plan.actor].energy)
        shaken.self_harm = world.fighters[plan.actor].energy;
    }
    plan.impact = shaken.Empty() ? Vec(-1, -1) : shaken.impact;
    if (shaken.self_harm < std::max(20, chosen.self_harm + 20)) // a hit or a plain miss
      break;
    if (tries == 3)
      plan = chosen; // held still
  }
  Retreat(plan);
  Plan handover = Handover(plan);
  return handover.Empty() ? plan : handover;
}

// A player's own choice: among the blows nearly as good as the best (each tool's
// best, none that hurts us more), the one the character likes, picked as a person
// would, not by the last point: its taste and the tool's freshness weigh against
// the worth given up. How near counts as "nearly" is the skill's (the strong keep
// close to the best); how much liking sways it, the temper's (drama and
// recklessness let it, caution holds it back).
Plan Planner::Personal()
{
  const Plan& top = best.front();
  const Traits& tr = world.fighters[top.actor].traits;
  // Early in a match the pick is more the character's mood than the sums (a wider
  // band, a looser hand): its favourites show often, not always first.
  const float settled = std::min(1.f, match_shots / kPriorShots);
  float temper = std::min(1.f, std::max(0.15f, 0.3f + 0.5f * (tr[DRAMA] + tr[RECKLESSNESS] - tr[CAUTION])));
  // (The strong keep most of their reckoning: a third of the loosening.)
  const float loose = (1 - settled) * (skill.band >= 0.6f ? 0.33f : 1.f);
  temper = std::max(temper, 0.6f * loose);
  const float band = skill.band * (1 - 0.4f * loose), sums = 2 - loose;
  std::vector<const Plan*> fair(1, &top);
  for (const Plan& p : tool_best)
    if (!p.Empty() && p.tool != top.tool && p.utility > 0 && p.utility >= band * top.utility &&
        p.self_harm <= std::max(10, top.self_harm) &&
        (p.kills >= top.kills || p.utility >= 0.85f * top.utility)) // never a sure kill given up (a marginal one may be)
      fair.push_back(&p);
  // A character with a strong taste keeps the plain tools nobody favours for when nothing else will do.
  float keen = 0;
  for (const ToolStyle& st : kToolStyles)
    if (Usable(st.tool))
      keen = std::max(keen, Taste(top.actor, st.tool));
  std::vector<float> weight;
  float sum = 0;
  for (const Plan* p : fair) {
    float like = std::log(Taste(p->actor, p->tool) * Novelty(p->actor, p->tool)) + sums * (p->utility / top.utility - 1);
    if (keen > 1.3f && Plain(p->tool))
      like += std::log(0.8f);
    weight.push_back(std::exp(like / temper));
    sum += weight.back();
  }
  float r = roll() * sum;
  for (size_t i = 0; i < fair.size(); i++)
    if ((r -= weight[i]) <= 0)
      return *fair[i];
  return top;
}

// No blow worth playing, and still never a pass (a player always does something
// with a turn). Down one ladder, the first rung that has a plan: a move (toward
// the enemies or higher ground, out of a pit with a tool: what Reach and Setups
// found), a shot near an enemy wherever it lands (it digs, it pushes, it opens
// the ground), any other plan that changes the board (a girder), and last a show:
// a word and a hop.
static bool Moves(const Plan& p)
{
  Vec goal;
  return MoveGoal(p, &goal) || p.tool == TELEPORTATION || p.tool == AIR_HAMMER;
}

Plan Planner::Fallback() const
{
  for (const Plan& p : best)
    if (!IsAttack(p.tool) && Moves(p))
      return p;
  if (!pressure.Empty())
    return pressure;
  Plan shot = Speculate();
  if (!shot.Empty())
    return shot;
  for (const Plan& p : best)
    if (p.tool != SKIP_TURN)
      return p;
  return Show();
}

// A shot that hurts none of ours, landing as near an enemy as a quick sweep finds
// (it opens the ground on the way, it may push), with the lob the character likes.
Plan Planner::Speculate(bool desperate) const
{
  const Fighter& me = world.fighters[actor];
  Plan found;
  float nearest = 1e9f;
  Work scratch;
  // (Not a tool spent for the match, while another will do: the share is the match's.)
  bool fresh_one = false;
  for (Tool t : { BAZOOKA, GRENADE, CLUZOOKA, CLUSTER_BOMB, RIOT_BOMB, BOUNCE_BALL, DISCO_GRENADE, FOOTBOMB })
    fresh_one = fresh_one || (Usable(t) && !capped[t]);
  for (Tool t : { BAZOOKA, GRENADE, CLUZOOKA, CLUSTER_BOMB, RIOT_BOMB, BOUNCE_BALL, DISCO_GRENADE, FOOTBOMB }) {
    if (!Usable(t) || (fresh_one && capped[t]))
      continue;
    // Nearness, as the character likes the tool, and dearer the scarcer it is.
    const float fresh = Novelty(actor, t), stale = 1 / (fresh * fresh * Taste(actor, t)), price = 10 * AmmoCost(t);
    const ToolSpec& spec = world.tools[t];
    for (int a : SpreadOrder(7))
      for (int k = 1; k <= 3; k++)
        for (bool right : { true, false }) {
          float angle = -spec.max_angle + (spec.max_angle - spec.min_angle) * (a + 0.5f) / 7;
          float strength = spec.max_strength > 0 ? spec.max_strength * k / 3 : 10.f;
          Plan p = ScoreShot(world, *this, scratch, actor, t, { right, angle, strength, -1 });
          if (p.Empty() || (!desperate && p.utility + AmmoCost(t) < 0)) // ours hurt (desperate: the least)
            continue;
          const float hurt = desperate ? 30.f * p.self_harm : 0.f;
          for (const Fighter& e : world.fighters)
            if (e.alive && world.Enemies(me, e) && (e.pos.Dist(p.impact) + price + hurt) * stale < nearest) {
              nearest = (e.pos.Dist(p.impact) + price + hurt) * stale;
              found = p;
              found.tactic = "speculative";
              found.victim = int(&e - &world.fighters[0]);
            }
        }
  }
  // Every lob spent for the match: a fresh tool's miss, however far, rather than the same again.
  if (!desperate && !found.Empty() && capped[found.tool]) {
    const Plan* other = nullptr;
    for (const auto& tp : pressures)
      if (!tp.second.Empty() && !capped[tp.second.tool] && (!other || tp.first < pressures[other->tool].first))
        other = &tp.second;
    if (other)
      return *other;
    // None: a fresh gun's volley at the nearest of them, into whatever is between (it chips at it).
    int foe = found.victim;
    const Fighter& e = world.fighters[foe >= 0 ? foe : actor];
    bool right = e.pos.x >= me.pos.x;
    Vec hand = me.Hand(me.pos, right);
    float wa = std::atan2(e.pos.y - hand.y, e.pos.x - hand.x), angle = right ? wa : kPi - wa;
    if (angle > kPi) angle -= 2 * kPi;
    float liked = 0;
    Tool gun = NO_TOOL;
    const Vec clear = hand + Vec(std::cos(wa), std::sin(wa)) * 40; // (not into a wall at the muzzle: its chips fly back)
    for (Tool t : { GUN, SHOTGUN, SUBMACHINE_GUN, SNIPE_RIFLE, RAIL_GUN })
      if (foe >= 0 && world.ClearLine(hand, clear) && Usable(t) && !capped[t] && -angle >= world.tools[t].min_angle && -angle <= world.tools[t].max_angle &&
          Taste(actor, t) * Novelty(actor, t) > liked) {
        liked = Taste(actor, t) * Novelty(actor, t);
        gun = t;
      }
    if (gun != NO_TOOL) {
      Plan p;
      p.actor = actor; p.tool = gun; p.victim = foe;
      p.tactic = "speculative";
      Volley(p, world.tools[gun], gun, right, angle);
      return p;
    }
  }
  // The last word with nothing in reach (every lob lost off the map): one fired
  // up and towards the foe all the same, rather than a turn that waits out its clock.
  if (desperate && found.Empty()) {
    int foe = targets.focus >= 0 ? targets.focus : targets.nemesis;
    bool right = foe < 0 || world.fighters[foe].pos.x >= me.pos.x;
    for (Tool t : { BAZOOKA, GRENADE, CLUZOOKA, CLUSTER_BOMB, RIOT_BOMB, BOUNCE_BALL, DISCO_GRENADE, FOOTBOMB })
      if (Usable(t)) {
        const ToolSpec& spec = world.tools[t];
        found.actor = actor;
        found.tool = t;
        found.victim = foe;
        found.tactic = "speculative";
        found.Shoot(t, right, std::max(-spec.max_angle, -0.8f), spec.max_strength > 0 ? spec.max_strength * 0.6f : 10.f);
        break;
      }
  }
  return found;
}

Plan Planner::Show() const
{
  const Fighter& me = world.fighters[actor];
  int goal = targets.nemesis >= 0 ? targets.nemesis : targets.focus;
  Plan p;
  p.actor = actor;
  p.victim = goal;
  p.tactic = "show";
  p.ends_turn = false; // from where it lands, think again
  p.Bark(LineIndex(kReplanLines[int(roll() * kReplanLineCount)]));
  // The jump that lands safest, nearest the goal and highest (the engine's own, unhurt).
  Work scratch;
  static const Step::Kind kJumps[3] = { Step::JUMP, Step::HIGH_JUMP, Step::BACK_JUMP };
  float best_score = -1e9f;
  int jump = -1;
  bool jump_right = true;
  for (int j = 0; j < 3; j++)
    for (bool right : { true, false }) {
      const World::JumpSpec& js = world.jumps[j];
      Flight f = Knock(world, actor, me.pos, LaunchSpeed(WorldAngle(right, js.angle), js.strength), scratch,
                       world.fighter_body.gravity_factor);
      if (f.end != Flight::GROUND || f.impact_speed > world.safe_fall - 3 || f.pos.y > world.water_y - 40 ||
          f.pos.Dist(me.pos) < 20) // a hop that lands where it took off changes nothing
        continue;
      float score = me.pos.y - f.pos.y - Peril(world, me, f.pos) * 10 -
                    (goal >= 0 ? f.pos.Dist(world.fighters[goal].pos) - me.pos.Dist(world.fighters[goal].pos) : 0.f);
      if (score > best_score)
        best_score = score, jump = j, jump_right = right;
    }
  bool right = goal >= 0 ? world.fighters[goal].pos.x > me.pos.x : true;
  p.Face(right);
  if (jump >= 0)
    p.Face(jump_right).Jump(kJumps[jump]);
  else if (Usable(BLOWTORCH)) { // nowhere to hop to: burn a way toward them
    p.tool = BLOWTORCH;
    p.Select(BLOWTORCH).Aim(TorchLevelAim(me, world.tools[BLOWTORCH].range)).Fire(0).Walk(me.pos.x + (right ? 60 : -60)).Fire(0);
  } else if (Usable(AIR_HAMMER)) { // or dig down out of it
    p.tool = AIR_HAMMER;
    p.Select(AIR_HAMMER).Hold(HammerHoldMs(3));
  }
  return p;
}

// When the mode lets us switch fighters at any time, a player gets the one
// standing most exposed out of the way first (the active one, or a teammate
// switched to), then plays the blow with its fighter: the walk leaves the turn
// going, Begin() thinks again from there and that fighter is switched to free.
Plan Planner::Handover(const Plan& next) const
{
  if (!world.switch_mid_turn || settled || next.actor < 0 || next.Empty() || !next.ends_turn)
    return Plan(); // once a turn, at its start
  const float ms = std::min(kHandoverMs, world.time_left_ms - kHandoverReserveMs);
  if (ms <= 0)
    return Plan();
  const Fighter& shooter = world.fighters[next.actor];
  float gain = kHandoverGain;
  Plan p;
  for (size_t k = 0; k < world.fighters.size(); k++) {
    const Fighter& f = world.fighters[k];
    if (!f.alive || int(k) == next.actor || f.who.team != shooter.who.team ||
        std::find(world.played.begin(), world.played.end(), int(k)) != world.played.end())
      continue;
    const Traits& tr = f.traits;
    auto cost = [&](Vec at, float drop, float travel) {
      return travel / 60 + (3 + 4 * tr[CAUTION] + 3 * tr[COWARDICE]) * Exposure(world, f, at) + Peril(world, f, at) +
             (travel > 0 ? PathPeril(world, f, at, drop) : 0.f);
    };
    const float stay = cost(f.pos, 0, 0);
    if (stay < gain)
      continue; // nothing to gain this much on
    const float reach = world.WalkReach(ms - (int(k) == actor ? 0 : kSwitchMs));
    for (float d = 20; d <= reach; d += 20)
      for (float dir : { -1.f, 1.f }) {
        Vec end;
        float drop = 0;
        Walkable(world, f, f.pos.x + dir * d, &end, &drop);
        if (std::fabs(end.x - f.pos.x) < 10 || end.y > world.water_y - 40 || end.Dist(shooter.pos) < 40)
          continue;
        if (next.impact.x >= 0 && next.tool >= 0 && end.Dist(next.impact) < 1.5f * world.tools[next.tool].blast.range + 40)
          continue; // not into the blow it makes way for
        float g = stay - cost(end, drop, std::fabs(end.x - f.pos.x));
        if (g > gain) {
          gain = g;
          p = Plan();
          p.actor = int(k);
          p.Walk(end.x);
        }
      }
  }
  if (p.Empty())
    return p;
  p.tactic = "handover";
  p.utility = gain;
  p.ends_turn = false;
  p.then = std::make_shared<const Plan>(next); // who it makes way for
  return p;
}

// ---------------------------------------------------------------------------
// After a timed blow (a fuse, a delayed strike), the turn's last seconds (the
// mode's move time after a shot) go to a better place: out of the blast (its
// push and the fall after it counted, as Explode has them), out of the
// enemies' sights, off edges and slopes, by a crate on the way, with a line
// for the next shot. Cowards run farther, hotheads stay to watch.

void Planner::Retreat(Plan& plan)
{
  retreat = Vec(-1, -1);
  retreat_gain = 0;
  if (plan.tool < 0 || plan.actor < 0)
    return;
  const ToolSpec& spec = world.tools[plan.tool];
  // (After any blow, now and then, a coward ducks away all the same.)
  bool timed = spec.timeout > 0 || plan.tool == AIR_ATTACK ||
               (plan.actor >= 0 && roll() < world.fighters[plan.actor].traits[COWARDICE] - 0.3f);
  bool fired = false;
  Vec center = plan.impact;
  for (const Step& s : plan.steps) {
    if (s.kind == Step::FIRE || s.kind == Step::CLICK) fired = true;
    else if (fired && (s.kind == Step::WALK_TO || s.kind == Step::JUMP)) return; // it has its own way out
    if (s.kind == Step::STEER) return; // the keys pilot the supertux to the end
    if (s.kind == Step::CLICK && plan.tool == AIR_ATTACK) center = s.p;
  }
  if (!timed || !fired || !plan.ends_turn)
    return;
  const Fighter& me = world.fighters[plan.actor];
  const Traits& tr = me.traits;
  World there = world; // the same world with us standing elsewhere
  Fighter& moved = there.fighters[plan.actor];
  Work scratch;
  const bool known = center.x >= 0;
  auto cost = [&](Vec s, float drop, float travel) {
    moved.pos = s;
    float c = travel / 60;
    if (known) {
      // A fused blow rolls where small errors put it: the worst of it and a
      // little either way. And never across where it lands (it would be kicked).
      float worst = 0;
      for (float dx : { 0.f, -40.f, 40.f }) {
        Outcome o = Explode(there, center + Vec(dx, 0), spec.blast, scratch);
        const Harm& h = o.harm[plan.actor];
        worst = std::max(worst, h.damage + (h.killed ? 200.f : 0.f));
      }
      c += worst;
      if (travel > 0 && (center.x - me.pos.x) * (center.x - s.x) < 0 && std::fabs(center.y - s.y) < 60)
        c += 100;
      float d = std::min(400.f, s.Dist(center));
      c -= tr[COWARDICE] * d / 40;                                                        // runs farther
      c += 0.5f * (tr[AGGRESSION] + tr[RECKLESSNESS]) * std::max(0.f, d - 200) / 40;    // stays to watch
    }
    c += (3 + 4 * tr[CAUTION] + 3 * tr[COWARDICE]) * Exposure(world, me, s);
    c += Peril(world, me, s) + PathPeril(world, me, s, drop);
    if (s.x < 40 || s.x > world.width - 40) c += 20;                                   // the map's edge
    float lo = std::min(me.pos.x, s.x) - 15, hi = std::max(me.pos.x, s.x) + 15;
    for (const Thing& t : world.things)
      if ((t.kind == Thing::MEDKIT || t.kind == Thing::WEAPON_CRATE) && t.pos.x > lo && t.pos.x < hi &&
          std::fabs(t.pos.y - s.y) < 40)
        c -= t.kind == Thing::MEDKIT ? 6 + 10 * std::max(0.f, 1 - float(me.energy) / world.start_energy) : 6;
    if (plan.victim >= 0 && world.fighters[plan.victim].alive &&
        world.ClearLine(s + Vec(0, -8), world.fighters[plan.victim].pos))
      c -= 2;                                                                            // a line for the next shot
    return c;
  };
  const float stay = cost(me.pos, 0, 0);
  float best = stay - 1; // moving has to be worth it
  Vec to(-1, -1);
  int jump = -1; bool jump_right = true;
  // On foot: as far as the move time goes.
  const float reach = world.WalkReach(world.after_fire_ms);
  for (float d = 20; d <= reach; d += 20)
    for (float dir : { -1.f, 1.f }) {
      Vec end;
      float drop = 0;
      Walkable(world, me, me.pos.x + dir * d, &end, &drop); // as far as it gets
      if (std::fabs(end.x - me.pos.x) < 10 || end.y > world.water_y - 40)
        continue;
      float c = cost(end, drop, std::fabs(end.x - me.pos.x));
      if (c < best) best = c, to = end, jump = -1;
    }
  // A jump from where it stands (the engine's own, unhurt), any low gravity gone
  // with the weapon taken.
  float gravity = plan.tool == LOWGRAV ? 0 : world.fighter_body.gravity_factor;
  static const Step::Kind kJumps[3] = { Step::JUMP, Step::HIGH_JUMP, Step::BACK_JUMP };
  for (int j = 0; j < 3; j++)
    for (bool right : { true, false }) {
      const World::JumpSpec& js = world.jumps[j];
      Flight f = Knock(world, plan.actor, me.pos, LaunchSpeed(WorldAngle(right, js.angle), js.strength), scratch, gravity);
      if (f.end != Flight::GROUND || f.impact_speed > world.safe_fall - 3 || f.pos.y > world.water_y - 40 ||
          f.time * 1000 > world.after_fire_ms)
        continue;
      float c = cost(f.pos, 0, f.pos.Dist(me.pos)) + 1; // a jump is less sure than a walk
      if (c < best) best = c, to = f.pos, jump = j, jump_right = right;
    }
  if (to.x < 0)
    return;
  if (jump >= 0)
    plan.Face(jump_right).Jump(kJumps[jump]);
  else
    plan.Walk(to.x);
  retreat = to;
  retreat_gain = stay - best;
}

} // namespace ai
