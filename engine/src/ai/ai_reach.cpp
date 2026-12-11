/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * Reach: when no blow is worth playing this turn, a move to a better place for
 * the next one rather than a skip. Every spot the movement tools reach (a walk
 * either way, a teleport anywhere, a jetpack hop, a rope swing let go at the
 * right moment) is weighed by its prospect: a clear line to an enemy in range,
 * or at least nearness, against being seen and what may go off there. The best
 * gain over standing still is played.
 *****************************************************************************/

#include <algorithm>
#include "ai/ai_ballistics.h"
#include "ai/ai_planner.h"

namespace ai {

static const float kShotWorth = 30;    // a clear shot next turn, in damage
static const float kMinGain = 2;       // a move must gain this much to beat staying
static const int kTeleportStrip = 800; // px of map a task weighs teleports over
static const float kCloser = 0.01f;    // per px nearer the target
static const float kSwingMs = 4000;    // a swing's least time (hook, climb, a few pumps)
static const float kSwingRisk = 6;     // a swing may miss its landing (about half do, by 40 px)
static const float kPi = 3.14159265f;
const float kSwingClearance = 24;      // px under the feet a swing starts with (SwingToCommand climbs to it)

// Where a rope fired from `hand` along `world_angle` hooks (the first ground within `length`).
static bool Hook(const World& world, Vec hand, float world_angle, float length, Vec* anchor, Work& work)
{
  Vec step(std::cos(world_angle) * 2, std::sin(world_angle) * 2);
  for (float d = 0; d < length; d += 2) {
    Vec at = hand + step * (d / 2);
    if (world.Outside(at) || at.y < 0)
      return false;
    if (world.Solid(int(at.x), int(at.y))) {
      *anchor = at;
      work.Spend(int(d / 8));
      return true;
    }
  }
  work.Spend(int(length / 8));
  return false;
}

// Swinging from `anchor` (Physics::ComputePendulumNextXY), pumped by `push`
// (the rope's sideways force, its sign the first way) along the swing: where
// letting go lands fighter `who`, unhurt, every so often of the swing (until it
// hits the ground).
static std::vector<Vec> SwingLandings(const World& world, int who, Vec anchor, float push, Work& work)
{
  const Fighter& me = world.fighters[who];
  const float dt = 0.02f, damping = 0.4f, g = world.gravity;
  Vec rel = me.pos - anchor;
  float a = std::atan2(rel.x, rel.y), w = 0;
  // Hooked, the rope is 10 px short; then it is climbed until the feet are off the ground.
  float length = rel.Norm() - 10;
  auto clear = [&](float l) {
    Vec feet = anchor + Vec(std::sin(a), std::cos(a)) * l + Vec(0, me.h / 2);
    return world.GroundBelow(feet + Vec(0, -2)) - feet.y >= kSwingClearance;
  };
  while (length > 20 && !clear(length))
    length -= 2;
  length /= kPixelPerMeter;
  std::vector<Vec> out;
  for (int step = 1; step <= 250; step++) {
    float force = (w == 0 ? push : (w > 0 ? std::fabs(push) : -std::fabs(push)));
    w += (-damping * w - g / length * std::sin(a) + force / length * std::cos(a)) * dt;
    a += w * dt;
    Vec at = anchor + Vec(std::sin(a), std::cos(a)) * (length * kPixelPerMeter);
    if (!world.Free(at) || !world.Free(at + Vec(0, me.h / 2)))
      break;
    if (step % 10)
      continue;
    Flight f = Knock(world, who, at, Vec(length * w * std::cos(a), -length * w * std::sin(a)), work);
    if (f.end == Flight::GROUND && f.impact_speed < world.safe_fall - 2 &&
        std::none_of(out.begin(), out.end(), [&](Vec o) { return o.Dist(f.pos) < 40; }))
      out.push_back(f.pos);
  }
  return out;
}

// What standing at `at` promises for the next turn (0..1.2): a clear line to the
// nearest enemy in range, or (no line) how close the nearest one is.
float Prospect(const World& world, const Fighter& me, Vec at)
{
  float best = 0;
  for (const Fighter& e : world.fighters) {
    if (!e.alive || !world.Enemies(me, e))
      continue;
    float d = e.pos.Dist(at);
    float v = world.ClearLine(at + Vec(0, -8), e.pos + Vec(0, -8)) ? 1.2f - d / 1000 : 0.4f * (1 - d / 2000);
    best = std::max(best, v);
  }
  return best;
}

// The tasks: walks, a jetpack flight, a rope swing, then teleports strip by strip.
enum { WALKS, JETPACK_FLIGHT, ROPE_SWING, TELEPORTS };
int ReachParts(const World& world) { return TELEPORTS + world.width / kTeleportStrip + 1; }

void Planner::Reach(int who, int part)
{
  // Only when no blow is worth playing: then it competes with the other moves.
  if ((!best.empty() && best.front().utility > 0 && IsAttack(best.front().tool)) || pressure_distance < kPressureReach)
    return;
  const Fighter& me = world.fighters[who];
  // A place's worth, in damage: the prospect, nearness to the target, less being seen and what may go off.
  int goal = targets.nemesis >= 0 ? targets.nemesis : targets.focus;
  auto worth = [&](Vec at, float peril) {
    float closer = goal >= 0 ? kCloser * world.fighters[goal].pos.Dist(at) : 0;
    return kShotWorth * Prospect(world, me, at) - 8 * (0.5f + fear) * Exposure(world, me, at) - peril - closer;
  };
  const float here = worth(me.pos, Peril(world, me, me.pos));
  auto offer = [&](Plan p, Vec at, float gain) {
    if (gain < kMinGain)
      return;
    p.actor = who;
    p.utility = std::min(gain / 4, kSetupThreshold - 1); // a setup's: below a real blow
    p.impact = at;
    Consider(p);
  };
  auto dry = [&](Vec v) { return v.y < world.water_y - 40; };

  // Walking, either way (with a parachute for a big drop).
  if (part == WALKS) {
    for (float dx = 40; dx <= world.WalkReach(world.MoveMs()); dx += std::max(40.f, dx / 4)) // finer near
      for (float dir : { -1.f, 1.f }) {
        Vec end;
        float drop;
        work.Spend(60);
        if (!Walkable(world, me, me.pos.x + dir * dx, &end, &drop) || !dry(end) || (drop > 60 && !Usable(PARACHUTE)))
          continue;
        Plan p;
        p.tactic = "reach-walk";
        p.ends_turn = false; // there, think again
        if (drop > 60) { p.tool = PARACHUTE; p.Select(PARACHUTE); }
        p.Walk(end.x);
        offer(p, end, worth(end, Peril(world, me, end) + PathPeril(world, me, end, drop > 60 ? 0 : drop)) - here - dx / 100); // unhurt under the parachute
      }
    return;
  }

  // A rope swing: hooked overhead, pumped, let go where the flight lands well.
  if (part == ROPE_SWING && Usable(GRAPPLE) && world.MoveMs() >= kSwingMs) {
    const ToolSpec& spec = world.tools[GRAPPLE];
    for (bool right : { true, false })
      for (float deg : { -80.f, -65.f, -50.f }) {
        float angle = std::min(-spec.min_angle, std::max(-spec.max_angle, deg * kPi / 180));
        Vec anchor;
        if (!Hook(world, me.Hand(me.pos, right), right ? angle : kPi - angle, spec.range, &anchor, work))
          continue;
        for (int push : { -1, 1 })
          for (const Vec& spot : SwingLandings(world, who, anchor, spec.strength * push, work)) {
            if (!dry(spot) || std::fabs(spot.x - me.pos.x) < 60)
              continue;
            Plan p;
            p.tool = GRAPPLE;
            p.tactic = "reach-rope";
            p.ends_turn = false;
            p.Select(GRAPPLE).Face(right).Aim(angle).SwingTo(spot, push, world.MoveMs());
            offer(p, spot, worth(spot, Peril(world, me, spot)) - here - AmmoCost(GRAPPLE) - kSwingRisk);
          }
      }
    return;
  }

  // Teleporting anywhere on the map.
  if (part >= TELEPORTS && Usable(TELEPORTATION))
    for (float x = 20 + (part - TELEPORTS) * kTeleportStrip; x < std::min(world.width - 20, (part - TELEPORTS + 1) * kTeleportStrip); x += 60) {
      Vec spot;
      if (std::fabs(x - me.pos.x) < 100 || !LandingAt(world, x, me.h, &spot) || !dry(spot) || !TeleportSpot(world, me, &spot))
        continue;
      work.Spend(80);
      Plan p;
      p.tool = TELEPORTATION;
      p.tactic = "reach-teleport";
      p.Select(TELEPORTATION).Click(spot);
      offer(p, spot, worth(spot, Peril(world, me, spot)) - here - AmmoCost(TELEPORTATION));
    }

  // A jetpack flight to ground the fuel and the time reach: up, then across, through open air.
  if (part == JETPACK_FLIGHT && Usable(JETPACK))
    for (float d = 50; d < world.width; d += std::max(50.f, d / 4)) // finer near
      for (float dir : { -1.f, 1.f }) {
        Vec spot;
        if (!LandingAt(world, me.pos.x + dir * d, me.h, &spot) || !dry(spot) ||
            JetpackMs(world, spot.Dist(me.pos)) > world.MoveMs())
          continue;
        work.Spend(80);
        Vec top(me.pos.x, std::min(me.pos.y, spot.y) - 10);
        if (!world.ClearLine(me.pos, top) || !world.ClearLine(top, spot + Vec(0, -10)))
          continue;
        Plan p;
        p.tool = JETPACK;
        p.tactic = "reach-jetpack";
        p.ends_turn = false;
        p.Select(JETPACK).Fire(0).FlyTo(spot, world.MoveMs());
        offer(p, spot, worth(spot, Peril(world, me, spot)) - here - AmmoCost(JETPACK));
      }
}

} // namespace ai
