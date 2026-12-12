/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 ******************************************************************************
 * The gags table, the situations that trigger them, the rate limiter
 * (see ai_gags.h).
 *****************************************************************************/

#include <algorithm>
#include "ai/ai_gags.h"

// Marks a msgid for xgettext (engine/po: --keyword=N_); translated where shown.
#ifndef N_
#define N_(text) text
#endif

namespace ai {

// ---------------------------------------------------------------------------
// The situation

static int IndexOf(const World& w, Who who)
{
  for (size_t i = 0; i < w.fighters.size(); i++)
    if (w.fighters[i].who == who)
      return int(i);
  return -1;
}

// Walking from the character toward dir, does it reach the water's edge? (x to walk to)
static bool WaterEdge(const World& world, const Fighter& me, float dir, float* x)
{
  Vec pos = me.pos;
  for (int k = 0; k < 50; k++) {
    float nx = pos.x + 4 * dir;
    if (nx < 0 || nx >= world.width)
      return false;
    float ground = world.GroundBelow(Vec(nx, pos.y - 8));
    if (ground >= world.water_y) { *x = nx + 12 * dir; return true; }
    Vec next(nx, ground - me.h / 2 - 1);
    if (next.y < pos.y - 8)
      return false; // a wall
    pos = next;
  }
  return false;
}

Situation Observe(const World& world, const Memory& memory, int me)
{
  Situation s;
  s.world = &world;
  s.memory = &memory;
  s.me = me;
  const Fighter& f = world.fighters[me];
  s.traits = f.traits;
  s.energy = f.energy;
  s.poisoned = f.poisoned > 0;
  s.wind = std::fabs(world.wind);
  s.turn = world.turn;
  int group = world.Group(f);

  float ours = 0, theirs = 0, nearest = 1e9f;
  int mates_alive = 0;
  bool ally_close = false;
  for (size_t i = 0; i < world.fighters.size(); i++) {
    const Fighter& o = world.fighters[i];
    if (!o.alive || int(i) == me)
      continue;
    float d = o.pos.Dist(f.pos);
    if (world.Enemies(f, o)) {
      s.enemies++;
      theirs += o.energy;
      if (d < 150) s.enemies_near++;
      if (d < world.tools[SUICIDE].blast.range * 0.8f) s.enemies_in_blast++;
      if (d < 200 && o.pos.x < f.pos.x) s.enemy_left = true;
      if (d < 200 && o.pos.x >= f.pos.x) s.enemy_right = true;
      if (d < nearest) { nearest = d; s.high_ground = o.pos.y - f.pos.y > 100; }
    } else {
      s.allies++;
      ours += o.energy;
      if (o.who.team == f.who.team) mates_alive++;
      if (d < 300) ally_close = true;
    }
  }
  ours += f.energy;
  s.winning = theirs > 0 && ours > 1.5f * theirs;
  s.losing = theirs > 1.5f * ours;
  s.last_of_team = mates_alive == 0;
  s.last_enemy = s.enemies == 1;
  s.lone_wolf = !ally_close && s.enemies_near > 0 && s.allies > 0;

  Vec end;
  float drop;
  s.trapped = !Walkable(world, f, f.pos.x - 12, &end, &drop) && !Walkable(world, f, f.pos.x + 12, &end, &drop);
  s.water_close = WaterEdge(world, f, -1, &s.water_walk_x) || WaterEdge(world, f, 1, &s.water_walk_x);

  for (const Thing& t : world.things) {
    if ((t.kind != Thing::WEAPON_CRATE && t.kind != Thing::MEDKIT) || std::fabs(t.pos.x - f.pos.x) > 150 || std::fabs(t.pos.y - f.pos.y) > 40)
      continue;
    if (!Walkable(world, f, t.pos.x, &end, &drop) || drop > 40)
      continue;
    s.crate_close = true;
    s.crate_x = t.pos.x;
    for (const Fighter& o : world.fighters)
      if (o.alive && world.Enemies(f, o) && o.pos.Dist(t.pos) < 160)
        s.crate_by_enemy = true;
  }

  // What happened since my side last played (its turn included).
  const TurnRecord* ours_last = memory.LastTurnOfGroup(group);
  s.last = memory.LastTurn();
  int since = ours_last ? ours_last->turn : (s.last ? s.last->turn : 0);
  if (ours_last) {
    int actor = IndexOf(world, ours_last->actor);
    if (ours_last->actor != f.who && actor >= 0 && world.fighters[actor].alive &&
        ours_last->fired && ours_last->damage_to_enemies == 0) {
      s.ally_missed = true;
      s.ally_missed_who = actor;
    }
    s.hurt_myself = ours_last->actor == f.who && ours_last->damage_to_self > 0;
    s.we_killed = ours_last->kills > 0;
    s.big_hit = ours_last->damage_to_enemies >= 60;
  }
  if (s.last && memory.Group(s.last->actor.team) != group && s.last->fired) {
    s.enemy_missed = s.last->damage_to_enemies == 0 && s.last->damage_to_friends == 0 && s.last->damage_to_self == 0;
    s.enemy_blundered = s.last->damage_to_friends + s.last->damage_to_self > 0;
  }
  for (const Hurt& h : memory.Ledger()) {
    if (h.turn < since)
      continue;
    int dealer = IndexOf(world, h.dealer);
    bool dealer_ally = h.dealer.Valid() && memory.Allies(h.dealer.team, f.who.team);
    if (h.victim == f.who && h.dealer != f.who) {
      s.i_was_hit = true;
      s.hit_amount += h.amount;
      s.hit_by = dealer;
      if (dealer_ally) { s.hit_by_friend = true; s.hit_by_friend_who = dealer; }
    } else if (h.fatal && memory.Allies(h.victim.team, f.who.team) && h.victim != f.who && !dealer_ally) {
      s.ally_died = true;
      s.ally_dead = IndexOf(world, h.victim);
      s.ally_killer = dealer;
    } else if (h.fatal && dealer_ally && !memory.Allies(h.victim.team, f.who.team)) {
      s.killed = IndexOf(world, h.victim);
      if (memory.GrudgeAgainst(f.who.team, h.victim) > 30)
        s.avenged = true;
    }
  }
  Targets t = Assess(world, memory, me);
  s.nemesis = t.nemesis;
  s.grudge = t.grudge;
  return s;
}

// ---------------------------------------------------------------------------
// Builders: the gags' plans, all ordinary moves and weapons

static const float kPi = 3.14159265f;

static int Nearest(const Situation& s, bool enemy)
{
  const Fighter& me = s.Me();
  int best = -1;
  float d = 1e9f;
  for (size_t i = 0; i < s.world->fighters.size(); i++) {
    const Fighter& o = s.world->fighters[i];
    if (!o.alive || int(i) == s.me || s.world->Enemies(me, o) != enemy)
      continue;
    if (o.pos.Dist(me.pos) < d) { d = o.pos.Dist(me.pos); best = int(i); }
  }
  return best;
}

// Walk up to a fighter, facing it.
// Walk next to fighter `who` (as close as the ground allows), facing it. Done when
// it ends up within `reach` px of touching it, on about the same level. `at`: where.
static bool WalkUpTo(const Situation& s, int who, Plan& p, bool* right, float reach = 8, Vec* at = nullptr)
{
  const Fighter& me = s.Me();
  const Fighter& o = s.world->fighters[who];
  *right = o.pos.x >= me.pos.x;
  float dir = *right ? 1.f : -1.f;
  float touch = (me.w + o.w) / 2;
  auto close = [&](Vec v) { return std::fabs(o.pos.x - v.x) <= touch + reach && std::fabs(o.pos.y - v.y) < 30 + reach; };
  Vec end = me.pos;
  float drop = 0;
  // From right beside it back towards me, the first spot the ground lets me reach.
  for (float x = o.pos.x - dir * touch; (x - me.pos.x) * dir > 6; x -= dir * 4)
    if (Walkable(*s.world, me, x, &end, &drop) && drop <= 50)
      break;
    else
      end = me.pos;
  if (!close(end))
    return false;
  if (std::fabs(end.x - me.pos.x) > 6)
    p.Walk(end.x);
  if (at)
    *at = end;
  p.Face(*right);
  return true;
}

static bool Kamikaze(const Situation& s, Plan& p) { p.tool = SUICIDE; p.Select(SUICIDE).Fire(0).Wait(FuseWait(*s.world, SUICIDE)); return true; }
static bool Swim(const Situation& s, Plan& p) { p.Walk(s.water_walk_x).Wait(3000); return s.water_close; }
static bool Skip(const Situation& s, Plan& p) { p.tool = SKIP_TURN; p.Select(SKIP_TURN).Fire(0); return s.can(SKIP_TURN); }

static bool Flee(const Situation& s, Plan& p)
{
  const Fighter& me = s.Me();
  int e = Nearest(s, true);
  if (e < 0) return false;
  float dir = s.world->fighters[e].pos.x > me.pos.x ? -1.f : 1.f;
  Vec end;
  float drop;
  for (float dist = 200; dist >= 40; dist -= 40)
    if (Walkable(*s.world, me, me.pos.x + dir * dist, &end, &drop) && drop < 60) {
      p.Walk(end.x);
      return Skip(s, p);
    }
  return false;
}

static bool TeleportAway(const Situation& s, Plan& p)
{
  // The spot farthest from every enemy.
  const World& w = *s.world;
  Vec best;
  float best_d = 0;
  for (int k = 1; k < 12; k++) {
    Vec spot;
    float x = w.width * k / 12.f;
    if (!LandingAt(w, x, s.Me().h, &spot) || !TeleportSpot(w, s.Me(), &spot))
      continue;
    float d = 1e9f;
    for (const Fighter& o : w.fighters)
      if (o.alive && w.Enemies(s.Me(), o))
        d = std::min(d, o.pos.Dist(spot));
    if (d > best_d) { best_d = d; best = spot; }
  }
  if (best_d < 250) return false;
  p.tool = TELEPORTATION;
  p.Select(TELEPORTATION).Click(best);
  return true;
}

static bool SlapMate(const Situation& s, Plan& p)
{
  // A slap, not the bat: a bat can knock a teammate off the map.
  const int who = s.ally_missed_who;
  if (who < 0)
    return false;
  const Fighter& mate = s.world->fighters[who];
  const ToolSpec& spec = s.world->tools[SLAP];
  float reach = MeleeReach(spec);
  bool right;
  Vec stand;
  if (!WalkUpTo(s, who, p, &right, reach, &stand))
    return false;
  // Straight at it, else any angle that reaches it (up a step, down a slope).
  for (int k = 0; k <= 6; k++) {
    float angle = k == 0 ? AimAt(s.Me(), stand, right, mate.pos, spec)
                         : -spec.max_angle + (spec.max_angle - spec.min_angle) * (k - 1) / 5;
    if (SwingHits(s.Me(), stand, right, angle, spec, mate)) {
      p.tool = SLAP;
      p.Select(SLAP).Face(right).Aim(angle).Fire(0);
      return true;
    }
  }
  return false;
}

static bool ShootSky(const Situation& s, Plan& p)
{
  const ToolSpec& gun = s.world->tools[GUN];
  p.tool = GUN;
  p.Select(GUN).Face(s.Me().pos.x < s.world->width / 2).Aim(-gun.max_angle).Fire(0).Wait(1000).Fire(0);
  return true;
}

static bool Dance(const Situation&, Plan& p)
{
  p.Wait(800).Jump(Step::JUMP).Wait(900).Jump(Step::BACK_JUMP).Wait(900).Jump(Step::JUMP);
  return true;
}

static bool Backflip(const Situation&, Plan& p) { p.Wait(800).Jump(Step::BACK_JUMP).Wait(1000).Jump(Step::BACK_JUMP); return true; }
static bool Hop(const Situation&, Plan& p) { p.Wait(600).Jump(Step::BACK_JUMP); return true; }

static bool Moonwalk(const Situation& s, Plan& p)
{
  const Fighter& me = s.Me();
  Vec end;
  float drop;
  bool right = s.world->width / 2 > me.pos.x;
  if (!Walkable(*s.world, me, me.pos.x + (right ? 30.f : -30.f), &end, &drop) || drop > 20)
    return false;
  p.Wait(800).Face(!right).Walk(end.x);
  return true;
}

static bool GrabCrate(const Situation& s, Plan& p)
{
  p.ends_turn = false; // then think again: the crate's contents may help
  p.Walk(s.crate_x);
  return true;
}

static bool MineGift(const Situation& s, Plan& p)
{
  int e = Nearest(s, true);
  bool right;
  if (e < 0 || s.world->fighters[e].pos.Dist(s.Me().pos) > 160 || !WalkUpTo(s, e, p, &right))
    return false;
  p.tool = MINE;
  p.Select(MINE).Fire(0).Walk(s.Me().pos.x);
  return true;
}

static bool DynamiteHug(const Situation& s, Plan& p)
{
  int e = Nearest(s, true);
  bool right;
  if (e < 0 || s.world->fighters[e].pos.Dist(s.Me().pos) > 80 || !WalkUpTo(s, e, p, &right))
    return false;
  p.tool = DYNAMITE;
  p.Select(DYNAMITE).Fire(0).Wait(6000);
  return true;
}

static bool MoonParty(const Situation&, Plan& p)
{
  p.tool = LOWGRAV;
  p.ends_turn = false;
  p.Select(LOWGRAV).Fire(0).Wait(300).Jump(Step::HIGH_JUMP).Wait(1800).Jump(Step::HIGH_JUMP).Wait(1800);
  return true;
}

static bool Tarzan(const Situation& s, Plan& p)
{
  // Rope to the ceiling (if there is one close above), swing, let go.
  const Fighter& me = s.Me();
  if (s.world->ClearLine(me.pos, me.pos + Vec(0, -300)))
    return false;
  p.tool = GRAPPLE;
  p.ends_turn = false;
  p.Select(GRAPPLE).Face(true).Aim(-1.4f).Fire(0).Wait(1500).Fire(0).Wait(1500);
  return true;
}

static bool JetpackShow(const Situation& s, Plan& p)
{
  const Fighter& me = s.Me();
  Vec up = me.pos + Vec(0, -110);
  if (!s.world->ClearLine(me.pos, up))
    return false;
  p.tool = JETPACK;
  p.ends_turn = false;
  p.Select(JETPACK).Fire(0).FlyTo(up, 2500).Wait(1500);
  return true;
}

static bool Geronimo(const Situation& s, Plan& p)
{
  int e = Nearest(s, true);
  if (e < 0) return false;
  p.tool = PARACHUTE;
  p.ends_turn = false;
  p.Select(PARACHUTE).Face(s.world->fighters[e].pos.x > s.Me().pos.x).Jump(Step::HIGH_JUMP).Wait(3000);
  return true;
}

// ---------------------------------------------------------------------------
// Triggers

static bool Hopeless(const Situation& s) { return s.energy <= 25 && (s.losing || s.last_of_team || s.enemies_near >= 2); }

// ---------------------------------------------------------------------------
// The table. Chances are per opportunity, times (0.5 + affinity trait).

#define NONE NO_TOOL
const Gag kGags[] = {
  // --- Hopeless spots
  { "kamikaze", ON_TURN, REPLACE,
    [](const Situation& s) { return Hopeless(s) && s.enemies_in_blast >= 1 && s.can(SUICIDE); },
    DRAMA, .35f, 99, 2, Kamikaze, NONE,
    { N_("If I go, %s comes with me!"), N_("Tell my mother I was brave!"), N_("BANZAAAI!") } },
  { "tragic-swim", ON_TURN, REPLACE,
    [](const Situation& s) { return s.energy <= 15 && s.water_close && s.enemies_near >= 1 && s.enemies > 1; },
    DRAMA, .30f, 99, 1, Swim, NONE,
    { N_("Goodbye, cruel world!"), N_("I'll be at the bottom of the sea. Don't wait up."), N_("I regret nothing! Well, some things.") } },
  { "white-flag", ON_TURN, REPLACE,
    [](const Situation& s) { return s.losing && s.turn > 10 && s.enemies >= s.allies + 3; },
    COWARDICE, .25f, 99, 1, Skip, NONE,
    { N_("White flag! White flag!"), N_("Can we talk about this?"), N_("I surrender! ...Psych! No, really, I surrender.") } },
  { "last-stand-speech", ON_TURN, SAY,
    [](const Situation& s) { return s.last_of_team && s.enemies >= 2; },
    DRAMA, .50f, 99, 1, nullptr, NONE,
    { N_("Just me, then. Good."), N_("I'll take you all on!"), N_("They'll write songs about this.") } },
  { "flesh-wound", ON_TURN, SAY,
    [](const Situation& s) { return s.energy <= 10 && s.enemies > 0; },
    DRAMA, .40f, 20, 2, nullptr, NONE,
    { N_("It's only a flesh wound!"), N_("I've had worse. Not much worse."), N_("Still standing. Mostly.") } },
  { "trapped", ON_TURN, SAY,
    [](const Situation& s) { return s.trapped; },
    DRAMA, .35f, 15, 2, nullptr, NONE,
    { N_("Well, this is cozy."), N_("Anyone got a shovel?"), N_("I'm not stuck. I'm resting.") } },
  // --- Cowards
  { "tactical-retreat", ON_TURN, REPLACE,
    [](const Situation& s) { return s.enemies_near >= 1 && s.energy < 60 && !s.trapped; },
    COWARDICE, .30f, 8, 3, Flee, NONE,
    { N_("Tactical retreat!"), N_("Nope. Nope nope nope."), N_("I left the oven on!") } },
  { "beam-me-out", ON_TURN, REPLACE,
    [](const Situation& s) { return s.enemies_near >= 2 && s.can(TELEPORTATION); },
    COWARDICE, .30f, 10, 2, TeleportAway, NONE,
    { N_("Beam me out of here!"), N_("Somewhere else. Anywhere else."), N_("Bye!") } },
  { "nervous-hop", ON_TURN, FLAVOUR,
    [](const Situation& s) { return s.enemies_near >= 2; },
    COWARDICE, .25f, 8, 3, Hop, NONE,
    { N_("Eep!"), N_("Too close, too close!"), N_("Personal space, people!") } },
  // --- Teammates
  { "slap-the-misser", ON_TURN, REPLACE,
    [](const Situation& s) { return s.ally_missed && s.ally_missed_who >= 0 && s.can(SLAP) &&
                                    s.world->fighters[s.ally_missed_who].pos.Dist(s.Me().pos) < 200; },
    AGGRESSION, .40f, 8, 2, SlapMate, NONE,
    { N_("Wake up, %s!"), N_("That's for missing, %s."), N_("Aim with your eyes OPEN, %s!") } },
  { "avenge-the-fallen", ON_TURN, SAY,
    [](const Situation& s) { return s.ally_died && s.ally_killer >= 0 && s.world->fighters[s.ally_killer].alive; },
    LOYALTY, .50f, 6, 3, nullptr, NONE,
    { N_("This one's for %s!"), N_("For %s!"), N_("%s, I will avenge you!") } },
  // --- Show-offs
  { "victory-dance", ON_TURN, FLAVOUR,
    [](const Situation& s) { return s.we_killed || s.big_hit; },
    SHOWMANSHIP, .40f, 6, 3, Dance, NONE,
    { N_("Who's next?"), N_("Did you see that? DID YOU SEE THAT?"), N_("Flawless!") } },
  { "backflip", ON_TURN, FLAVOUR,
    [](const Situation& s) { return s.winning && s.turn > 6; },
    SHOWMANSHIP, .20f, 10, 2, Backflip, NONE,
    { N_("Ta-da!"), N_("And the crowd goes wild!"), N_("Style points!") } },
  { "moonwalk", ON_TURN, FLAVOUR,
    [](const Situation& s) { return s.winning && s.enemies_near == 0; },
    SHOWMANSHIP, .20f, 12, 1, Moonwalk, NONE,
    { N_("Smooth."), N_("Hee-hee!"), N_("Too cool for this battlefield.") } },
  { "crate-snatch", ON_TURN, REPLACE,
    [](const Situation& s) { return s.crate_close && s.crate_by_enemy; },
    SHOWMANSHIP, .50f, 6, 2, GrabCrate, NONE,
    { N_("Thanks for keeping it warm, %s!"), N_("Finders keepers!"), N_("Mine! All mine!") } },
  { "high-ground", ON_TURN, SAY,
    [](const Situation& s) { return s.high_ground; },
    SHOWMANSHIP, .30f, 12, 2, nullptr, NONE,
    { N_("It's over, %s! I have the high ground!"), N_("Nice view from up here."), N_("Look up, %s. No, higher.") } },
  { "moon-party", ON_TURN, REPLACE,
    [](const Situation& s) { return s.can(LOWGRAV) && s.turn > 6 && s.enemies_near == 0; },
    SHOWMANSHIP, .20f, 99, 1, MoonParty, NONE,
    { N_("One small hop for me..."), N_("Wheee!"), N_("Gravity is for losers.") } },
  { "tarzan", ON_TURN, REPLACE,
    [](const Situation& s) { return s.can(GRAPPLE) && s.enemies_near == 0; },
    SHOWMANSHIP, .15f, 99, 1, Tarzan, NONE,
    { N_("Aaa-AAA-aaah!"), N_("Swing time!"), N_("Me Tarzan. You toast.") } },
  { "jetpack-showoff", ON_TURN, REPLACE,
    [](const Situation& s) { return s.can(JETPACK) && s.enemies_near == 0 && s.turn > 4; },
    SHOWMANSHIP, .15f, 99, 1, JetpackShow, NONE,
    { N_("Look, Ma, no legs!"), N_("Up, up and away!"), N_("Who needs stairs?") } },
  { "geronimo", ON_TURN, REPLACE,
    [](const Situation& s) { return s.high_ground && s.can(PARACHUTE); },
    DRAMA, .25f, 99, 1, Geronimo, NONE,
    { N_("Geronimo!"), N_("Coming for you, %s!"), N_("Mind your heads!") } },
  // --- Tool whims: the planner favours a tool; said only if it is used
  { "pyromania", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(FLAMETHROWER) && s.enemies_near >= 1; },
    PYROMANIA, .50f, 6, 3, nullptr, FLAMETHROWER,
    { N_("Let it burn!"), N_("Smells like victory. And burnt fur."), N_("Hot hot hot!") } },
  { "fire-in-the-hole", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(DYNAMITE) && s.enemies_near >= 1; },
    PYROMANIA, .35f, 6, 3, nullptr, DYNAMITE,
    { N_("Fire in the hole!"), N_("Boom time!"), N_("Hold this for me, %s.") } },
  { "overkill", ON_TURN, BIAS,
    [](const Situation& s) { if (!s.can(AIR_ATTACK) || !s.world->open_sky) return false;
                             for (const Fighter& f : s.world->fighters) if (f.alive && s.world->Enemies(s.Me(), f) && f.energy <= 30) return true;
                             return false; },
    SHOWMANSHIP, .30f, 99, 1, nullptr, AIR_ATTACK,
    { N_("Overkill is underrated."), N_("Four bombs for one %s. Seems fair."), N_("Air support, if you please.") } },
  { "batter-up", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(BASEBALL) && s.enemies_near >= 1; },
    AGGRESSION, .35f, 6, 2, nullptr, BASEBALL,
    { N_("Batter up!"), N_("Home run, %s!"), N_("Fore!") } },
  { "sniper-pride", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(SNIPE_RIFLE) && s.enemies_near == 0; },
    CUNNING, .30f, 8, 1, nullptr, SNIPE_RIFLE,
    { N_("Hold still, %s."), N_("One shot. One... well, one shot."), N_("Breathe in. Breathe out. Bang.") } },
  { "doctor-is-in", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(SYRINGE) && s.enemies_near >= 1; },
    CUNNING, .30f, 8, 2, nullptr, SYRINGE,
    { N_("Time for your shot, %s."), N_("This won't hurt a bit. It will, actually."), N_("Say aaah!") } },
  { "release-the-gnu", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(GNU) && s.enemies > 0; },
    SHOWMANSHIP, .35f, 99, 1, nullptr, GNU,
    { N_("Release the gnu!"), N_("Stampede!"), N_("Go, my horned friend!") } },
  { "stinky", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(POLECAT) && s.enemies > 0; },
    SHOWMANSHIP, .35f, 99, 1, nullptr, POLECAT,
    { N_("Smell ya later, %s!"), N_("Pee-yew!"), N_("Who let the polecat out?") } },
  { "fly-my-pretty", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(SUPERTUX) && s.enemies > 0; },
    DRAMA, .35f, 99, 1, nullptr, SUPERTUX,
    { N_("Fly, my pretty!"), N_("To the rescue!"), N_("Penguin power!") } },
  { "heads-up", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(ANVIL) && s.world->open_sky && s.enemies > 0; },
    SHOWMANSHIP, .35f, 99, 1, nullptr, ANVIL,
    { N_("Heads up, %s!"), N_("Special delivery!"), N_("Gravity's a killer.") } },
  { "party-time", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(DISCO_GRENADE) && s.enemies > 0; },
    SHOWMANSHIP, .35f, 99, 1, nullptr, DISCO_GRENADE,
    { N_("Party time!"), N_("Everybody dance now!"), N_("Disco never dies!") } },
  { "boing", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(BOUNCE_BALL) && s.enemies > 0; },
    SHOWMANSHIP, .30f, 99, 1, nullptr, BOUNCE_BALL,
    { N_("Boing!"), N_("Catch, %s!"), N_("Bouncy bouncy!") } },
  { "wall-builder", ON_TURN, BIAS,
    [](const Situation& s) { return s.can(CONSTRUCT) && s.enemies_near == 0 && s.energy < 60; },
    CAUTION, .30f, 10, 1, nullptr, CONSTRUCT,
    { N_("Building a wall. %s will pay for it."), N_("Safety first."), N_("Good fences make good neighbours.") } },
  { "rage-at-the-sky", ON_TURN, REPLACE,
    [](const Situation& s) { return s.losing && s.can(GUN) && s.last && s.last->damage_to_enemies == 0 && s.enemies_near == 0 && s.turn > 8; },
    RECKLESSNESS, .20f, 99, 1, ShootSky, NONE,
    { N_("WHY?!"), N_("Stupid sky! Stupid wind!"), N_("I hate everything!") } },
  { "mine-gift", ON_TURN, REPLACE,
    [](const Situation& s) { return s.can(MINE) && s.enemies_near >= 1 && s.energy > 40; },
    CUNNING, .25f, 10, 2, MineGift, NONE,
    { N_("A little gift for you, %s."), N_("Don't move. Seriously."), N_("Watch your step!") } },
  { "dynamite-hug", ON_TURN, REPLACE,
    [](const Situation& s) { return s.can(DYNAMITE) && s.energy <= 30 && s.enemies_near >= 1; },
    RECKLESSNESS, .30f, 99, 1, DynamiteHug, NONE,
    { N_("Hug me, %s!"), N_("Group hug!"), N_("I brought a present!") } },
  // --- Moods at turn start
  { "first-words", ON_TURN, SAY,
    [](const Situation& s) { return s.turn < 3; },
    DRAMA, .40f, 99, 1, nullptr, NONE,
    { N_("Let's do this!"), N_("Today is a good day to explode."), N_("I've got a bad feeling about this.") } },
  { "poisoned", ON_TURN, SAY,
    [](const Situation& s) { return s.poisoned; },
    DRAMA, .40f, 10, 2, nullptr, NONE,
    { N_("I don't feel so good..."), N_("Is it hot in here, or is it the poison?"), N_("Why is everything green?") } },
  { "windy", ON_TURN, SAY,
    [](const Situation& s) { return s.wind > 70; },
    CAUTION, .30f, 15, 2, nullptr, NONE,
    { N_("Who ordered this wind?!"), N_("Bah. Wind."), N_("Hold on to your helmets!") } },
  { "lone-wolf", ON_TURN, SAY,
    [](const Situation& s) { return s.lone_wolf; },
    DRAMA, .30f, 12, 1, nullptr, NONE,
    { N_("Alone again. Naturally."), N_("Where is everybody?"), N_("Backup would be nice.") } },
  { "are-we-there-yet", ON_TURN, SAY,
    [](const Situation& s) { return s.turn > 40; },
    SHOWMANSHIP, .20f, 99, 1, nullptr, NONE,
    { N_("Are we there yet?"), N_("I'm getting old here."), N_("Wake me up when it's over.") } },
  // --- Reactions, after any turn
  { "meant-to-do-that", ON_EVENT, SAY,
    [](const Situation& s) { return s.hurt_myself && s.Me().alive; },
    SHOWMANSHIP, .60f, 6, 3, nullptr, NONE,
    { N_("I meant to do that."), N_("All part of the plan."), N_("Ow. Tactical ow.") } },
  { "watch-it", ON_EVENT, SAY,
    [](const Situation& s) { return s.hit_by_friend && s.Me().alive; },
    GRUDGE, .50f, 6, 3, nullptr, NONE,
    { N_("Watch it, %s!"), N_("Whose side are you on, %s?"), N_("I'll remember that, %s.") } },
  { "mourn", ON_EVENT, SAY,
    [](const Situation& s) { return s.ally_died && s.ally_dead >= 0; },
    LOYALTY, .45f, 4, 4, nullptr, NONE,
    { N_("Noooo! %s!"), N_("Rest in pieces, %s."), N_("%s... they were two days from retirement!") } },
  { "missed-me", ON_EVENT, SAY,
    [](const Situation& s) { return s.enemy_missed && s.enemies_near >= 1; },
    SHOWMANSHIP, .30f, 8, 3, nullptr, NONE,
    { N_("Ha! Missed me!"), N_("Is that all you've got?"), N_("My grandma shoots better, %s.") } },
  { "do-it-again", ON_EVENT, SAY,
    [](const Situation& s) { return s.enemy_blundered; },
    SHOWMANSHIP, .45f, 8, 3, nullptr, NONE,
    { N_("Ha ha! Do it again!"), N_("Nice shot... for us!"), N_("We couldn't have done it better.") } },
  { "ouch", ON_EVENT, SAY,
    [](const Situation& s) { return s.i_was_hit && s.hit_amount >= 40 && s.Me().alive; },
    DRAMA, .40f, 6, 3, nullptr, NONE,
    { N_("My spleen!"), N_("That's gonna leave a mark."), N_("Ow ow ow ow ow.") } },
  { "teamwork", ON_EVENT, SAY,
    [](const Situation& s) { return s.killed >= 0 && s.last && s.last->actor != s.Me().who && s.Me().alive; },
    LOYALTY, .30f, 8, 3, nullptr, NONE,
    { N_("Nice one!"), N_("Teamwork!"), N_("Bye bye, %s!") } },
  { "sit-down", ON_EVENT, SAY,
    [](const Situation& s) { return s.killed >= 0 && s.last && s.last->actor == s.Me().who; },
    SHOWMANSHIP, .45f, 6, 3, nullptr, NONE,
    { N_("Next!"), N_("Sit down, %s."), N_("And stay down, %s!") } },
  { "revenge-served", ON_EVENT, SAY,
    [](const Situation& s) { return s.avenged && s.killed >= 0; },
    GRUDGE, .70f, 4, 3, nullptr, NONE,
    { N_("That's for what you did, %s!"), N_("Revenge is a dish best served explosive."), N_("We're even now, %s.") } },
  { "whimper", ON_EVENT, SAY,
    [](const Situation& s) { return s.enemies_near >= 2 && s.Me().alive && s.energy < 50; },
    COWARDICE, .25f, 10, 2, nullptr, NONE,
    { N_("Mommy..."), N_("I want to go home."), N_("Can someone else have my turn?") } },
  { "not-dead-yet", ON_EVENT, SAY,
    [](const Situation& s) { return s.losing && s.Me().alive && s.turn > 10; },
    DRAMA, .15f, 20, 1, nullptr, NONE,
    { N_("We're not dead yet!"), N_("Comeback time!"), N_("This is fine.") } },
  { "too-easy", ON_EVENT, SAY,
    [](const Situation& s) { return s.winning && s.Me().alive && s.turn > 8; },
    SHOWMANSHIP, .15f, 20, 1, nullptr, NONE,
    { N_("This is too easy."), N_("Is that all of you?"), N_("Yawn.") } },
};
#undef NONE
const int kGagCount = sizeof(kGags) / sizeof(kGags[0]);

const char* const kVowLines[] = {
  N_("You'll pay for this, %s!"),     // the character
  N_("%s... I will find you."),
  N_("Remember my name, %s!"),
  N_("All of %s will pay for this!"), // the team, once its character is gone
  N_("Nothing personal, %s. Actually, it is personal."), // the player
};
const int kVowLineCount = sizeof(kVowLines) / sizeof(kVowLines[0]);

const char* const kVowKeptLines[] = {
  N_("Told you you'd pay, %s."),
  N_("I said I'd find you, %s."),
  N_("A promise is a promise, %s."),
  N_("Now we're even, %s."),
};
const int kVowKeptLineCount = sizeof(kVowKeptLines) / sizeof(kVowKeptLines[0]);

const char* const kReplanLines[] = {
  N_("Huh?"), N_("Plan B!"), N_("Improvising!"), N_("That wasn't supposed to happen."), N_("Fine, new plan."),
};
const int kReplanLineCount = sizeof(kReplanLines) / sizeof(kReplanLines[0]);

const char* const kGraveStartLines[] = {
  N_("Dig, dig, dig... this one's for you, %s."),
  N_("Mind your step, %s."),
  N_("I'm making you a nice little hole, %s."),
  N_("Gravity is my friend, %s. Not yours."),
};
const int kGraveStartLineCount = sizeof(kGraveStartLines) / sizeof(kGraveStartLines[0]);

const char* const kGravePayoffLines[] = {
  N_("Told you I was digging, %s."),
  N_("Rest in pit, %s."),
  N_("All according to plan."),
  N_("And THAT is why I dug a hole."),
};
const int kGravePayoffLineCount = sizeof(kGravePayoffLines) / sizeof(kGravePayoffLines[0]);

const std::vector<const char*>& Lines()
{
  static std::vector<const char*> lines;
  if (lines.empty()) {
    for (int g = 0; g < kGagCount; g++)
      for (const char* l : kGags[g].lines)
        if (l) lines.push_back(l);
    for (int v = 0; v < kVowLineCount; v++)
      lines.push_back(kVowLines[v]);
    for (int v = 0; v < kReplanLineCount; v++)
      lines.push_back(kReplanLines[v]);
    for (int v = 0; v < kGraveStartLineCount; v++)
      lines.push_back(kGraveStartLines[v]);
    for (int v = 0; v < kGravePayoffLineCount; v++)
      lines.push_back(kGravePayoffLines[v]);
    for (int v = 0; v < kVowKeptLineCount; v++)
      lines.push_back(kVowKeptLines[v]);
  }
  return lines;
}

int LineIndex(const char* line)
{
  const std::vector<const char*>& l = Lines();
  for (size_t i = 0; i < l.size(); i++)
    if (l[i] == line)
      return int(i);
  return -1;
}

// ---------------------------------------------------------------------------
// The rate limiter

static int Key(int character_key) { return std::max(0, std::min(character_key, 255)); }

void Director::Reset()
{
  next_turn = 0;
  fired.assign(kGagCount, 0);
  last.assign(kGagCount, std::vector<int>(256, -1000));
}

bool Director::Ready(const Gag& g, const Situation& s, int key) const
{
  int i = int(&g - kGags);
  bool shown = Shown(g.id);
  if (fired.empty() || s.turn - last[i][Key(key)] < g.cooldown ||
      (!shown && (s.turn < next_turn || fired[i] >= g.per_game)))
    return false;
  return g.when(s);
}

void Director::Fired(const Gag& g, int turn, int key)
{
  int i = int(&g - kGags);
  fired[i]++;
  last[i][Key(key)] = turn;
  next_turn = turn + kGagSpacing;
}

void Director::Mute(const char* id, int turn, int key)
{
  for (int i = 0; i < kGagCount; i++)
    if (std::string(kGags[i].id) == id)
      last[i][Key(key)] = turn;
}

bool Director::Shown(const char* id) const
{
  return !forced.empty() && ("," + forced + ",").find("," + std::string(id) + ",") != std::string::npos;
}

Director::Choice Director::Pick(const Situation& s, Moment moment, const Roll& roll, int key)
{
  Choice c;
  if (fired.empty())
    Reset();
  // The gags being shown off first and for sure, then each ready gag gets its
  // chance, in an order that starts at a random row.
  int start = int(roll() * kGagCount);
  for (int k = -kGagCount; k < kGagCount; k++) {
    const Gag& g = kGags[k < 0 ? k + kGagCount : (start + k) % kGagCount];
    if ((k < 0) != Shown(g.id) || g.moment != moment || !Ready(g, s, key))
      continue;
    if (k >= 0 && roll() >= g.chance * (0.5f + s.traits[g.affinity]))
      continue;
    int lines = 0;
    while (lines < 3 && g.lines[lines]) lines++;
    c.gag = &g;
    c.line = LineIndex(g.lines[std::min(lines - 1, int(roll() * lines))]);
    c.subject = Subject(g, s);
    return c;
  }
  return c;
}

std::string Subject(const Gag& g, const Situation& s)
{
  const World& w = *s.world;
  auto name = [&](int i) { return i >= 0 ? w.fighters[i].name : std::string(); };
  std::string id = g.id;
  if (id == "slap-the-misser") return name(s.ally_missed_who);
  if (id == "avenge-the-fallen" || id == "mourn") return name(s.ally_dead);
  if (id == "watch-it") return name(s.hit_by_friend_who);
  if (id == "sit-down" || id == "teamwork" || id == "revenge-served") return name(s.killed);
  if (s.nemesis >= 0) return name(s.nemesis);
  return name(Nearest(s, true));
}

bool Perform(const Gag& g, const Situation& s, Plan& plan)
{
  if (!g.build)
    return true;
  Plan p;
  p.actor = s.me;
  p.tactic = std::string("gag:") + g.id;
  if (!g.build(s, p))
    return false;
  if (g.act == FLAVOUR) {
    plan.steps.insert(plan.steps.end(), p.steps.begin(), p.steps.end());
    return true;
  }
  p.utility = 0;
  plan = p;
  return true;
}

} // namespace ai
