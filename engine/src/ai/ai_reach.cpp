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
 * either way (or as far as it gets), through a wall under the blowtorch, over
 * a gap on a girder,
 * down a thin floor under the air hammer, a teleport anywhere, a jetpack hop, a rope swing let go at the
 * right moment) is weighed by its prospect: a clear line to an enemy in range,
 * or at least nearness, against being seen and what may go off there. The best
 * gain over standing still is played.
 *****************************************************************************/

#include <algorithm>
#include <queue>
#include "ai/ai_ballistics.h"
#include "ai/ai_planner.h"

namespace ai {

static const float kMinGain = 2;       // a move must gain this much to beat staying
static const float kMinIdleGain = 0.5f; // a turn with nothing better: a smaller gain will do
static const int kTeleportStrip = 800; // px of map a task weighs teleports over
static const float kCloser = 0.01f;    // per px nearer the target
static const float kHigher = 0.004f;   // cut off: per px higher (a vantage for what a box brings)
static const float kHurtMs = 1500;      // a point of fall damage in the way's time: as 100 px of walking
static const int kFallMargin = 5;       // a fall's damage is only so sure: never this near a death
// A fall's hurt, priced in a move's worth: as the damage, dearer the less energy is
// left (a point is a larger share of it); -1 when it could kill.
static float HurtPrice(const World& world, const Fighter& me, int hurt)
{
  if (hurt <= 0)
    return 0;
  if (hurt + kFallMargin >= me.energy)
    return -1;
  return hurt * std::max(1.f, float(world.start_energy)) / float(me.energy);
}
static const float kWalkCost = 0.0025f; // per px walked: nearer by a walk is a gain
static const float kBlastThrough = 110;  // px: a blast's reach through a cell's wall (a bazooka's range and more)
static const float kTorchReach = 120;  // px of wall a blowtorch's ammo cuts through (a guess, on the safe side)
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
static std::vector<Vec> SwingLandings(const World& world, int who, Vec anchor, float push, Work& work, const Vec* from = nullptr)
{
  const Fighter& me = world.fighters[who];
  const float dt = 0.02f, damping = 0.4f, g = world.gravity;
  Vec rel = (from ? *from : me.pos) - anchor;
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
// nearest enemy in range, or (no line, or only melee) how close the nearest one is.
float Prospect(const World& world, const Fighter& me, Vec at, bool melee_only)
{
  float best = 0;
  for (const Fighter& e : world.fighters) {
    if (!e.alive || !world.Enemies(me, e))
      continue;
    float d = e.pos.Dist(at);
    // (No line, but a wall's thickness away: a blast, a flame, a stick of dynamite reaches through it.)
    float v = melee_only ? 1.2f - d / 1000
            : world.ClearLine(at + Vec(0, -8), e.pos + Vec(0, -8)) ? 1.2f - d / 1000
            : d < kBlastThrough ? 0.9f : 0.4f * (1 - d / 2000);
    best = std::max(best, v);
  }
  return best;
}

// Through the wall ahead of `stop`, if thin enough for a blowtorch: where the far side stands.
static bool Tunnel(const World& world, const Fighter& me, Vec stop, float dir, Vec* out)
{
  float x = stop.x;
  while (std::fabs(x - stop.x) < kTorchReach && !world.Fits(Vec(x + dir * 4, stop.y), me.w, me.h))
    x += dir * 4;
  return std::fabs(x - stop.x) < kTorchReach && std::fabs(x - stop.x) > 4 &&
         StandAt(world, x + dir * me.w, stop.y, me.h, out);
}

// A girder laid flat beyond the edge at `stop` (its centre kGirderAt ahead, its top
// at the feet, at *girder): where a walk over it gets to, past its far end.
const float kGirderW = 126, kGirderH = 38; // the construct sprite's box as the game measures it (all solid)
bool GirderRoom(const World& world, Vec c, float w, float h)
{
  for (float x = -w / 2; x <= w / 2; x += 4)
    for (float y = -h / 2; y <= h / 2; y += 4)
      if (!world.Free(c + Vec(x, y)))
        return false;
  for (const Fighter& f : world.fighters)
    if (f.alive && std::fabs(f.pos.x - c.x) < (w + f.w) / 2 && std::fabs(f.pos.y - c.y) < (h + f.h) / 2)
      return false;
  for (const Thing& t : world.things) // crates, barrels, mines: any object refuses it
    if (t.pos.x + t.hi.x > c.x - w / 2 && t.pos.x + t.lo.x < c.x + w / 2 && t.pos.y + t.hi.y > c.y - h / 2 &&
        t.pos.y + t.lo.y < c.y + h / 2)
      return false;
  return true;
}
static const float kGirderAt = 82;                // its centre ahead of a stop: a 20 px gap, the feet's
static bool Bridge(const World& world, const Fighter& me, Vec stop, float dir, Vec* girder, Vec* out, Work& work)
{
  Vec& c = *girder;
  c = stop + Vec(dir * kGirderAt, me.h / 2 + 1 + kGirderH / 2);
  // The game lays it only in the open (its box clear of ground and characters).
  if (!GirderRoom(world, c, kGirderW, kGirderH))
    return false;
  work.Spend(200);
  Overlay laid(world.terrain);
  laid.slabs.push_back({ c - Vec(dir * (kGirderW - kGirderH) / 2, 0), c + Vec(dir * (kGirderW - kGirderH) / 2, 0), kGirderH / 2 });
  const Terrain* saved = world.terrain;
  world.terrain = &laid;
  Fighter there = me;
  there.pos = stop;
  float drop;
  bool over = Walkable(world, there, c.x + dir * (kGirderW / 2 + 60), out, &drop) ||
              (out->x - c.x) * dir > kGirderW / 2 + 10;
  world.terrain = saved;
  return over;
}

// The tasks: the way to the enemies, walks, jumps, a jetpack flight, a rope swing, then teleports strip by strip.
static const int kNavLinkSlices = 8;
enum { NAV, WALKS = NAV + kNavLinkSlices + 2, JUMPS, JETPACK_FLIGHT, ROPE_SWING, BLAST_OUT, TELEPORTS };
int ReachParts(const World& world) { return TELEPORTS + world.width / kTeleportStrip + 1; }

void Planner::Reach(int who, int part)
{
  // Only when no blow is worth playing: then it competes with the other moves.
  if (!best.empty() && best.front().utility > 0 && IsAttack(best.front().tool))
    return;
  if (part < WALKS) {
    BuildNav(who, part - NAV);
    return;
  }
  const Fighter& me = world.fighters[who];
  // A place's worth, in damage: the prospect, nearness to the target, less being seen and what may go off.
  int goal = targets.nemesis >= 0 ? targets.nemesis : targets.focus;
  bool melee_only = true;
  for (int t = 0; t < TOOL_COUNT; t++)
    if (IsAttack(Tool(t)) && Usable(Tool(t)) && t != BASEBALL && t != SLAP && t != FLAMETHROWER && t != SYRINGE &&
        t != SUICIDE && t != DYNAMITE)
      melee_only = false;
  // Nearness: the way there (in px of walking), else as the crow flies.
  // Cut off from every enemy (no way leads there): nearer the gap (where a bridge,
  // a tunnel or a box's tool may close it), higher up, and always behind any place a
  // way does lead from.
  auto worth = [&](Vec at, float peril) {
    float way = nav.MsFrom(at, world.walk_speed) * world.walk_speed / 1000;
    float gap = way < 0 ? nav.GapFrom(at) : -1;
    float closer = way >= 0   ? kCloser * way
                   : gap >= 0 ? kCloser * (nav.far * world.walk_speed / 1000 + 400 + gap) + kHigher * (at.y - me.pos.y)
                   : goal >= 0 ? kCloser * world.fighters[goal].pos.Dist(at) : 0;
    float prospect = melee_only && way >= 0 ? std::max(0.f, 1.2f - way / 1000)
                     : melee_only && gap >= 0 ? 0.f // a bat cannot reach across
                     : Prospect(world, me, at, melee_only);
    return kShotWorth * prospect - SeenHurt(Exposure(world, me, at), fear) - peril - closer;
  };
  const float here = worth(me.pos, Peril(world, me, me.pos));
  if (part == WALKS) {
    float way = nav.MsFrom(me.pos, world.walk_speed), gap = way < 0 ? nav.GapFrom(me.pos) : -1;
    reach_note = way >= 0 ? "way " + std::to_string(int(way * world.walk_speed / 1000)) + " px"
                 : gap >= 0 ? "cut off, gap " + std::to_string(int(gap)) + " px"
                 : "no way";
  }
  // `walk`: where it walks to before it flies (me.pos: no walk; `at`: on foot all the
  // way): the boxes on the way, and where it lands, are picked up.
  auto offer = [&](Plan p, Vec at, float gain, Vec walk) {
    float box = walk.Dist(me.pos) > 6 ? BoxesOn(me, me.pos, walk) : 0;
    if (walk.Dist(at) > 6)
      box += BoxesOn(me, at, at);
    gain += 4 * box; // as a box run's utility
    if (box > 0 && p.tactic.find("+box") == std::string::npos)
      p.tactic += "+box";
    if (gain < kMinIdleGain || !nav.Leaves(at, me.pos))
      return;
    p.actor = who;
    p.utility = std::min(gain / 4, kSetupThreshold - 1); // a setup's: below a real blow
    if (gain < kMinGain) { // a small step for the better: only when it is that or passing
      p.utility = 0.05f * gain / kMinGain;
      p.tactic += "+idle";
    }
    p.impact = at;
    Consider(p);
  };
  auto dry = [&](Vec v) { return v.y < std::min(world.water_y, world.flood_y) - 40; }; // and stays so this turn

  // Walking, either way (with a parachute for a big drop).
  if (part == WALKS) {
    for (float dx = 40; dx <= world.WalkReach(world.MoveMs()); dx += std::max(40.f, dx / 4)) // finer near
      for (float dir : { -1.f, 1.f }) {
        Vec end;
        float drop;
        work.Spend(60);
        bool whole = Walkable(world, me, me.pos.x + dir * dx, &end, &drop, Usable(PARACHUTE)); // else as far as it gets
        if (std::fabs(end.x - me.pos.x) < 20 || (!whole && std::fabs(end.x - me.pos.x) < dx - 40) || !dry(end) ||
            (drop > 60 && !Usable(PARACHUTE)))
          continue;
        Plan p;
        p.tactic = "reach-walk";
        p.ends_turn = false; // there, think again
        if (drop > 60) { p.tool = PARACHUTE; p.Select(PARACHUTE); }
        p.Walk(end.x);
        offer(p, end, worth(end, Peril(world, me, end) + PathPeril(world, me, end, drop > 60 ? 0 : drop)) - here - dx * kWalkCost, end); // unhurt under the parachute
      }
    // Where a walk stops either way: a wall to torch through, or a gap to bridge with a girder.
    for (float dir : { -1.f, 1.f }) {
      Vec stop, out;
      float drop;
      bool through = Walkable(world, me, dir > 0 ? world.width - 1.f : 1.f, &stop, &drop);
      work.Spend(int(std::fabs(stop.x - me.pos.x) / 4));
      if (through || std::fabs(stop.x - me.pos.x) > world.WalkReach(world.MoveMs()) - kTorchReach)
        continue;
      Plan p;
      p.ends_turn = false;
      if (std::fabs(stop.x - me.pos.x) > 6)
        p.Walk(stop.x);
      if (Usable(BLOWTORCH) && Tunnel(world, me, stop, dir, &out) && dry(out)) {
        Plan torch = p;
        torch.tool = BLOWTORCH;
        torch.tactic = "reach-torch";
        torch.Select(BLOWTORCH).Face(dir > 0).Aim(TorchLevelAim(me, world.tools[BLOWTORCH].range)).Fire(0).Walk(out.x).Fire(0); // lit, walked through, off
        offer(torch, out, worth(out, Peril(world, me, out) + PathPeril(world, me, stop, drop)) - here -
                          std::fabs(out.x - me.pos.x) * kWalkCost - AmmoCost(BLOWTORCH), out);
      }
      Vec girder;
      if (Usable(CONSTRUCT) && Bridge(world, me, stop, dir, &girder, &out, work) && dry(out)) {
        Plan bridge = p;
        bridge.tool = CONSTRUCT;
        bridge.tactic = "reach-girder";
        bridge.Select(CONSTRUCT).GirderAngle(0).Click(girder).Walk(out.x);
        offer(bridge, out, worth(out, Peril(world, me, out) + PathPeril(world, me, stop, drop)) - here -
                           std::fabs(out.x - me.pos.x) * kWalkCost - AmmoCost(CONSTRUCT), out);
      }
    }
    // Down through a thin floor, under the air hammer.
    if (Usable(AIR_HAMMER)) {
      // As deep as an ammo's jolts dig.
      float feet = me.pos.y + me.h / 2, y = feet, reach = world.tools[AIR_HAMMER].units * kHammerJoltPx;
      while (y - feet < reach && world.Solid(int(me.pos.x), int(y)))
        y += 2;
      Vec below;
      // Held just long enough to break through: a jolt more digs into the floor
      // below, so that must be thick enough to take it (not a shaft into a cave or the sea).
      float jolts = std::ceil((y - feet) / kHammerJoltPx);
      bool floor = false;
      if (y - feet > 4 && y - feet < reach && StandAt(world, me.pos.x, y, me.h, &below) && dry(below)) {
        floor = true;
        for (float d = 2; d <= 2 * kHammerJoltPx && floor; d += 2)
          floor = world.Solid(int(below.x), int(below.y + me.h / 2 + d));
      }
      if (floor) {
        Plan p;
        p.tool = AIR_HAMMER;
        p.tactic = "reach-hammer";
        p.ends_turn = false;
        p.Select(AIR_HAMMER).Hold(HammerHoldMs(jolts));
        offer(p, below, worth(below, Peril(world, me, below)) - here - AmmoCost(AIR_HAMMER), me.pos);
      }
    }
    return;
  }

  // A jump (any of the three, either way), from here or where a walk stops: out of a pit, up a ledge.
  if (part == JUMPS) {
    std::vector<Vec> froms(1, me.pos);
    for (float dir : { -1.f, 1.f }) {
      Vec stop;
      float drop;
      work.Spend(60);
      if (!Walkable(world, me, me.pos.x + dir * std::min(600.f, world.WalkReach(world.MoveMs())), &stop, &drop) &&
          std::fabs(stop.x - me.pos.x) > 6 && drop <= 60)
        froms.push_back(stop);
    }
    static const Step::Kind kJumps[3] = { Step::JUMP, Step::HIGH_JUMP, Step::BACK_JUMP };
    for (Vec from : froms)
      for (int j = 0; j < 3; j++)
        for (bool right : { true, false }) {
          const World::JumpSpec& js = world.jumps[j];
          float wa = right ? js.angle : kPi - js.angle;
          Flight f = Knock(world, who, from, LaunchSpeed(wa, js.strength), work);
          // Unhurt with a margin (or hurt a little, and that counted), well out of the
          // water: a jump is only as sure as its take-off.
          float ms = f.time * 1000 + 1500 + std::fabs(from.x - me.pos.x) / world.walk_speed * 1000;
          int hurt = f.impact_speed > world.safe_fall - 3 ? FallDamage(world, f) + 2 : 0;
          float price = HurtPrice(world, me, hurt);
          if (f.end != Flight::GROUND || price < 0 || ms > world.MoveMs() || !dry(f.pos) ||
              f.pos.Dist(from) < 20)
            continue;
          Plan p;
          p.tactic = hurt ? "reach-jump-down" : "reach-jump";
          p.ends_turn = false;
          if (from.Dist(me.pos) > 6)
            p.Walk(from.x);
          p.Face(right).Jump(kJumps[j]);
          offer(p, f.pos, worth(f.pos, Peril(world, me, f.pos) + price) - here - std::fabs(from.x - me.pos.x) * kWalkCost, from);
        }
    // Or just stepping off the edge where a walk stops (a drop too deep to walk down).
    for (size_t k = 1; k < froms.size(); k++) {
      Vec from = froms[k];
      float dir = from.x > me.pos.x ? 1.f : -1.f;
      Flight f = Knock(world, who, from + Vec(dir * 4, 0), Vec(dir * 1.5f, 0), work);
      int hurt = FallDamage(world, f);
      float price = HurtPrice(world, me, hurt);
      if (f.end != Flight::GROUND || price < 0 || !dry(f.pos) || f.pos.y < from.y + 60 ||
          f.time * 1000 + 1500 + std::fabs(from.x - me.pos.x) / world.walk_speed * 1000 > world.MoveMs())
        continue;
      Plan p;
      p.tactic = "reach-step-off";
      p.ends_turn = false;
      p.Walk((f.pos.x - from.x) * dir > 12 ? f.pos.x : from.x + dir * 12); // on past the edge, to where it lands
      offer(p, f.pos, worth(f.pos, Peril(world, me, f.pos) + price) - here - std::fabs(from.x - me.pos.x) * kWalkCost, from);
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
            offer(p, spot, worth(spot, Peril(world, me, spot)) - here - AmmoCost(GRAPPLE) - kSwingRisk, me.pos);
          }
      }
    return;
  }

  // Cut off in a pit: a crater that opens a walk or a jump out of it. The bazooka
  // fired at the wall where the walk stops, a grenade or a footbomb lobbed at it,
  // dynamite dropped there and fled from; judged by the walks and jumps from where
  // the blast leaves us, over the crater, to a spot beyond the pit nearer the enemy.
  if (part == BLAST_OUT && nav.MsFrom(me.pos, world.walk_speed) < 0 && nav.GapFrom(me.pos) >= 0) {
    const std::vector<bool> pit = nav.Region(me.pos);
    const float gap = nav.GapFrom(me.pos), walk = world.WalkReach(world.MoveMs());
    auto beyond = [&](Vec at) {
      float d;
      int k = nav.Near(at, &d);
      return k >= 0 && (pit.empty() || !pit[k]) && dry(at) &&
             (nav.MsFrom(at, world.walk_speed) >= 0 || nav.GapFrom(at) < gap);
    };
    // The best place beyond the pit `from` is, or the walks and jumps from where a
    // walk stops reach, twice over (down into a crater, then up and out of it).
    auto out = [&](Vec from, Vec* best) {
      float top = -1e9f;
      std::vector<Vec> at(1, from), next;
      for (int round = 0; round <= 2; round++) {
        for (Vec a : at) {
          if (beyond(a)) {
            float w = worth(a, Peril(world, me, a));
            if (w > top) {
              top = w;
              *best = a;
            }
          }
          if (round == 2)
            continue;
          Fighter there = me;
          there.pos = a;
          for (float dir : { -1.f, 1.f }) {
            Vec end;
            float drop;
            Walkable(world, there, a.x + dir * walk, &end, &drop);
            if (end.Dist(a) > Nav::kCol)
              next.push_back(end);
            for (int j = 0; j < 3; j++) {
              const World::JumpSpec& js = world.jumps[j];
              Flight f = Knock(world, who, end, LaunchSpeed(dir > 0 ? js.angle : kPi - js.angle, js.strength), work);
              if (f.end == Flight::GROUND && FallDamage(world, f) == 0 && f.pos.Dist(end) > Nav::kCol)
                next.push_back(f.pos);
            }
          }
        }
        at.swap(next);
        next.clear();
      }
      return top;
    };
    // `at`: where it goes off; `stand`: where we are then.
    auto judge = [&](Tool t, Plan p, Vec at, Vec stand, Vec corner) {
      const ToolSpec& spec = world.tools[t];
      World then = world;
      then.fighters[who].pos = stand;
      Outcome o = Explode(then, at, spec.blast, work);
      int hurt = o.harm[who].damage, worst = 0;
      if (spec.split.count > 0 && spec.split.depth > 0) {
        std::vector<float> frags = Fragments(then, spec, at, corner, spec.timeout, work, who, &worst);
        for (size_t k = 0; k < frags.size(); k++)
          if (world.fighters[k].alive)
            o.Add(world, int(k), int(frags[k] + 0.5f), false);
        hurt = std::max(o.harm[who].damage, worst);
      }
      for (size_t k = 0; k < o.harm.size(); k++)
        if (int(k) != who && o.harm[k].damage > 0 && !world.Enemies(me, world.fighters[k]))
          return; // not through one of ours
      // As the shots judge our life: as if a little nearer (the model is not the engine there).
      float price = HurtPrice(world, me, std::max(hurt, int(spec.blast.DamageAt(std::max(0.f, at.Dist(stand) - 20)))));
      if (price < 0 || 3 * hurt > me.energy || o.harm[who].killed || o.harm[who].drowned)
        return; // at most a third of our life, as a blow that kills no one
      Vec after = o.rest.empty() ? stand : o.rest[who], best;
      Dug crater(world, at, spec.blast.range);
      float top = out(after, &best);
      if (top <= -1e9f)
        return;
      p.tool = t;
      p.tactic = "blast-out";
      p.self_harm = hurt;
      offer(p, at, top - here + kShotWorth - price - AmmoCost(t), me.pos); // out: a turn not sat out
    };
    for (float dir : { -1.f, 1.f }) {
      Vec wall;
      float drop;
      Walkable(world, me, me.pos.x + dir * walk, &wall, &drop);
      bool right = dir > 0;
      // Fired from here, or from as far back from the wall as a walk gets.
      Vec back;
      Walkable(world, me, me.pos.x - dir * walk, &back, &drop);
      std::vector<Vec> stands(1, me.pos);
      if (back.Dist(me.pos) > 6)
        stands.push_back(back);
      for (Vec stand : stands) {
        World there = world;
        there.fighters[who].pos = stand;
        for (Tool t : { BAZOOKA, GRENADE, FOOTBOMB }) {
          if (!Usable(t))
            continue;
          const ToolSpec& spec = world.tools[t];
          // The bazooka at the wall, at the feet, chest and head high; the lobs gently up at it.
          std::vector<std::pair<float, float>> shots;
          if (t == BAZOOKA)
            for (float up : { 0.f, 0.5f, 1.f }) {
              Vec hand = me.Hand(stand, right), aim = wall + Vec(dir * me.w, -up * me.h);
              float wa = std::atan2(aim.y - hand.y, aim.x - hand.x);
              shots.push_back({ right ? wa : kPi - wa, spec.max_strength });
            }
          else
            for (float a : { -0.3f, -0.7f, -1.1f })
              for (float k : { 0.2f, 0.4f })
                shots.push_back({ a, spec.max_strength * k });
          for (const auto& s : shots) {
            float angle = s.first > kPi ? s.first - 2 * kPi : s.first;
            if (-angle < spec.min_angle || -angle > spec.max_angle)
              continue;
            Flight f = Shot(there, spec, who, right, angle, s.second, spec.timeout, work);
            if (f.end == Flight::WATER || f.end == Flight::OUTSIDE || (spec.timeout <= 0 && f.end == Flight::TIMEOUT))
              continue;
            Plan p;
            if (stand.Dist(me.pos) > 6)
              p.Walk(stand.x);
            p.Shoot(t, right, angle, s.second);
            judge(t, p, f.pos, stand, f.corner.x >= 0 ? f.corner : f.pos);
          }
        }
      }
      if (Usable(DYNAMITE)) { // dropped at the wall, then away from it as far as the time after allows
        Fighter there = me;
        there.pos = wall;
        Vec fled;
        Walkable(world, there, wall.x - dir * world.WalkReach(world.after_fire_ms), &fled, &drop);
        Plan p;
        if (wall.Dist(me.pos) > 6)
          p.Walk(wall.x);
        p.Select(DYNAMITE).Face(right).Fire(0).Walk(fled.x);
        judge(DYNAMITE, p, wall, fled, wall);
      }
    }
    return;
  }

  // Teleporting anywhere on the map: onto the top of each column, and into the caves
  // and ledges under it (the way's standing spots, every few columns: a closed map's cells).
  if (part >= TELEPORTS && Usable(TELEPORTATION)) {
    const float x0 = (part - TELEPORTS) * kTeleportStrip, x1 = std::min(world.width - 20.f, x0 + kTeleportStrip);
    std::vector<Vec> spots;
    for (float x = 20 + x0; x < x1; x += 60) {
      Vec spot;
      if (LandingAt(world, x, me.h, &spot))
        spots.push_back(spot);
    }
    for (int c = int(x0) / Nav::kCol + 2; c < int(x1) / Nav::kCol && c < (int)nav.cols.size(); c += 5)
      for (int n : nav.cols[c])
        if (std::none_of(spots.begin(), spots.end(), [&](Vec v) { return v.Dist(nav.at[n]) < 40; }))
          spots.push_back(nav.at[n]);
    for (Vec spot : spots) {
      if (std::fabs(spot.x - me.pos.x) < 100 || !dry(spot) || !TeleportSpot(world, me, &spot))
        continue;
      work.Spend(80 + 40 * int(world.fighters.size())); // its lines to everyone (prospect, exposure)
      Plan p;
      p.tool = TELEPORTATION;
      p.tactic = "reach-teleport";
      p.Select(TELEPORTATION).Click(spot);
      offer(p, spot, worth(spot, Peril(world, me, spot)) - here - AmmoCost(TELEPORTATION), me.pos);
    }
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
        if (!JetpackClear(world, me, spot))
          continue;
        Plan p;
        p.tool = JETPACK;
        p.tactic = "reach-jetpack";
        p.ends_turn = false;
        int tanks = JetpackTanks(world, spot.Dist(me.pos));
        p.Select(JETPACK).Fire(0).FlyTo(spot, world.MoveMs(), tanks);
        offer(p, spot, worth(spot, Peril(world, me, spot)) - here - tanks * AmmoCost(JETPACK), me.pos);
      }
}


int Nav::Near(Vec p, float* d) const
{
  int c = int(p.x) / kCol, best = -1;
  *d = 1e9f;
  for (int k = std::max(0, c - 1); k <= c + 1 && k < (int)cols.size(); k++)
    for (int n : cols[k]) {
      float dn = at[n].Dist(p);
      if (std::fabs(at[n].y - p.y) < 30 && dn < *d) { *d = dn; best = n; }
    }
  return best;
}

float Nav::MsFrom(Vec p, float walk_speed) const
{
  int c = int(p.x) / kCol, best = -1;
  float bd = 1e9f;
  for (int k = std::max(0, c - 1); k <= c + 1 && k < (int)cols.size(); k++)
    for (int n : cols[k]) {
      float d = at[n].Dist(p);
      if (std::fabs(at[n].y - p.y) < 30 && d < bd && ms[n] < 1e8f) { bd = d; best = n; }
    }
  return best < 0 ? -1.f : ms[best] + bd / walk_speed * 1000;
}

float Nav::GapFrom(Vec p) const
{
  float d;
  int n = Near(p, &d);
  if (n >= 0 && n < (int)gap.size())
    return gap[n] < 0 ? -1.f : gap[n] + d;
  // On no spot (a palm's crown, a ledge too narrow to stand on twice): from p itself.
  float g = -1;
  for (int m : linked)
    if (g < 0 || at[m].Dist(p) < g)
      g = at[m].Dist(p);
  return g;
}

std::vector<bool> Nav::Region(Vec p) const
{
  float d;
  int a = Near(p, &d);
  if (a < 0 || out.empty())
    return std::vector<bool>();
  std::vector<bool> seen(out.size());
  std::vector<int> open(1, a);
  seen[a] = true;
  while (!open.empty()) {
    int i = open.back();
    open.pop_back();
    for (int j : out[i])
      if (!seen[j]) {
        seen[j] = true;
        open.push_back(j);
      }
  }
  return seen;
}

bool Nav::Leaves(Vec to, Vec from) const
{
  float d;
  int b = Near(from, &d);
  std::vector<bool> region = Region(to);
  if (region.empty() || b < 0 || region[b])
    return true;
  for (int m : linked)
    if (region[m])
      return true;
  return false;
}

// The way to the enemies, in slices (Reach's first tasks): standing spots a
// column apart (step 0); their links (steps 1..kNavLinkSlices): a walk to the
// next column, and from where walking stops, the three jumps, a step off the
// edge, a tunnel, a bridge; a jetpack hop within a turn's fuel, a teleport
// anywhere for a turn; then (last step) each spot's time to an enemy's side,
// backwards from there (Dijkstra).
void Planner::BuildNav(int who, int step)
{
  if (step == 0)
    NavSpots(who);
  else if (nav.back.size() != nav.at.size() + 1)
    return; // the spots were not laid out (the planner had a blow then)
  else if (step <= kNavLinkSlices)
    for (size_t i = nav.at.size() * (step - 1) / kNavLinkSlices; i < nav.at.size() * step / kNavLinkSlices; i++)
      NavLinks(who, int(i));
  else
    NavWays(who);
}

void Planner::NavSpots(int who)
{
  const Fighter& me = world.fighters[who];
  nav = Nav();
  int bottom = std::min(world.height, int(world.water_y) - 20);
  nav.cols.resize(world.width / Nav::kCol);
  for (size_t c = 0; c < nav.cols.size(); c++) {
    int x = int(c) * Nav::kCol + Nav::kCol / 2;
    for (int y = 1; y < bottom; y++)
      if (world.Solid(x, y) && !world.Solid(x, y - 1)) {
        Vec s(float(x), y - me.h / 2 - 1);
        if (world.Fits(s, 10, me.h - 4)) {
          nav.cols[c].push_back(int(nav.at.size()));
          nav.at.push_back(s);
        }
      }
    work.Spend(bottom / 64);
  }
  nav.back.resize(nav.at.size() + 1); // the last: a teleport's landing, anywhere
}

void Planner::NavLinks(int who, int i)
{
  static const float kJumpWindup = 1500;
  const Fighter& me = world.fighters[who];
  int n = int(nav.at.size()), ncols = int(nav.cols.size());
  auto link = [&](Vec to, float ms) { // to the nearest spot (a column either side)
    int c = int(to.x) / Nav::kCol, best = -1;
    float bd = Nav::kCol * 1.5f;
    for (int k = std::max(0, c - 1); k <= c + 1 && k < ncols; k++)
      for (int m : nav.cols[k])
        if (m != i && std::fabs(nav.at[m].y - to.y) < 20 && nav.at[m].Dist(to) < bd) {
          bd = nav.at[m].Dist(to);
          best = m;
        }
    if (best >= 0)
      nav.back[best].push_back(std::make_pair(i, ms + bd / world.walk_speed * 1000));
    return best >= 0;
  };
  Fighter there = me;
  there.pos = nav.at[i];
  for (float dir : { -1.f, 1.f }) {
    Vec end;
    float drop;
    work.Spend(8);
    if (Walkable(world, there, there.pos.x + dir * Nav::kCol, &end, &drop) && drop <= 60 &&
        link(end, Nav::kCol / world.walk_speed * 1000))
      continue;
    // Walking stops here (or ends on no spot, up a steep step): what else goes on.
    // A jump or a step off the edge: one that hurts a little (a palm's crown to the
    // sand) priced as the hurt.
    for (int j = 0; j < 3; j++) {
      const World::JumpSpec& js = world.jumps[j];
      Flight f = Knock(world, who, there.pos, LaunchSpeed(dir > 0 ? js.angle : kPi - js.angle, js.strength), work);
      float price = f.impact_speed <= world.safe_fall - 3 ? 0 : HurtPrice(world, me, FallDamage(world, f) + 2);
      if (f.end == Flight::GROUND && price >= 0)
        link(f.pos, f.time * 1000 + kJumpWindup + kHurtMs * price);
    }
    Flight off = Knock(world, who, there.pos + Vec(dir * 4, 0), Vec(dir * 1.5f, 0), work);
    float off_price = HurtPrice(world, me, FallDamage(world, off));
    if (off.end == Flight::GROUND && off_price >= 0)
      link(off.pos, off.time * 1000 + 500 + kHurtMs * off_price);
    Vec out, girder;
    if (Usable(BLOWTORCH) && Tunnel(world, me, there.pos, dir, &out))
      link(out, 3000 + 1000 * AmmoCost(BLOWTORCH));
    if (Usable(CONSTRUCT) && Bridge(world, me, there.pos, dir, &girder, &out, work))
      link(out, 3000 + 1000 * AmmoCost(CONSTRUCT));
    // A rope swing from here, hooked ahead and up (one aim: coarse), either push.
    if (Usable(GRAPPLE) && world.turn_ms >= kSwingMs + 6000) {
      const ToolSpec& rope = world.tools[GRAPPLE];
      float angle = std::min(-rope.min_angle, std::max(-rope.max_angle, -65 * kPi / 180));
      Vec anchor;
      if (Hook(world, there.Hand(there.pos, dir > 0), dir > 0 ? angle : kPi - angle, rope.range, &anchor, work))
        for (int push : { -1, 1 })
          for (const Vec& spot : SwingLandings(world, who, anchor, rope.strength * push, work, &there.pos))
            link(spot, kSwingMs + 1000 * (AmmoCost(GRAPPLE) + kSwingRisk / 4));
    }
  }
  if (Usable(JETPACK)) // a hop to any spot its fuel reaches in a turn (open air not checked: coarse)
    for (int m = 0; m < n; m++) {
      float ms = JetpackMs(world, nav.at[i].Dist(nav.at[m]));
      if (m != i && ms < world.turn_ms - 6000)
        nav.back[m].push_back(std::make_pair(i, ms + 2000 + 1000 * JetpackTanks(world, nav.at[i].Dist(nav.at[m])) * AmmoCost(JETPACK)));
    }
  if (Usable(TELEPORTATION)) {
    nav.back[n].push_back(std::make_pair(i, world.turn_ms + 1000 * AmmoCost(TELEPORTATION)));
    nav.back[i].push_back(std::make_pair(n, 0.f));
  }
}

void Planner::NavWays(int who)
{
  const Fighter& me = world.fighters[who];
  size_t n = nav.at.size();
  std::vector<float> ms(n + 1, 1e9f);
  typedef std::pair<float, int> Item;
  std::priority_queue<Item, std::vector<Item>, std::greater<Item>> open;
  for (size_t i = 0; i < n; i++)
    for (const Fighter& e : world.fighters)
      if (e.alive && world.Enemies(me, e) && std::fabs(e.pos.x - nav.at[i].x) < 40 && std::fabs(e.pos.y - nav.at[i].y) < 30) {
        ms[i] = 0;
        open.push(Item(0.f, int(i)));
      }
  while (!open.empty()) {
    Item it = open.top();
    open.pop();
    work.Spend(1);
    if (it.first > ms[it.second])
      continue;
    for (const auto& l : nav.back[it.second])
      if (it.first + l.second < ms[l.first]) {
        ms[l.first] = it.first + l.second;
        open.push(Item(ms[l.first], l.first));
      }
  }
  ms.resize(n);
  nav.ms = ms;
  // Cut off: how near a spot that is not the place gets to one that is (else to an
  // enemy), as the crow flies: a bridge, a tunnel, a box's tool may close the gap in
  // a turn or two. A box is as good: what it brings may. From the others, the walk
  // to the nearest such spot, a px of walking as half a px of gap (Dijkstra): a
  // walk along it gains more than it costs (kWalkCost).
  std::vector<int>& linked = nav.linked;
  linked.clear();
  nav.far = 0;
  for (size_t i = 0; i < n; i++)
    if (ms[i] < 1e8f) {
      linked.push_back(int(i));
      nav.far = std::max(nav.far, ms[i]);
    }
  std::vector<Vec> near;
  for (int m : linked)
    near.push_back(nav.at[m]);
  if (near.empty())
    for (const Fighter& e : world.fighters)
      if (e.alive && world.Enemies(me, e))
        near.push_back(e.pos);
  nav.gap.assign(n, -1.f);
  for (size_t i = 0; i < n && !near.empty(); i++)
    if (ms[i] >= 1e8f) {
      float g = 1e9f;
      for (Vec v : near)
        g = std::min(g, nav.at[i].Dist(v));
      for (const Thing& b : world.things)
        if ((b.kind == Thing::WEAPON_CRATE || b.kind == Thing::MEDKIT) && std::fabs(b.pos.x - nav.at[i].x) < Nav::kCol &&
            std::fabs(b.pos.y - nav.at[i].y) < 30)
          g = 0;
      nav.gap[i] = g;
      open.push(Item(g, int(i)));
      work.Spend(int(near.size() / 64));
    }
  const float kGapPerMs = 0.5f * world.walk_speed / 1000;
  while (!open.empty()) {
    Item it = open.top();
    open.pop();
    work.Spend(1);
    if (it.first > nav.gap[it.second])
      continue;
    for (const auto& l : nav.back[it.second])
      if (size_t(l.first) < n && it.first + l.second * kGapPerMs < nav.gap[l.first]) {
        nav.gap[l.first] = it.first + l.second * kGapPerMs;
        open.push(Item(nav.gap[l.first], l.first));
      }
  }
  nav.out.assign(n + 1, std::vector<int>());
  for (size_t j = 0; j <= n; j++)
    for (const auto& l : nav.back[j])
      nav.out[l.first].push_back(int(j));
  nav.back.clear();
}

} // namespace ai
