/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * The AI in the game (see ai_brain.h).
 *****************************************************************************/

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <iostream>
#include <WARMUX_action.h>
#include <WARMUX_random.h>
#include "ai/ai_brain.h"
#include "ai/ai_command.h"
#include "ai/ai_engine.h"
#include "character/character.h"
#include "game/game.h"
#include "game/game_time.h"
#include "include/action_handler.h"
#include "interface/game_msg.h"
#include "replay/replay.h"
#include "team/macro.h"
#include "team/team.h"
#include "weapon/weapon.h"
#include "weapon/weapons_list.h"

// Work units (simulation steps of the shot solver) thought per game step: about
// a millisecond on a phone. The same on every device, so the same game gives
// the same decisions.
static const long kSlice = 2500;
static const uint kMaxThinkMs = 6000;   // game time a turn may be thought about
static const int kMaxStalls = 2;        // moves that got nowhere before the turn gives up moving
static const int kMaxMoves = 12;        // plans per turn, against loops (the turn's time bounds the moves)
static const int kMaxReplans = 2;       // plans cut short and made again, per turn
static const uint kStuckMs = 3000;      // a last shot that has not gone off by then: another
static const uint kHungMs = 20000;      // a plan's commands still going, nothing fired: dropped
static const int kMaxTries = 4;         // last shots per turn
static const int kVowCooldown = 5;      // turns between two vows of one character

static double think_ms = 0; // the turn's search, in real time (WARMUX_AI_TRACE)

static int Key(ai::Who w) { return w.team * 16 + w.index; }

static bool Replaying() { return Replay::GetConstInstance()->IsPlaying(); }

// ---------------------------------------------------------------------------
// AIMind

AIMind& AIMind::Get()
{
  static AIMind mind;
  return mind;
}

float AIMind::Roll()
{
  // xorshift32: the AI's own local numbers, apart from the ones the display
  // draws (particles), so a game replays the same AI whatever the screen.
  uint32_t& s = Get().seed;
  s ^= s << 13; s ^= s >> 17; s ^= s << 5;
  return float(s >> 8) / float(1 << 24);
}

void AIMind::Fired(const Character& who, int weapon_type, int hand_x, int hand_y)
{
  int dx = hand_x - who.GetX();
  if (who.GetDirection() != DIRECTION_RIGHT)
    dx = who.GetWidth() - dx;
  ai::HandSample s{ who.GetAbsFiringAngle().tofloat(), ai::Vec(float(dx), float(hand_y - who.GetY())) };
  std::vector<ai::HandSample>& seen = hands[weapon_type];
  auto k = std::lower_bound(seen.begin(), seen.end(), s,
                            [](const ai::HandSample& a, const ai::HandSample& b) { return a.angle < b.angle; });
  if (k != seen.end() && std::fabs(k->angle - s.angle) < 0.01f)
    *k = s;
  else if (seen.size() < 64)
    seen.insert(k, s);
}

void AIMind::GameStarted()
{
  std::vector<int> groups;
  std::vector<std::string> players;
  FOR_EACH_TEAM(t) {
    groups.push_back(int((*t)->GetGroup()));
    players.push_back((*t)->GetPlayerName());
  }
  memory.Reset(groups, players);
  director.Reset();
  hands.clear();
  seed = RandomLocal().IsUnrandom() ? 0x5eed41u : RandomLocal().GetUint(1, 0x7fffffff);
  // WARMUX_AI_GAG=<id>,<id>... (native, for demos): those gags whenever they can happen.
  if (const char* gag = getenv("WARMUX_AI_GAG"))
    director.Force(gag);
  vowed.assign(256, Vowed());
  kept_vower = paid_digger = ai::Who();
  react = false;
}

void AIMind::TurnStarted(const Team& team)
{
  memory.StartTurn(memory.Turn() < 0 ? int(memory.Turns().size()) : memory.Turn() + 1,
                   ai::WhoIs(team.ActiveCharacter()));
  react = true;
  if (expected.x >= 0) { // the shot never went off (left the map, drowned)
    std::cout << "ai-calib: " << expected_what << " predicted " << int(expected.x) << "," << int(expected.y)
              << " actual none" << std::endl;
    expected = ai::Vec(-1, -1);
  }
  if (const ai::TurnRecord* r = memory.LastTurn()) {
    std::cout << "ai-result: turn " << r->turn << " dealt " << r->damage_to_enemies << " to enemies, "
              << r->damage_to_friends << " to friends, " << r->damage_to_self << " to self, kills " << r->kills
              << ", fired " << r->fired;
    const Character* c = ai::FindCharacter(r->actor); // where it ended up: a turn that went nowhere shows
    if (c && !c->IsDead())
      std::cout << ", ended at " << c->GetCenterX() << "," << c->GetCenterY();
    std::cout << std::endl;
  }
}

void AIMind::Hurt(const Character& victim, const Character* dealer, int amount, bool fatal)
{
  if (memory.Turn() < 0) // before the first turn: characters settling on the map
    return;
  if (!dealer)
    dealer = &ActiveCharacter(); // the turn's player set it in motion (a push, the water)
  memory.RecordHurt(ai::WhoIs(victim), ai::WhoIs(*dealer), amount, fatal);
  if (!fatal)
    return;
  // A vow on the fallen (or its team) by one of the killer's side comes true.
  ai::Who fallen = ai::WhoIs(victim), killer = ai::WhoIs(*dealer);
  if (!memory.Allies(killer.team, fallen.team))
    FOR_EACH_TEAM(t)
      if ((*t)->IsLocalAI() && memory.Allies(int(t - GetTeamsList().playing_list.begin()), killer.team))
        for (Character& c : **t) {
          Vowed& v = vowed[Key(ai::WhoIs(c))];
          if (!c.IsDead() && v.turn >= 0 && (v.on == fallen || v.team == fallen.team)) {
            kept_vower = ai::WhoIs(c);
            kept_victim = victim.GetName();
            v = Vowed();
          }
        }
  for (size_t i = 0; i < graves.size(); i++)
    if (graves[i].victim == ai::WhoIs(victim) && memory.Turn() - graves[i].turn <= 3) {
      paid_digger = graves[i].digger;
      paid_victim = victim.GetName();
      graves.erase(graves.begin() + i);
      return;
    }
}

void AIMind::Exploded(int x, int y, const char* lost)
{
  if (expected.x < 0)
    return;
  std::cout << "ai-calib: " << expected_what << " predicted " << int(expected.x) << "," << int(expected.y)
            << " actual " << (lost ? lost : "") << (lost ? " " : "") << x << "," << y << " error " << int(std::hypot(x - expected.x, y - expected.y)) << std::endl;
  expected = ai::Vec(-1, -1);
}

void AIMind::Used(int weapon_type)
{
  uses++;
  if (ai::IsAttack(ai::Tool(weapon_type)))
    memory.UsedTool(ai::WhoIs(ActiveCharacter()), weapon_type);
}

void AIMind::Refresh()
{
  if (!react)
    return;
  react = false;
  if (!Replaying())
    React();
}

void AIMind::React()
{
  // A grave plan paid off: its digger says so (if still standing).
  if (paid_digger.Valid()) {
    ai::Who who = paid_digger;
    paid_digger = ai::Who();
    const Character* c = ai::FindCharacter(who);
    if (c && !c->IsDead()) {
      std::cout << "ai-grave-paid: " << c->GetName() << " over " << paid_victim << std::endl;
      Say(*c, ai::LineIndex(ai::kGravePayoffLines[int(Roll() * ai::kGravePayoffLineCount)]), paid_victim);
      return;
    }
  }
  // A vow came true: its vower says so (if still standing).
  if (kept_vower.Valid()) {
    const ai::Who vower = kept_vower;
    const Character* c = ai::FindCharacter(vower);
    kept_vower = ai::Who();
    if (c && !c->IsDead()) {
      std::cout << "ai-vow-kept: " << c->GetName() << " over " << kept_victim << std::endl;
      director.Mute("revenge-served", memory.Turn(), Key(vower));
      Say(*c, ai::LineIndex(ai::kVowKeptLines[int(Roll() * ai::kVowKeptLineCount)]), kept_victim);
      return;
    }
  }
  // At most one character reacts to a turn: a vow first, else a gag.
  FOR_EACH_TEAM(t) {
    if (!(*t)->IsLocalAI())
      continue;
    ai::World world;
    ai::Capture(world, **t);
    world.turn = memory.Turn();
    for (size_t i = 0; i < world.fighters.size(); i++)
      if (world.fighters[i].who.team == int(t - GetTeamsList().playing_list.begin()) && Vow(world, int(i)))
        return;
    for (size_t i = 0; i < world.fighters.size(); i++) {
      const ai::Fighter& f = world.fighters[i];
      if (!f.alive || f.who.team != int(t - GetTeamsList().playing_list.begin()))
        continue;
      ai::Situation s = ai::Observe(world, memory, int(i));
      ai::Director::Choice c = director.Pick(s, ai::ON_EVENT, Roll, Key(f.who));
      if (!c.gag)
        continue;
      director.Fired(*c.gag, memory.Turn(), Key(f.who));
      std::cout << "ai-gag: " << c.gag->id << " by " << f.name << std::endl;
      Say(*ai::FindCharacter(f.who), c.line, c.subject);
      return;
    }
  }
}

// Hurt by an enemy in the last turn, and the grudge is hot: swear revenge,
// on the character, else its team, else the player behind it.
bool AIMind::Vow(const ai::World& world, int i)
{
  const ai::Fighter& me = world.fighters[i];
  const ai::TurnRecord* last = memory.LastTurn();
  if (!me.alive || !last || memory.Turn() - vowed[Key(me.who)].turn < kVowCooldown)
    return false;
  int hurt = 0;
  for (const ai::Hurt& h : memory.Ledger())
    if (h.turn == last->turn && !memory.Allies(h.dealer.team, me.who.team) &&
        (h.victim == me.who || (h.fatal && memory.Allies(h.victim.team, me.who.team))))
      hurt += h.amount;
  if (hurt < 20)
    return false;
  ai::Targets t = ai::Assess(world, memory, i);
  if (t.grudge < 35 || Roll() >= 0.25f + 0.6f * me.traits[ai::GRUDGE])
    return false;
  int line;
  std::string subject;
  if (t.nemesis >= 0) {
    line = ai::LineIndex(ai::kVowLines[int(Roll() * 3)]);
    subject = world.fighters[t.nemesis].name;
  } else if (t.nemesis_team >= 0) {
    line = ai::LineIndex(ai::kVowLines[3]);
    subject = world.teams[t.nemesis_team].name;
  } else if (!t.nemesis_player.empty()) {
    line = ai::LineIndex(ai::kVowLines[4]);
    subject = t.nemesis_player;
  } else {
    return false;
  }
  Vowed& v = vowed[Key(me.who)];
  v.turn = memory.Turn();
  v.on = t.nemesis >= 0 ? world.fighters[t.nemesis].who : ai::Who();
  v.team = t.nemesis < 0 ? t.nemesis_team : -1;
  std::cout << "ai-vow: " << me.name << " against " << subject << std::endl;
  Say(*ai::FindCharacter(me.who), line, subject);
  return true;
}

void AIMind::Say(const Character& who, int line, const std::string& subject)
{
  if (line < 0)
    return;
  Action* a = new Action(Action::ACTION_AI_SAY);
  a->Push(who.GetTeam().GetId());
  a->Push(int(who.GetCharacterIndex()));
  a->Push(line);
  a->Push(subject);
  ActionHandler::GetInstance()->NewAction(a);
}

void AIMind::Said(Action* a)
{
  std::string team_id = a->PopString();
  int index = a->PopInt();
  int line = a->PopInt();
  std::string subject = a->PopString();
  int unused;
  Team* team = GetTeamsList().FindById(team_id, unused);
  const std::vector<const char*>& lines = ai::Lines();
  if (!team || line < 0 || line >= (int)lines.size())
    return;
  Character* who = team->FindByIndex(index);
  if (!who)
    return;
  std::cout << "ai-say: " << who->GetName() << ": " << Format(lines[line], subject.c_str()) << std::endl;
  GameMessages::GetInstance()->Add(who->GetName() + ": " + Format(_(lines[line]), subject.c_str()), team->GetColor());
}

// ---------------------------------------------------------------------------
// AIBrain

AIBrain::AIBrain(Team& team, const std::string& ai_name)
  : team(team)
  , skill(ai::SkillFor(ai_name))
  , phase(FINISHED)
  , moves(0)
  , stalls(0)
  , desperate(false)
  , closing(false)
  , has_goal(false)
  , since(0)
  , actor(-1)
{
}

AIBrain::~AIBrain() { }

void AIBrain::PrepareTurn()
{
  phase = WAITING;
  moves = 0;
  stalls = 0;
  closing = false;
  desperate = false;
  tries = 0;
  refused.clear();
  has_goal = false;
  blocked.clear();
  visited.clear();
  follow.reset();
  played.clear();
  owed = ai::Who{ -1, -1 };
  replans = 0;
  intent = ai::NO_TOOL;
  planner.reset();
  field = ai::DistanceField();
  deviation.clear();
  command.reset();
  planner.reset();
  gag = ai::Director::Choice();
}


void AIBrain::SayLine(ai::Plan& p, const ai::Director::Choice& c) const
{
  ai::Step s;
  s.kind = ai::Step::BARK;
  s.i = c.line;
  s.text = c.subject;
  p.steps.insert(p.steps.begin(), s);
}

void AIBrain::Begin()
{
  since = GameTime::GetInstance()->Read();
  Point2i at = ActiveCharacter().GetCenter();
  if (moves > 0 && at.Distance(last_at) < 10)
    stalls++;
  if (moves > 0 && has_goal && !ai::NearGoal(ai::Vec(at.x, at.y), goal, 20)) { // got stuck short of it
    std::cout << "ai-stuck: turn " << world.turn << " at " << at.x << "," << at.y << ", heading for " << goal.x << ","
              << goal.y << std::endl;
    blocked.push_back(goal);
  }
  last_at = at;
  visited.push_back(ai::Vec(at.x, at.y));
  moves++;
  AIMind& mind = AIMind::Get();
  ai::Capture(world, team);
  world.turn = mind.Memory().Turn();
  for (int t : refused)
    world.tools[t].usable = false;
  // Its skill's share of the turn: the time it leaves on the clock is not its to use.
  world.time_left_ms = std::max(0.f, world.time_left_ms - world.turn_ms * (1 - skill.turn_share));
  actor = -1;
  for (size_t i = 0; i < world.fighters.size(); i++)
    if (world.fighters[i].active)
      actor = int(i);
  if (actor < 0)
    return;
  for (size_t i = 0; i < world.fighters.size(); i++) { // this turn's switches so far
    if (int(i) != actor && std::find(played.begin(), played.end(), world.fighters[i].who) != played.end())
      world.played.push_back(int(i));
    if (world.fighters[i].who == owed)
      world.owed = int(i);
  }
  planner.reset();
  planner.reset(new ai::Planner(world, mind.Memory(), skill, actor, AIMind::Roll, &field));
  std::vector<ai::Vec> no_go = blocked;
  for (size_t i = 0; i + 1 < visited.size(); i++) // all but where it stands now
    no_go.push_back(visited[i]);
  planner->Blocked(no_go);
  if (follow)
    planner->Follow(*follow);
  follow.reset();
  if (moves > 1)
    planner->Settled();
  if (intent != ai::NO_TOOL)
    planner->Favor(intent, 1.5f); // the original idea, re-aimed, if it still works
  intent = ai::NO_TOOL;
  gag = ai::Director::Choice();
  phase = THINKING;
  if (moves > 1)
    return; // gags at the turn's start only

  ai::Situation s = ai::Observe(world, mind.Memory(), actor);
  int key = Key(world.fighters[actor].who);
  ai::Director::Choice c = mind.Gags().Pick(s, ai::ON_TURN, AIMind::Roll, key);
  if (!c.gag)
    return;
  switch (c.gag->act) {
  case ai::REPLACE: {
    ai::Plan p;
    std::string why = "no way to do it";
    if (!ai::Perform(*c.gag, s, p) || !ai::Validate(world, p, &why)) {
      std::cout << "ai-gag-unplayable: " << c.gag->id << " by " << world.fighters[actor].name << ": " << why << std::endl;
      return;
    }
    mind.Gags().Fired(*c.gag, world.turn, key);
    std::cout << "ai-gag: " << c.gag->id << " by " << world.fighters[actor].name << std::endl;
    SayLine(p, c);
    Play(p);
    return;
  }
  case ai::SAY:
    mind.Gags().Fired(*c.gag, world.turn, key);
    std::cout << "ai-gag: " << c.gag->id << " by " << world.fighters[actor].name << std::endl;
    gag = c;
    return;
  case ai::BIAS:
    planner->Favor(c.gag->favor, 3);
    gag = c;
    return;
  case ai::FLAVOUR:
    gag = c;
    return;
  }
}

// WARMUX_AI_TRACE (native, for AI-vs-AI studies): who chose, with what temper,
// after how long a search (real ms), how it stood to the enemies (the nearest,
// how many in a clear line), what it could have used, its nemesis and the best
// plans it saw.
static void Trace(const ai::World& world, const ai::Fighter& me, const ai::Planner& planner)
{
#ifndef __EMSCRIPTEN__
  static const bool trace = getenv("WARMUX_AI_TRACE") != NULL;
  if (!trace)
    return;
  const WeaponsList* weapons = Game::GetInstance()->GetWeaponsList();
  auto id = [&](int tool) { return tool >= 0 ? weapons->GetWeapon(Weapon::Weapon_type(tool))->GetID() : std::string("-"); };
  std::cout << "ai-trace: turn " << world.turn << " " << me.name << " clock " << GameTime::GetInstance()->Read() << " traits";
  for (int t = 0; t < ai::TRAIT_COUNT; t++)
    std::cout << " " << ai::TraitName(ai::Trait(t)) << "=" << int(100 * me.traits[ai::Trait(t)]);
  float nearest = 1e9f;
  int seen = 0;
  for (const ai::Fighter& e : world.fighters)
    if (e.alive && world.Enemies(me, e)) {
      nearest = std::min(nearest, e.pos.Dist(me.pos));
      seen += world.ClearLine(me.pos + ai::Vec(0, -8), e.pos);
    }
  std::cout << " think " << int(think_ms) << " nearest " << int(nearest) << " in-sight " << seen << " tools";
  for (int t = 0; t < ai::TOOL_COUNT; t++)
    if (world.tools[t].usable)
      std::cout << " " << id(t);
  int nemesis = planner.GetTargets().nemesis;
  std::cout << std::endl << "ai-best: turn " << world.turn << " nemesis " << (nemesis >= 0 ? world.fighters[nemesis].name : "-");
  for (const ai::Plan& b : planner.Best())
    std::cout << " | " << b.tactic << " " << id(b.tool) << " " << int(b.utility) << " dmg " << int(b.damage);
  std::cout << std::endl << "ai-tools: turn " << world.turn; // each tool's best plan found (none: never generated)
  for (const ai::Plan& b : planner.ToolBest())
    if (!b.Empty())
      std::cout << " " << id(b.tool) << "=" << int(b.utility);
  std::cout << std::endl;
#endif
}

// A plan found with a nominal charge for a tool that takes none: released uncharged.
static ai::Plan Uncharged(const ai::World& world, ai::Plan p)
{
  ai::Tool held = ai::NO_TOOL;
  for (ai::Step& s : p.steps) {
    if (s.kind == ai::Step::SELECT)
      held = s.tool;
    if (s.kind == ai::Step::FIRE && held >= 0)
      s.a = std::min(s.a, world.tools[held].max_strength);
  }
  return p;
}

void AIBrain::Decide()
{
  AIMind& mind = AIMind::Get();
  ai::Plan p = Uncharged(world, planner->Choose());
  std::string invalid;
  if (!p.Empty() && !ai::Validate(world, p, &invalid))
    std::cout << "ai-invalid: turn " << world.turn << " " << p.tactic << ": " << invalid << std::endl;
  if (p.Empty() || !invalid.empty())
    p = planner->Show(); // never a pass
  if (closing && (!p.ends_turn || !ai::IsAttack(p.tool))) { // the last plan of the turn: a shot near them if there is one
    ai::Plan shot = Uncharged(world, planner->Speculate());
    if (!shot.Empty() && ai::Validate(world, shot, nullptr))
      p = shot;
  }
  follow = p.then;
  int key = Key(world.fighters[actor].who);
  if (gag.gag) {
    bool done = false;
    if (gag.gag->act == ai::SAY) {
      done = true; // already counted
    } else if (gag.gag->act == ai::BIAS) {
      done = p.tool == gag.gag->favor;
    } else if (gag.gag->act == ai::FLAVOUR && p.tool != ai::SKIP_TURN) {
      ai::Plan flavoured = p;
      ai::Situation s = ai::Observe(world, mind.Memory(), actor);
      done = ai::Perform(*gag.gag, s, flavoured) && ai::Validate(world, flavoured, nullptr);
      if (done)
        p = flavoured;
    }
    if (done) {
      if (gag.gag->act != ai::SAY) {
        mind.Gags().Fired(*gag.gag, world.turn, key);
        std::cout << "ai-gag: " << gag.gag->id << " by " << world.fighters[actor].name << std::endl;
      }
      SayLine(p, gag);
    }
  }
  const ai::Fighter& me = world.fighters[p.actor];
  const Weapon* weapon = p.tool >= 0 ? Game::GetInstance()->GetWeaponsList()->GetWeapon(Weapon::Weapon_type(p.tool)) : NULL;
  std::cout << "ai: turn " << world.turn << " " << team.GetName() << "/" << me.name
            << " (" << skill.name << ") " << p.tactic << " " << (weapon ? weapon->GetID() : "-")
            << (p.victim >= 0 ? " at " + world.fighters[p.victim].name : std::string())
            << ": utility " << int(p.utility) << ", damage " << int(p.damage) << ", kills " << p.kills
            << ", self " << p.self_harm << ", thought " << planner->WorkUsed() << " from " << me.pos.x << "," << me.pos.y
            << " impact " << p.impact.x << "," << p.impact.y
            << " wind " << world.wind << " fear " << planner->Fear() << " dare " << planner->Dare();
  if (p.tactic == "handover" && p.then)
    std::cout << " making way for " << world.fighters[p.then->actor].name << " (" << p.then->tactic << ")";
  if (!planner->SkipWhy().empty())
    std::cout << " no blow: " << planner->SkipWhy();
  std::cout << std::endl;
  Trace(world, me, *planner);
  think_ms = 0;
  if (planner->retreat.x >= 0)
    std::cout << "ai-retreat: turn " << world.turn << " " << me.name << " to " << planner->retreat.x << ","
              << planner->retreat.y << " gain " << planner->retreat_gain << " blast at " << p.impact.x << ","
              << p.impact.y << std::endl;
  if ((p.tactic == "ballistic" || p.tactic == "pressure" || p.tactic == "speculative" || p.tactic == "homing" || p.tactic.compare(0, 6, "grave:") == 0) &&
      weapon && p.impact.x >= 0)
    mind.Expect(p.impact, weapon->GetID());
  if (p.tactic.compare(0, 6, "grave:") == 0 && p.victim >= 0) {
    // Gloaters announce it; the timid dig in silence.
    const ai::Traits& t = me.traits;
    mind.Dug(me.who, world.fighters[p.victim].who);
    if (AIMind::Roll() < t[ai::SHOWMANSHIP] + t[ai::CUNNING] - 1.5f * t[ai::COWARDICE] - 0.3f) {
      ai::Step s;
      s.kind = ai::Step::BARK;
      s.i = ai::LineIndex(ai::kGraveStartLines[int(AIMind::Roll() * ai::kGraveStartLineCount)]);
      s.text = world.fighters[p.victim].name;
      p.steps.insert(p.steps.begin(), s);
    }
  }
  Play(p);
}

// Whether the plan still fires, aims or places something after this step.
static bool ActsAfter(const ai::Plan& p, const ai::Step* s)
{
  for (const ai::Step* k = s + 1; k < p.steps.data() + p.steps.size(); k++)
    if (k->kind == ai::Step::FIRE || k->kind == ai::Step::CLICK || k->kind == ai::Step::HOLD_FIRE)
      return true;
  return false;
}

// A checkpoint found the world off plan: drop the rest, think again from here
// (the same tool first), maybe with a word about it.
void AIBrain::Replan()
{
  const ai::Fighter& me = world.fighters[plan.actor];
  std::cout << "ai-replan: turn " << world.turn << " " << me.name << " (" << plan.tactic << "): " << deviation << std::endl;
  deviation.clear();
  command.reset();
  replans++;
  intent = plan.tool;
  float chatty = 0.2f + 0.4f * (me.traits[ai::CUNNING] + me.traits[ai::SHOWMANSHIP]);
  if (AIMind::Roll() < chatty)
    AIMind::Get().Say(*ai::FindCharacter(me.who), ai::LineIndex(ai::kReplanLines[int(AIMind::Roll() * ai::kReplanLineCount)]), "");
  phase = WAITING;
}

// The charge that lands nearest the planned impact from the aim the crosshair
// really stopped on (the engine's own flight, a few charge steps either way).
float AIBrain::Retune(const ai::Plan& p, float strength)
{
  const ai::ToolSpec& spec = world.tools[p.tool];
  ai::Fighter& me = world.fighters[p.actor];
  me.pos = ai::Vec(float(ActiveCharacter().GetCenterX()), float(ActiveCharacter().GetCenterY()));
  bool right = ActiveCharacter().GetDirection() == DIRECTION_RIGHT;
  float angle = ActiveCharacter().GetAbsFiringAngle().tofloat();
  float fuse = spec.timeout;
  for (const ai::Step& s : p.steps)
    if (s.kind == ai::Step::FUSE)
      fuse = float(s.i);
  const float steps = 3500.f / 20.f; // MAX_TIME_LOADING, in steps
  int k0 = int(std::ceil(std::sqrt(strength / spec.max_strength) * steps));
  // Each charge step's landing, then the one whose neighbours land near too: a
  // charge where a step more or less bounces elsewhere (an edge, a wall's
  // corner) is one the engine may not follow either.
  const int kSpan = 6;
  const size_t kFragmentLooks = 4;
  const long kRetuneWork = 30000; // it runs within one frame: a couple of slices' worth
  const float kPxPerDread = 3;
  std::vector<float> miss(2 * kSpan + 3, 1e9f);
  std::vector<ai::Flight> lands(miss.size());
  ai::Work work;
  for (int d = -kSpan - 1; d <= kSpan + 1; d++) {
    int k = k0 + d;
    if (k < 1 || k > int(steps))
      continue;
    // Just under the step, so the charge stops on it (Charged, WaitForStrength).
    float s = spec.max_strength * (k / steps) * (k / steps) * 0.9999f;
    ai::Flight f = ai::Shot(world, spec, p.actor, right, angle, s, fuse, work);
    if (f.end == ai::Flight::WATER || f.end == ai::Flight::OUTSIDE || ai::FeetBounce(f, me.pos))
      continue;
    miss[d + kSpan + 1] = f.pos.Dist(p.impact);
    lands[d + kSpan + 1] = f;
  }
  // How far off each charge may land: its own miss, or half its neighbours'.
  struct Charge { float risk; int o; };
  std::vector<Charge> charges;
  for (int d = 0; d <= 2 * kSpan; d++) { // nearest first, as before
    int o = d % 2 ? (d + 1) / 2 : -d / 2, i = o + kSpan + 1;
    if (miss[i] < 1e9f)
      charges.push_back({ std::max(miss[i], 0.5f * std::max(miss[i - 1], miss[i + 1])), o });
  }
  int pick = -1;
  for (size_t c = 0; c < charges.size(); c++)
    if (pick < 0 || charges[c].risk < charges[pick].risk - 0.5f)
      pick = int(c);
  // A splitting one lands where its fragments start: the surest few charges
  // weighed for what they may rain on us and ours too (the planner judged the
  // landing it aimed at, not the one this charge makes).
  if (pick >= 0 && spec.split.count > 0 && spec.split.depth > 0) {
    std::rotate(charges.begin(), charges.begin() + pick, charges.begin() + pick + 1); // the surest first
    std::stable_sort(charges.begin() + 1, charges.end(), [](const Charge& a, const Charge& b) { return a.risk < b.risk; });
    float best_score = 1e9f;
    for (size_t c = 0; c < charges.size() && c < kFragmentLooks && (c == 0 || work.used < kRetuneWork); c++) {
      int worst = 0;
      float dread = ai::FragmentDread(world, spec, lands[charges[c].o + kSpan + 1], fuse, p.actor, work, &worst);
      float score = charges[c].risk + kPxPerDread * dread + (worst >= me.energy ? 1e6f : 0.f);
      if (score < best_score) {
        best_score = score;
        pick = int(c);
      }
      if (score <= charges[c].risk) // nothing to fear: the rest only miss more
        break;
    }
  }
  if (pick < 0)
    return strength;
  int k = k0 + charges[pick].o;
  float best = spec.max_strength * (k / steps) * (k / steps) * 0.9999f;
  ai::Vec at = lands[charges[pick].o + kSpan + 1].pos;
  AIMind::Get().Expect(at, Game::GetInstance()->GetWeaponsList()->GetWeapon(Weapon::Weapon_type(p.tool))->GetID());
  return best;
}

void AIBrain::Play(ai::Plan p)
{
  const ai::Who who = world.fighters[p.actor].who;
  if (p.actor != actor) // as a player clicks another fighter (SelectCharacterCommand)
    std::cout << "ai-switch: turn " << world.turn << " " << world.fighters[actor].name << " to "
              << world.fighters[p.actor].name << " (" << p.tactic << ", " << (played.empty() ? "first" : "mid-turn")
              << ")" << std::endl;
  if (played.empty() || !(played.back() == who))
    played.push_back(who);
  owed = p.tactic == "handover" && p.then ? world.fighters[p.then->actor].who : ai::Who{ -1, -1 };
  plan = p;
  uses_at_play = AIMind::Get().Uses();
  played_at = GameTime::GetInstance()->Read();
  has_goal = ai::MoveGoal(p, &goal);
  command.reset(Compile(plan));
  phase = ACTING;
}

// After a move, the plan expects the actor where it walked or flew to and its
// victim where it was: off by more than a body's width, or the victim gone,
// and what follows was planned for another world.
void AIBrain::Checkpoints(CommandList* list, const ai::Plan& p, const ai::Step& s, bool acts_later)
{
  if (!acts_later)
    return;
  bool walk = s.kind == ai::Step::WALK_TO;
  ai::Vec want = walk ? ai::Vec(s.a, 0) : s.p;
  const ai::Fighter& me = world.fighters[p.actor];
  float slack = me.w + 4;
  const Character* victim = p.victim >= 0 ? ai::FindCharacter(world.fighters[p.victim].who) : NULL;
  ai::Vec victim_at = p.victim >= 0 ? world.fighters[p.victim].pos : ai::Vec();
  list->Add(new CheckpointCommand([=] {
    Point2i at = ActiveCharacter().GetCenter();
    char why[96] = "";
    if (std::fabs(at.x - want.x) > slack || (!walk && std::fabs(at.y - want.y) > 2 * slack))
      snprintf(why, sizeof(why), "ended at %d,%d, expected %.0f,%.0f", at.x, at.y, want.x, walk ? float(at.y) : want.y);
    else if (victim && victim->IsDead())
      snprintf(why, sizeof(why), "the target is gone");
    else if (victim && std::hypot(victim->GetCenter().x - victim_at.x, victim->GetCenter().y - victim_at.y) > 25)
      snprintf(why, sizeof(why), "the target moved to %d,%d", victim->GetCenter().x, victim->GetCenter().y);
    if (why[0] && deviation.empty())
      deviation = why;
  }));
}

AICommand* AIBrain::Compile(const ai::Plan& p)
{
  CommandList* list = new CommandList();
  Character* who = ai::FindCharacter(world.fighters[p.actor].who);
  if (!who->IsActiveCharacter()) {
    list->Add(new SelectCharacterCommand(who));
    list->Add(new DoNothingCommand(600));
  }
  list->Add(new DoNothingCommand(400));
  bool fired = false;
  for (const ai::Step& s : p.steps) {
    // Moving away after a shot: once it is gone.
    if (fired && (s.kind == ai::Step::WALK_TO || s.kind == ai::Step::FACE || s.kind == ai::Step::JUMP ||
                  s.kind == ai::Step::HIGH_JUMP || s.kind == ai::Step::BACK_JUMP)) {
      list->Add(new WaitForShotCommand(3000));
      fired = false;
    }
    if (s.kind == ai::Step::FIRE)
      fired = true;
    switch (s.kind) {
    case ai::Step::WALK_TO:
      list->Add(new WalkToCommand(s.a));
      Checkpoints(list, p, s, ActsAfter(p, &s));
      break;
    case ai::Step::JUMP:      list->Add(new JumpCommand(Action::ACTION_CHARACTER_JUMP)); break;
    case ai::Step::HIGH_JUMP: list->Add(new JumpCommand(Action::ACTION_CHARACTER_HIGH_JUMP)); break;
    case ai::Step::BACK_JUMP: list->Add(new JumpCommand(Action::ACTION_CHARACTER_BACK_JUMP)); break;
    case ai::Step::FACE:      list->Add(new SetDirectionCommand(s.a > 0 ? DIRECTION_RIGHT : DIRECTION_LEFT)); break;
    case ai::Step::SELECT:
      list->Add(new SelectWeaponCommand(Weapon::Weapon_type(s.tool)));
      list->Add(new DoNothingCommand(200));
      break;
    case ai::Step::AIM:       list->Add(new SetWeaponAngleCommand(s.a)); break;
    case ai::Step::FUSE:      list->Add(new SetTimeoutCommand(s.i)); break;
    case ai::Step::FIRE:
      list->Add(new DoNothingCommand(200));
      if (s.a > 0) {
        // Aimed: the crosshair stops on its own steps, so the charge is tuned
        // to the aim it really has before the weapon charges.
        WaitForStrengthCommand* wait = new WaitForStrengthCommand(s.a);
        float planned = s.a;
        if (p.tool >= 0 && world.tools[p.tool].shape.known && p.impact.x >= 0 && p.tactic != "homing")
          list->Add(new CheckpointCommand([this, wait, planned] { wait->Retarget(Retune(plan, planned)); }));
        list->Add(new StartShootingCommand());
        list->Add(wait);
      } else {
        list->Add(new StartShootingCommand());
      }
      list->Add(new StopShootingCommand());
      break;
    case ai::Step::CLICK:     list->Add(new ClickCommand(Point2i(int(s.p.x), int(s.p.y)))); break;
    case ai::Step::GIRDER_ANGLE: list->Add(new GirderAngleCommand(s.a)); break;
    case ai::Step::HOLD_FIRE: list->Add(new HoldFireCommand(uint(s.a))); break;
    case ai::Step::DETONATE_NEAR:
      list->Add(new DetonateNearCommand(ai::FindCharacter(world.fighters[s.i].who), uint(s.a),
                                        world.tools[p.tool].blast.range));
      break;
    case ai::Step::STEER: {
      ai::TuxRoute route;
      route.path = p.route;
      list->Add(new SteerTuxCommand(route, uint(s.a)));
      break;
    }
    case ai::Step::FLY_TO:
      list->Add(new FlyToCommand(Point2i(int(s.p.x), int(s.p.y)), uint(s.a), std::max(1, s.i)));
      Checkpoints(list, p, s, ActsAfter(p, &s));
      break;
    case ai::Step::SWING_TO:
      list->Add(new SwingToCommand(world, p.actor, Point2i(int(s.p.x), int(s.p.y)), s.i, uint(s.a)));
      Checkpoints(list, p, s, ActsAfter(p, &s));
      break;
    case ai::Step::WAIT:      list->Add(new DoNothingCommand(uint(s.a))); break;
    case ai::Step::BARK:      list->Add(new SayCommand(who, s.i, s.text)); break;
    }
  }
  return list;
}

// The plan's tool never went off (the engine would not take it, or its commands
// hung): logged, barred for the rest of the turn, and one more think (its last).
void AIBrain::Refuse()
{
  if (plan.tool >= 0 && AIMind::Get().Uses() == uses_at_play) {
    std::cout << "ai-refused: turn " << world.turn << " " << plan.tactic << " "
              << Game::GetInstance()->GetWeaponsList()->GetWeapon(Weapon::Weapon_type(plan.tool))->GetID() << std::endl;
    if (std::find(refused.begin(), refused.end(), plan.tool) == refused.end())
      refused.push_back(plan.tool);
  }
  closing = true;
  phase = WAITING;
}

void AIBrain::Refresh()
{
  if (Replaying() || &ActiveTeam() != &team)
    return;
  Game* game = Game::GetInstance();
  if (game->ReadState() == Game::END_TURN || ActiveCharacter().IsDead())
    return;
  uint now = GameTime::GetInstance()->Read();
  switch (phase) {
  case WAITING:
    // After a move (a jump, a walk off a ledge), think again from where it lands
    // (however long a fall under the parachute takes).
    if (moves > 0 && !ActiveCharacter().IsImmobile() && (now - since < 3000 || ActiveCharacter().FootsInVacuum()))
      break;
    if (game->ReadState() == Game::PLAYING)
      Begin();
    break;
  case THINKING: {
    auto t0 = std::chrono::steady_clock::now();
    planner->Think(kSlice);
    think_ms += std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    if (planner->Done() || now - since > kMaxThinkMs * planner->Budget() / std::max(1L, skill.budget)) // a long turn thinks longer
      Decide();
    break;
  }
  case ACTING:
    // A plan whose commands hang (waiting on something that never comes) with
    // nothing fired: let it go and think again, as for a tool refused.
    if (AIMind::Get().Uses() == uses_at_play && now - played_at > kHungMs && game->ReadState() == Game::PLAYING) {
      std::cout << "ai-stuck-acting: turn " << world.turn << " " << plan.tactic << std::endl;
      command.reset();
      deviation.clear();
      Refuse();
      break;
    }
    if (!command->Execute()) {
      if (!deviation.empty() && replans < kMaxReplans && game->ReadState() == Game::PLAYING)
        Replan();
      break;
    }
    if (!deviation.empty() && replans < kMaxReplans && game->ReadState() == Game::PLAYING) {
      Replan();
      break;
    }
    deviation.clear();
    command.reset();
    since = now;
    if (plan.ends_turn || game->ReadState() != Game::PLAYING || closing)
      phase = FINISHED;
    else {
      // Out of moves: one last think, for a shot to end the turn with rather than a pass.
      closing = moves >= kMaxMoves || stalls >= kMaxStalls;
      phase = WAITING;
    }
    break;
  case FINISHED:
    if (game->ReadState() != Game::PLAYING || now - since <= 1500 || actor < 0 || !planner)
      break;
    // A tool meant to end the turn that left it going (a girder laid, and time left),
    // or that never went off (a spot the engine refused; its action has had time to be
    // handled): the turn is still ours, for one more think and a shot rather than a pass.
    if (plan.ends_turn && plan.tool >= 0 && !closing && (!ai::IsAttack(plan.tool) || AIMind::Get().Uses() == uses_at_play)) {
      Refuse();
      break;
    }
    // Nothing ended the turn (a walk, a failed shot): end it with a shot rather than
    // make everyone wait, the least harmful there is, even if it scratches us. One the
    // engine would not take either: another, its tool barred, until the clock runs out.
    if (desperate && (AIMind::Get().Uses() != uses_at_play || now - since <= kStuckMs))
      break;
    if (desperate && plan.tool >= 0 && std::find(refused.begin(), refused.end(), plan.tool) == refused.end()) {
      refused.push_back(plan.tool);
      world.tools[plan.tool].usable = false; // the planner's world
    }
    if (tries >= kMaxTries)
      break;
    desperate = true;
    tries++;
    since = now;
    {
      ai::Plan shot = Uncharged(world, planner->Speculate(true));
      if (!shot.Empty() && ai::Validate(world, shot, nullptr)) {
        shot.tactic = "last-shot";
        std::cout << "ai-last-shot: turn " << world.turn << " " << world.fighters[actor].name << std::endl;
        Play(shot);
      } else
        std::cout << "ai-no-last-shot: turn " << world.turn << " " << world.fighters[actor].name << std::endl;
    }
    break;
  }
}
