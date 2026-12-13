/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * A turn's plan: who acts and the steps, each one a thing a player could do
 * with the keyboard or the mouse (walk, jump, pick a weapon, aim, charge,
 * click a target, hold fire, say something). ai_brain.cpp turns them into the
 * game's ordinary actions, so they travel over the network and into replays
 * like a human's. Engine-free.
 *****************************************************************************/

#ifndef AI_PLAN_H
#define AI_PLAN_H

#include <memory>
#include <string>
#include <vector>
#include "ai/ai_world.h"

namespace ai {

struct Step {
  enum Kind {
    WALK_TO,       // x: walk until there (or blocked)
    JUMP, HIGH_JUMP, BACK_JUMP,
    FACE,          // a: 1 right, -1 left
    SELECT,        // tool
    AIM,           // a: angle relative to the facing (negative is up)
    FUSE,          // i: seconds
    FIRE,          // a: strength to charge to (0: at once)
    CLICK,         // p: a target on the map (airstrike, teleport, girder, anvil...)
    GIRDER_ANGLE,  // a: the girder's angle
    HOLD_FIRE,     // a: ms holding the trigger (flamethrower, blowtorch, airhammer)
    DETONATE_NEAR, // i: blow the walking weapon (gnu, polecat) up near this fighter; a: ms at most
    STEER,         // the supertux along Plan::route, set off at its end; a: ms at most
    FLY_TO,        // p: jetpack flight there; a: ms at most; i: tanks it may burn (a refill in the air each)
    SWING_TO,      // p: rope (hooked along the aim) swing, let go to land there; i: first push (1 right, -1 left); a: ms at most
    WAIT,          // a: ms
    BARK,          // i: line (ai_gags.h kLines), text: the %s
  } kind;
  float a = 0;
  int i = -1;
  Tool tool = NO_TOOL;
  Vec p;
  std::string text;
};

struct Plan {
  int actor = -1;            // index in World::fighters
  Tool tool = NO_TOOL;       // the main tool
  int victim = -1;           // the main target (fighter index)
  float utility = -1e9f;
  float damage = 0;          // expected damage to enemies
  int kills = 0;             // expected kills
  int reached = 0;           // enemies it is expected to hurt
  int self_harm = 0;         // expected damage to the actor (logs)
  Vec impact{-1, -1};        // where the blow is expected to land (logs, tests)
  Vec corner{-1, -1};        // its projectile's corner there (where fragments start)
  bool ends_turn = true;     // false: the plan leaves the turn going (it skips at the end)
  std::string tactic;        // for logs and tests: "bazooka", "bat-into-water", "gag:..."
  std::vector<Vec> route;    // the supertux's waypoints (STEER)
  std::vector<Step> steps;
  std::shared_ptr<const Plan> then; // a move's shot from where it goes (Positions): tried first there

  bool Empty() const { return steps.empty(); }
  Plan& Walk(float x) { return Add(Step::WALK_TO, x); }
  Plan& Jump(Step::Kind k) { return Add(k, 0); }
  Plan& Face(bool right) { return Add(Step::FACE, right ? 1.f : -1.f); }
  Plan& Select(Tool t) { Step s; s.kind = Step::SELECT; s.tool = t; steps.push_back(s); return *this; }
  Plan& Aim(float angle) { return Add(Step::AIM, angle); }
  Plan& Fuse(int seconds) { Step s; s.kind = Step::FUSE; s.i = seconds; steps.push_back(s); return *this; }
  Plan& Fire(float strength = 0) { return Add(Step::FIRE, strength); }
  Plan& Click(Vec p) { Step s; s.kind = Step::CLICK; s.p = p; steps.push_back(s); return *this; }
  Plan& GirderAngle(float a) { return Add(Step::GIRDER_ANGLE, a); }
  Plan& Hold(float ms) { return Add(Step::HOLD_FIRE, ms); }
  Plan& DetonateNear(int fighter, float ms) { Step s; s.kind = Step::DETONATE_NEAR; s.i = fighter; s.a = ms; steps.push_back(s); return *this; }
  Plan& FlyTo(Vec p, float ms, int tanks = 1) { Step s; s.kind = Step::FLY_TO; s.p = p; s.a = ms; s.i = tanks; steps.push_back(s); return *this; }
  Plan& SwingTo(Vec p, int push, float ms) { Step s; s.kind = Step::SWING_TO; s.p = p; s.i = push; s.a = ms; steps.push_back(s); return *this; }
  Plan& Steer(float ms) { return Add(Step::STEER, ms); }
  Plan& Wait(float ms) { return Add(Step::WAIT, ms); }
  Plan& Bark(int line, const std::string& name = "") { Step s; s.kind = Step::BARK; s.i = line; s.text = name; steps.push_back(s); return *this; }
  // The usual shot: pick, face, aim, fuse, charge and release.
  Plan& Shoot(Tool t, bool right, float angle, float strength, int fuse = -1);

private:
  Plan& Add(Step::Kind k, float a) { Step s; s.kind = k; s.a = a; steps.push_back(s); return *this; }
};

// Can this plan be played as it is? (tools usable, angles in range, actor alive...)
bool Validate(const World& world, const Plan& plan, std::string* why);
// Where a plan's first move (a walk, a flight, a swing, a jump) heads; y -1: a walk's, any height. False: no move.
bool MoveGoal(const Plan& plan, Vec* goal);
// A spot near a move's goal (within `slack` px across, twice that in height).
inline bool NearGoal(Vec at, Vec goal, float slack)
{
  return std::fabs(at.x - goal.x) <= slack && (goal.y < 0 || std::fabs(at.y - goal.y) <= 2 * slack);
}

// How long to wait after firing a tool that acts later (the suicide's countdown), in ms:
// ending the turn before it goes off would waste it.
inline float FuseWait(const World& world, int tool) { return world.tools[tool].timeout * 1000.f + 500.f; }

} // namespace ai

#endif
