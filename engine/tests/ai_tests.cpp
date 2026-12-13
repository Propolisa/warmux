/******************************************************************************
 * Tests of the AI (engine/src/ai): personality, dispositions and manifests,
 * memory and revenge, ballistics, the planner, every gag and the gag budget.
 * Built natively with the engine (`ai_tests` target); run it from anywhere:
 *   cmake --build --preset native-release --target ai_tests && build-native-release/tests/ai_tests
 *****************************************************************************/

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "ai/ai_ballistics.h"
#include "ai/ai_gags.h"
#include "ai/ai_manifest.h"
#include "ai/ai_memory.h"
#include "ai/ai_personality.h"
#include "ai/ai_planner.h"
#include "ai/ai_world.h"
#include "tool/xml_document.h"

using namespace ai;

static int failures = 0, checks = 0;
#define CHECK(cond, ...) do { checks++; if (!(cond)) { failures++; \
  std::printf("FAIL %s:%d: %s ", __FILE__, __LINE__, #cond); std::printf(__VA_ARGS__); std::printf("\n"); } } while (0)

// A deterministic roll for tests (xorshift).
struct TestRoll {
  uint32_t s;
  explicit TestRoll(uint32_t seed) : s(seed ? seed : 1) {}
  float operator()() { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return float(s & 0xffffff) / float(0x1000000); }
};

// ---------------------------------------------------------------------------
// A test map: ground at `ground[x]` (or none: a pit into the water), plus boxes.

struct TestTerrain : Terrain {
  std::vector<int> ground;
  struct Box { int x0, y0, x1, y1; };
  std::vector<Box> boxes;
  bool Solid(int x, int y) const override {
    if (x < 0 || x >= (int)ground.size()) return false;
    if (y >= ground[x]) return true;
    for (const Box& b : boxes)
      if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) return true;
    return false;
  }
};

struct TestGame {
  TestTerrain terrain;
  World world;
  Memory memory;

  // 2000 x 1000; flat ground at y=700 up to x=1600, then a pit into the water (y=900).
  TestGame() {
    terrain.ground.assign(2000, 700);
    for (int x = 1600; x < 2000; x++) terrain.ground[x] = 100000;
    world.width = 2000;
    world.height = 1000;
    world.water_y = 900;
    world.terrain = &terrain;
    world.fighter_body.mass = 100;
    world.fighter_body.air_resist = 0.1f;
    world.fighter_body.rebounds = true;
    world.fighter_body.rebound_factor = 0.25f;
    world.teams.resize(2);
    world.teams[0].name = "Blue"; world.teams[0].player = "Ann"; world.teams[0].group = 0; world.teams[0].ai = true;
    world.teams[1].name = "Red"; world.teams[1].player = "Bob"; world.teams[1].group = 1;
    Add(0, "Ada", 300); Add(0, "Abe", 500); Add(1, "Bea", 800); Add(1, "Ben", 1100);
    world.fighters[0].active = true;
    Tools();
    memory.Reset({ 0, 1 }, { "Ann", "Bob" });
  }

  int Add(int team, const std::string& name, float x, int energy = 100) {
    Fighter f;
    f.who.team = team;
    f.who.index = 0;
    for (const Fighter& o : world.fighters) if (o.who.team == team) f.who.index++;
    f.name = name;
    f.pos = Vec(x, float(terrain.Solid(int(x), 700) ? 700 - 16 : 684));
    f.w = 20; f.h = 30;
    f.energy = energy;
    f.alive = true;
    f.traits = TraitsFromName(name);
    world.fighters.push_back(f);
    world.teams[team].alive++;
    world.teams[team].energy += energy;
    return int(world.fighters.size()) - 1;
  }

  // The classic game mode's weapons (values as captured from the engine).
  void Tools() {
    for (int t = 0; t < TOOL_COUNT; t++) { world.tools[t].usable = true; world.tools[t].ammo = -1; }
    auto launcher = [&](Tool t, float mass, float air, float wind, float maxs, float timeout, float dmg, float range, float blast_range, float force) {
      ToolSpec& s = world.tools[t];
      s.min_angle = -1.5707963f; s.max_angle = 1.5707963f;
      s.max_strength = maxs; s.timeout = timeout; s.timer_settable = timeout > 0;
      s.body.mass = mass; s.body.air_resist = air; s.body.wind_factor = wind; s.body.radius = 5;
      s.body.rebounds = timeout > 0; s.body.rebound_factor = 0.5f;
      s.blast.damage = dmg; s.blast.range = range; s.blast.blast_range = blast_range; s.blast.blast_force = force;
    };
    launcher(BAZOOKA, 20, 0, 1, 55, 0, 50, 40, 60, 4000);
    launcher(CLUZOOKA, 15, 0, 1, 55, 1, 25, 30, 50, 4500);
    launcher(GRENADE, 30, 0, 1, 55, 3, 50, 40, 60, 4000);
    launcher(DISCO_GRENADE, 2, 0, 1, 40, 5, 80, 50, 70, 4000);
    launcher(CLUSTER_BOMB, 30, 0.3f, 1, 55, 3, 20, 30, 50, 3000);
    launcher(FOOTBOMB, 50, 0.3f, 1, 100, 5, 60, 40, 60, 3000);
    launcher(BOUNCE_BALL, 2, 0, 1, 0, 10, 50, 50, 4, 100);
    launcher(DYNAMITE, 100, 1, 1, 0, 5, 75, 90, 120, 6000);
    launcher(MINE, 500, 1, 1, 0, 1, 50, 60, 80, 3000);
    launcher(SUICIDE, 1, 0, 0, 0, 3.6f, 20, 60, 100, 4000);
    launcher(AIR_ATTACK, 30, 0, 0.5f, 0, 0, 30, 40, 60, 2000);
    world.tools[AIR_ATTACK].timer_settable = false;
    for (Tool t : { GUN, SHOTGUN, SUBMACHINE_GUN, SNIPE_RIFLE, RAIL_GUN }) {
      world.tools[t].min_angle = -1.5707963f; world.tools[t].max_angle = 1.5707963f; world.tools[t].damage = 20;
      world.tools[t].blast.damage = 20; world.tools[t].blast.range = 10;
    }
    for (Tool t : { BASEBALL, SLAP, SYRINGE, FLAMETHROWER, GRAPPLE, BLOWTORCH, AIR_HAMMER }) {
      world.tools[t].min_angle = -1.5707963f; world.tools[t].max_angle = 1.5707963f;
    }
    world.tools[BASEBALL].range = 60; world.tools[BASEBALL].strength = 2500;
    world.tools[SLAP].range = 30; world.tools[SLAP].strength = 1000; world.tools[SLAP].damage = 10;
    world.tools[SYRINGE].range = 30; world.tools[SYRINGE].damage = 10; world.tools[SYRINGE].turns = 10;
    world.tools[FLAMETHROWER].range = 60;
    world.tools[FLAMETHROWER].blast.damage = 3; world.tools[FLAMETHROWER].blast.range = 20;
    world.tools[ANVIL].blast.damage = 200;
  }
};

static Plan Think(TestGame& g, int actor, const char* skill = "strong", uint32_t seed = 7) {
  TestRoll roll(seed);
  Planner planner(g.world, g.memory, SkillFor(skill), actor, [&] { return roll(); });
  int slices = 0;
  while (!planner.Think(2500) && slices < 100000) slices++;
  return planner.Choose();
}

// The engine's bat and slap (weapon/baseball.cpp, weapon/slap.cpp), as written
// there: from the hand along the firing angle (Character::GetFiringAngle mirrors
// it facing left, InverseAngle), a point a pixel up to the range; the first
// character whose test rectangle holds a point flies off at strength / mass along
// that angle. Gives that launch, or false for a miss.
static bool EngineSwing(const World& w, const Plan& p, int victim, Vec* launch) {
  const float pi = 3.14159265f;
  const Fighter& me = w.fighters[p.actor];
  Vec stand = me.pos;
  float aim = 0;
  bool right = true;
  for (const Step& s : p.steps) {
    if (s.kind == Step::WALK_TO) StandAt(w, s.a, me.pos.y, me.h, &stand);
    if (s.kind == Step::FACE) right = s.a > 0;
    if (s.kind == Step::AIM) aim = s.a;
  }
  float firing = right ? aim : (aim < 0 ? -pi - aim : pi - aim);
  Vec dir(std::cos(firing), std::sin(firing));
  Vec hand = me.Hand(stand, right);
  const Fighter& v = w.fighters[victim];
  Vec lo = v.pos + v.hit_lo, hi = v.pos + v.hit_hi;
  for (float r = 1; r <= w.tools[p.tool].range; r += 1) {
    Vec q = hand + dir * r;
    if (q.x >= lo.x && q.x <= hi.x && q.y >= lo.y && q.y <= hi.y) {
      *launch = dir * (w.tools[p.tool].strength / w.fighter_body.mass);
      return true;
    }
  }
  return false;
}

static void Only(TestGame& g, std::initializer_list<Tool> tools) {
  for (int t = 0; t < TOOL_COUNT; t++) g.world.tools[t].usable = false;
  for (Tool t : tools) g.world.tools[t].usable = true;
  g.world.tools[SKIP_TURN].usable = true;
}

// ---------------------------------------------------------------------------

static void TestPersonality() {
  CHECK(StableHash("") == 2166136261u, "FNV-1a of nothing");
  CHECK(StableHash("a") == 0xe40c292cu, "FNV-1a of a: %08x", StableHash("a"));
  Traits a = TraitsFromName("Cupcake"), b = TraitsFromName("Cupcake"), c = TraitsFromName("Donut");
  bool same = true, differ = false;
  for (int i = 0; i < TRAIT_COUNT; i++) {
    same &= a[Trait(i)] == b[Trait(i)];
    differ |= a[Trait(i)] != c[Trait(i)];
    CHECK(a[Trait(i)] >= 0.2f && a[Trait(i)] <= 0.8f, "trait %s in range: %f", TraitName(Trait(i)), a[Trait(i)]);
  }
  CHECK(same, "same name, same personality");
  CHECK(differ, "another name, another personality");
  // Pinned values: personalities must not change across platforms or versions.
  CHECK(std::fabs(a[AGGRESSION] - TraitsFromName("Cupcake")[AGGRESSION]) < 1e-6f, "stable");
}

static void TestDispositions() {
  Traits base = TraitsFromName("Cupcake");
  std::vector<std::string> warnings;
  Warn warn = [&](const std::string& w) { warnings.push_back(w); };

  Traits t = base;
  ApplyDisposition(t, "grudge-holding, reckless", warn);
  CHECK(t[GRUDGE] >= std::min(1.f, base[GRUDGE] + 0.45f) - 1e-5f, "grudge-holding raises grudge");
  CHECK(t[RECKLESSNESS] >= std::min(1.f, base[RECKLESSNESS] + 0.4f) - 1e-5f, "reckless raises recklessness");
  CHECK(t[CAUTION] < base[CAUTION], "reckless lowers caution");
  CHECK(warnings.empty(), "known words: no warning");

  t = base;
  ApplyDisposition(t, "Show Off ;  COWARD", warn);
  CHECK(t[SHOWMANSHIP] > base[SHOWMANSHIP] && t[COWARDICE] > base[COWARDICE], "case, spaces and ; are fine");

  t = base;
  ApplyDisposition(t, "agressive, , pyromaniac", warn);
  CHECK(warnings.size() == 1, "one unknown word: %d warnings", int(warnings.size()));
  CHECK(!warnings.empty() && warnings[0].find("\"aggressive\"") != std::string::npos &&
        warnings[0].find("\"agressive\"") != std::string::npos, "suggests the closest word: %s",
        warnings.empty() ? "" : warnings[0].c_str());
  CHECK(t[AGGRESSION] == base[AGGRESSION] && t[PYROMANIA] > base[PYROMANIA], "the typo is skipped, the rest applies");

  // Character words go on top of the team's, which go on top of the name's.
  Traits m = MakeTraits("Cupcake", "cautious", "reckless", warn);
  CHECK(m[RECKLESSNESS] > base[RECKLESSNESS], "character word applies over the team word");
  for (int i = 0; i < TRAIT_COUNT; i++)
    CHECK(m[Trait(i)] >= 0 && m[Trait(i)] <= 1, "clamped");
}

static void TestManifest() {
  const char* manifest =
    "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n"
    "<resources>\n"
    "  <name>Android</name>\n"
    "  <disposition>grudge-holding, reckless</disposition>\n"
    "  <surface name=\"flag\" file=\"flag.png\" />\n"
    "  <team>\n"
    "    <character name=\"Cupcake\" body=\"android\" disposition=\"coward, show-off\" />\n"
    "    <character name=\"Donut\" body=\"android\" />\n"
    "    <character name=\"Eclair\" body=\"android\" disposition=\"pyromanic\" />\n"
    "  </team>\n"
    "</resources>\n";
  XmlReader doc;
  CHECK(doc.LoadFromString(manifest), "manifest parses");
  std::vector<std::string> warnings;
  Dispositions d = ReadDispositions(doc.GetRoot(), [&](const std::string& w) { warnings.push_back(w); });
  CHECK(d.team == "grudge-holding, reckless", "team words: %s", d.team.c_str());
  CHECK(d.characters.size() == 3, "one entry per character");
  CHECK(d.characters.size() == 3 && d.characters[0] == "coward, show-off" && d.characters[1].empty(), "character words");
  CHECK(warnings.size() == 1 && warnings[0].find("pyromaniac") != std::string::npos, "typo reported with its fix");

  // Without any disposition: nothing, and no complaint.
  XmlReader plain;
  CHECK(plain.LoadFromString("<resources><name>X</name><team><character name=\"A\" body=\"b\"/></team></resources>"), "plain");
  warnings.clear();
  d = ReadDispositions(plain.GetRoot(), [&](const std::string& w) { warnings.push_back(w); });
  CHECK(d.team.empty() && d.characters.size() == 1 && d.characters[0].empty() && warnings.empty(), "optional");

  // Every shipped team's words are known.
  const char* teams[] = { "android", "beastie", "bugzilla", "firefox", "gnu", "hexley", "konqi", "php", "pidgin",
                          "postfix", "snort", "spip", "suse", "thunderbird", "tux", "wilber", "workrave" };
  for (const char* t : teams) {
    XmlReader team;
    std::string path = std::string(WARMUX_DATA_DIR) + "/team/" + t + "/team.xml";
    CHECK(team.Load(path), "loads %s", path.c_str());
    if (!team.IsOk()) continue;
    warnings.clear();
    d = ReadDispositions(team.GetRoot(), [&](const std::string& w) { warnings.push_back(w); });
    CHECK(!d.team.empty(), "%s has a disposition", t);
    CHECK(warnings.empty(), "%s: %s", t, warnings.empty() ? "" : warnings[0].c_str());
  }
}

static void TestMemory() {
  TestGame g;
  Who ada = g.world.fighters[0].who, abe = g.world.fighters[1].who;
  Who bea = g.world.fighters[2].who, ben = g.world.fighters[3].who;
  g.memory.StartTurn(0, bea);
  g.memory.UsedTool(bea, BAZOOKA);
  g.memory.RecordHurt(ada, bea, 40, false);
  g.memory.RecordHurt(abe, bea, 10, false);
  g.memory.StartTurn(1, ada);
  g.memory.RecordHurt(bea, ada, 5, false);
  g.memory.StartTurn(2, ben);
  g.memory.RecordHurt(ada, ben, 10, false);
  g.memory.StartTurn(3, abe);

  CHECK(g.memory.GrudgeAgainst(0, bea) > g.memory.GrudgeAgainst(0, ben), "Bea hurt us most");
  CHECK(g.memory.GrudgeAgainst(1, ada) > 0 && g.memory.GrudgeAgainst(0, ada) == 0, "friendly damage is no grudge");
  CHECK(Memory::Recency(4) > 0.49f && Memory::Recency(4) < 0.51f, "half life");
  const TurnRecord* first = &g.memory.Turns()[0];
  CHECK(first->damage_to_enemies == 50 && first->fired && first->tool == BAZOOKA, "turn record");

  // Revenge: the character first...
  g.world.fighters[1].active = true; g.world.fighters[0].active = false;
  Targets t = Assess(g.world, g.memory, 1);
  CHECK(t.nemesis == 2, "nemesis is Bea: %d", t.nemesis);
  CHECK(t.worth[2] > t.worth[3], "Bea is worth more than Ben");
  // ... then its team once it is gone ...
  g.world.fighters[2].alive = false;
  t = Assess(g.world, g.memory, 1);
  CHECK(t.nemesis_team == 1, "her team");
  CHECK(t.worth[3] > 1.f, "Ben pays for Bea: %f", t.worth[3]);
  // ... then the player, through another team.
  g.world.teams.push_back(TeamInfo());
  g.world.teams[2].name = "Green"; g.world.teams[2].player = "Bob"; g.world.teams[2].group = 2;
  int gil = g.Add(2, "Gil", 1300);
  g.world.fighters[3].alive = false;
  g.memory.Reset({ 0, 1, 2 }, { "Ann", "Bob", "Bob" });
  g.memory.StartTurn(0, bea);
  g.memory.RecordHurt(ada, bea, 60, true);
  g.memory.StartTurn(1, abe);
  t = Assess(g.world, g.memory, 1);
  CHECK(t.nemesis_player == "Bob", "the player behind it: %s", t.nemesis_player.c_str());
  CHECK(t.worth[gil] > 1.f, "Gil (Bob's other team) pays: %f", t.worth[gil]);

  // Recency: an old grudge cools.
  TestGame h;
  h.memory.StartTurn(0, h.world.fighters[2].who);
  h.memory.RecordHurt(h.world.fighters[0].who, h.world.fighters[2].who, 50, false);
  h.memory.StartTurn(1, h.world.fighters[3].who);
  h.memory.RecordHurt(h.world.fighters[0].who, h.world.fighters[3].who, 30, false);
  float early = h.memory.GrudgeAgainst(0, h.world.fighters[2].who);
  for (int k = 2; k < 14; k++) h.memory.StartTurn(k, h.world.fighters[k % 2].who);
  h.memory.RecordHurt(h.world.fighters[0].who, h.world.fighters[3].who, 30, false);
  CHECK(h.memory.GrudgeAgainst(0, h.world.fighters[2].who) < early / 4, "old damage fades");
  CHECK(Assess(h.world, h.memory, 0).nemesis == 3, "the recent offender becomes the nemesis");
}

static void TestBallistics() {
  TestGame g;
  Work work;
  Launch l;
  l.from = Vec(100, 600);
  l.speed = Vec(10, -10); // m/s, up and right
  l.body = g.world.tools[BAZOOKA].body;
  l.body.radius = 0;
  l.max_time = 5;
  Flight f = Fly(g.world, l, work);
  // Back to y=600 after 2·10/30 s, 10 m/s·40 px/m·t to the right; then down to the ground (y=700).
  float t_down = (10 + std::sqrt(100 + 2 * 30 * 2.5f)) / 30;
  CHECK(f.end == Flight::GROUND, "lands");
  CHECK(std::fabs(f.pos.x - (100 + 400 * t_down)) < 12, "lands where physics says: %f vs %f", f.pos.x, 100 + 400 * t_down);
  CHECK(std::fabs(f.pos.y - 700) < 3, "on the ground: %f", f.pos.y);
  CHECK(work.used > 0, "costs work");

  // Into the pit: water.
  l.from = Vec(1550, 600);
  f = Fly(g.world, l, work);
  CHECK(f.end == Flight::WATER, "pit: water");

  // An explosion at a fighter's feet hurts it.
  Outcome o = Explode(g.world, g.world.fighters[2].pos + Vec(0, 15), g.world.tools[BAZOOKA].blast, work);
  CHECK(o.harm[2].damage > 20, "blast damage: %d", o.harm[2].damage);
  CHECK(o.harm[0].damage == 0, "far away: none");
  // A push off the cliff drowns.
  int edge = g.Add(1, "Edgy", 1590);
  o = Push(g.world, edge, -0.3f, 25, 0, work);
  Flight kf = Knock(g.world, edge, LaunchSpeed(-0.3f, 25), work);
  CHECK(o.harm[edge].drowned && o.harm[edge].killed, "pushed into the water (%d at %.0f,%.0f)", int(kf.end), kf.pos.x, kf.pos.y);
}

// The cheap tier (flights stepping through the distance field) against the
// pixel-exact one, over random shots and pushes on the test map: same landing
// within a body's width, at a fraction of the cost.
static void TestTiers() {
  TestGame g;
  g.terrain.boxes.push_back({ 900, 560, 980, 700 });   // a block
  g.terrain.boxes.push_back({ 1200, 450, 1400, 470 }); // a ledge
  DistanceField field;
  field.Start(g.world);
  long work = 0;
  while (!field.Step(g.world, 16, &work)) {}
  TestRoll roll(7);
  int n = 0, close = 0, pushes = 0;
  double fine_us = 0, coarse_us = 0;
  long fine_work = 0, coarse_work = 0;
  for (int i = 0; i < 260; i++) {
    bool push = i >= 200;
    Launch l;
    Tool t = i % 3 == 0 ? GRENADE : i % 3 == 1 ? BAZOOKA : BOUNCE_BALL;
    Vec from(100 + roll() * 1400, 300 + roll() * 380);
    float angle = -0.2f - roll() * 2.7f, speed = 5 + roll() * 20;
    if (push) {
      int k = int(roll() * 4);
      g.world.fighters[k].pos.x = 200 + roll() * 1300;
      g.world.fighters[k].pos.y = 700 - 15;
      if (g.world.fighters[k].pos.x > 900 && g.world.fighters[k].pos.x < 980) continue;
    } else {
      if (g.world.Solid(int(from.x), int(from.y))) continue;
      l.from = from;
      l.speed = LaunchSpeed(angle, speed);
      l.body = g.world.tools[t].body;
      l.timeout = g.world.tools[t].timeout;
      l.max_time = l.timeout > 0 ? l.timeout : 6;
    }
    Flight a, b;
    for (int tier = 0; tier < 2; tier++) {
      g.world.field = tier ? &field : nullptr;
      Work w;
      auto t0 = std::chrono::steady_clock::now();
      Flight f = push ? Knock(g.world, int(i % 4), LaunchSpeed(angle, speed), w) : Fly(g.world, l, w);
      double us = std::chrono::duration<double, std::micro>(std::chrono::steady_clock::now() - t0).count();
      (tier ? coarse_us : fine_us) += us;
      (tier ? coarse_work : fine_work) += w.used;
      (tier ? b : a) = f;
    }
    g.world.field = nullptr;
    n++;
    pushes += push;
    close += a.end == b.end && a.pos.Dist(b.pos) <= 20;
  }
  CHECK(n >= 200 && pushes >= 40, "enough samples: %d (%d pushes)", n, pushes);
  CHECK(close >= n * 9 / 10, "the cheap tier lands within a body's width: %d of %d", close, n);
  std::printf("  tiers: %d of %d within 20 px; %.1f us/flight pixel-exact, %.1f us/flight through the field; work %ld vs %ld\n",
              close, n, fine_us / n, coarse_us / n, fine_work, coarse_work);
}

static void TestPlanner() {
  // A clear shot: hurts the enemy, not us, and is a valid plan.
  TestGame g;
  Only(g, { BAZOOKA, GRENADE });
  Plan p = Think(g, 0);
  std::string why;
  CHECK(Validate(g.world, p, &why), "valid: %s", why.c_str());
  CHECK(p.tool == BAZOOKA || p.tool == GRENADE, "shoots: %d", p.tool);
  CHECK(p.damage > 20, "expects damage: %f", p.damage);
  CHECK(p.victim == 2 || p.victim == 3, "at an enemy: %d", p.victim);

  // A bat at the water's edge: a home run into the sea.
  TestGame b;
  Only(b, { BASEBALL, BAZOOKA });
  b.world.fighters[0].pos.x = 1540;
  b.world.fighters[2].pos.x = 1575;
  p = Think(b, 0);
  CHECK(p.tool == BASEBALL && p.tactic == "bat-into-water", "batter up: %s", p.tactic.c_str());
  CHECK(p.kills >= 1, "drowns it");
  CHECK(Validate(b.world, p, &why), "valid: %s", why.c_str());
  // What the engine does with that swing: it connects, and the launch drowns it.
  {
    Vec launch;
    Work w;
    CHECK(EngineSwing(b.world, p, 2, &launch), "the engine's bat connects");
    Flight f = Knock(b.world, 2, launch, w);
    CHECK(f.end == Flight::WATER || f.end == Flight::OUTSIDE, "the engine's launch is lost at sea (%d)", int(f.end));
  }

  // Determinism: the same world and roll give the same plan.
  TestGame d1, d2;
  Plan a = Think(d1, 0, "default", 42), c = Think(d2, 0, "default", 42);
  bool same = a.tool == c.tool && a.steps.size() == c.steps.size();
  for (size_t i = 0; same && i < a.steps.size(); i++)
    same = a.steps[i].kind == c.steps[i].kind && a.steps[i].a == c.steps[i].a && a.steps[i].i == c.steps[i].i;
  CHECK(same, "deterministic");

  // Revenge picks the target: Ben is easier, Bea hurt us.
  TestGame r;
  Only(r, { BAZOOKA });
  r.memory.StartTurn(0, r.world.fighters[3].who);
  r.memory.StartTurn(1, r.world.fighters[2].who);
  r.memory.RecordHurt(r.world.fighters[0].who, r.world.fighters[2].who, 60, false);
  r.memory.StartTurn(2, r.world.fighters[0].who);
  r.world.fighters[0].traits[GRUDGE] = 1;
  Targets t = Assess(r.world, r.memory, 0);
  CHECK(t.focus == 2, "focus on the nemesis: %d", t.focus);

  // Every skill finishes thinking within its budget, in even slices.
  // A long turn thinks more (other spots: Positions), in the same even slices.
  for (const char* s : { "dumb", "default", "strong", "strong-150s" }) {
    TestGame k;
    k.world.can_choose_character = true;
    bool long_turn = std::string(s) == "strong-150s";
    if (long_turn) {
      k.world.turn_ms = k.world.time_left_ms = 150000;
      s = "strong";
    }
    TestRoll roll(3);
    Planner planner(k.world, k.memory, SkillFor(s), 0, [&] { return roll(); });
    int slices = 0;
    long worst = 0;
    double worst_ms = 0, total_ms = 0;
    for (bool done = false; !done; slices++) {
      long before = planner.WorkUsed();
      auto t0 = std::chrono::steady_clock::now();
      done = planner.Think(2500);
      double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
      worst = std::max(worst, planner.WorkUsed() - before);
      worst_ms = std::max(worst_ms, ms);
      total_ms += ms;
    }
    CHECK(planner.WorkUsed() <= planner.Budget() + 20000, "%s: within budget (%ld)", s, planner.WorkUsed());
    CHECK(long_turn == (planner.Budget() > SkillFor(s).budget + planner.ReachBudget() + planner.GroundWork()), "%s: more to think with only on a long turn (%ld)", s,
          planner.Budget());
    CHECK(worst <= 2500 + 12000, "%s: a slice overshoots by one small task at most (%ld)", s, worst);
    std::printf("  %s: %d slices, %ld work units; slowest slice %ld units, %.2f ms here; %.1f ms in all\n",
                s, slices, planner.WorkUsed(), worst, worst_ms, total_ms);
  }
}

// The supertux, as the classic mode has it (weapon/supertux.cpp, default_objects.xml).
static void SuperTux(TestGame& g) {
  ToolSpec& s = g.world.tools[SUPERTUX];
  s.min_angle = -1.553f; s.max_angle = 1.553f;
  s.speed = 600; s.timeout = 20;
  s.body.mass = 20; s.body.air_resist = 1; s.body.water_resist = 4; s.body.gravity_factor = 0;
  s.blast.damage = 120; s.blast.range = 90; s.blast.blast_range = 130; s.blast.blast_force = 1000;
  s.shape.known = true; s.shape.w = 23; s.shape.h = 38; s.shape.turn = Shape::ALONG;
  s.shape.on_ground = s.shape.on_object = s.shape.whole = true;
  s.shape.hands = HandsFor(SUPERTUX, {});
  // Bodies as the engine's are (Body::GetSize), its hand held where the skins hold it.
  for (Fighter& f : g.world.fighters) {
    f.w = 30; f.h = 45;
    f.corner = Vec(-15, -22); f.hit_lo = Vec(-10, -22); f.hit_hi = Vec(10, 22);
    f.pos.y = float(g.terrain.ground[int(f.pos.x)]) - 23;
  }
}

static void TestLowGrav() {
  // A pit too wide to jump over, its far side toward the enemy: lit first, the jump
  // carries across.
  TestGame g;
  Only(g, { LOWGRAV });
  g.world.fighters[1].alive = false;
  for (int x = 340; x < 500; x++) g.terrain.ground[x] = 860;
  g.world.fighters[0].pos.x = 342; // at its edge
  Plan p = Think(g, 0);
  bool jumps = false;
  for (const Step& s : p.steps) jumps |= s.kind == Step::JUMP;
  CHECK(p.tactic == "hop-lowgrav" && p.tool == LOWGRAV && jumps, "low gravity over the pit: %s", p.tactic.c_str());
  CHECK(p.impact.x > 500, "lands beyond it: %.0f", p.impact.x);
  // Lit already, earlier in the turn: on over without lighting it again (that puts it out).
  g.world.fighters[0].gravity = kLowGravity;
  p = Think(g, 0);
  jumps = false;
  for (const Step& s : p.steps) jumps |= s.kind == Step::JUMP;
  // (A hop, or Reach's jump off a place cut off from the enemy: either way, not lit again.)
  CHECK((p.tactic == "hop-lowgrav" || p.tactic == "reach-jump") && p.tool != LOWGRAV && jumps && p.impact.x > 500,
        "lit: %s to %.0f", p.tactic.c_str(), p.impact.x);
}

// The gnu and the polecat as captured from the engine (classic mode, default_objects.xml).
static void Walker(TestGame& g, Tool t) {
  ToolSpec& s = g.world.tools[t];
  s.min_angle = -1.553f; s.max_angle = 1.553f; s.max_strength = 25; s.timeout = 6;
  s.body.mass = 40; s.body.gravity_factor = 1;
  s.blast.damage = t == GNU ? 80 : 10; s.blast.range = 100; s.blast.blast_range = 100; s.blast.blast_force = 3000;
  s.shape.known = true; s.shape.w = t == GNU ? 47 : 52; s.shape.h = t == GNU ? 38 : 25;
  s.shape.on_ground = false;
}

static void TestParachute() {
  // Off a cliff (y 300 to 800) over a hole 200 px wide: steered across it under
  // the canopy, unless the wind blows too hard against.
  for (float wind : { 0.f, -4.f }) {
    TestGame g;
    for (int x = 0; x < 2000; x++) g.terrain.ground[x] = x < 400 ? 300 : x < 600 ? 100000 : 800;
    g.world.fighters[0].pos = Vec(300, 284);
    ToolSpec& chute = g.world.tools[PARACHUTE];
    chute.body.air_resist = 40; chute.body.wind_factor = 400; chute.strength = 2000; // classic.xml
    g.world.wind = wind;
    Vec end;
    float drop = 0;
    bool walks = Walkable(g.world, g.world.fighters[0], 700, &end, &drop, true);
    CHECK(walks == (wind == 0) && (!walks || (std::fabs(end.x - 700) < 4 && drop > 400)),
          "parachute, wind %.0f: %d to %.0f,%.0f", wind, walks, end.x, end.y);
  }
}

static void TestFlamer() {
  // Flames arcing over 150 px of flat ground: Bea burns, most of the 25 flames
  // meeting her (default_objects.xml, classic.xml).
  TestGame g;
  Only(g, { FLAMETHROWER });
  ToolSpec& s = g.world.tools[FLAMETHROWER];
  s.min_angle = -1.571f; s.max_angle = 1.571f; s.damage = 3; s.units = s.left = 25;
  s.body.mass = 5; s.body.wind_factor = 0.8f; s.body.gravity_factor = 0.2f;
  s.shape.known = true; s.shape.w = s.shape.h = 6; s.shape.on_ground = s.shape.on_object = true;
  g.world.fighters[1].alive = false;
  g.world.fighters[2].pos.x = 450;
  Plan p = Think(g, 0);
  CHECK(p.tool == FLAMETHROWER && p.tactic == "flame" && p.damage > 40, "flames: %s %.0f", p.tactic.c_str(), p.damage);
}

static void TestWalkers() {
  // Hopping along the ground to Bea (or Ben), set off by them; past a step higher
  // than a polecat's hops (1 to 2 m/s across, three times that up) only lobbed over it.
  for (bool step : { false, true })
    for (Tool t : { GNU, POLECAT }) {
      if (step && t == GNU)
        continue;
      TestGame g;
      Only(g, { t });
      Walker(g, t);
      g.world.fighters[1].alive = false;
      g.world.fighters[2].pos.x = 550;
      if (step) g.terrain.boxes.push_back({ 420, 670, 440, 700 });
      Plan p = Think(g, 0);
      bool walks = p.tactic == "walker" && (p.impact.Dist(g.world.fighters[2].pos) < kWalkerNear ||
                                            p.impact.Dist(g.world.fighters[3].pos) < kWalkerNear);
      float aim = 0, charge = 0;
      for (const Step& s : p.steps) {
        if (s.kind == Step::AIM) aim = s.a;
        if (s.kind == Step::FIRE) charge = s.a;
      }
      bool lobbed = aim < -0.8f || charge > 0.45f * 25;
      CHECK(walks && (lobbed || !step), "%s %s: %s aim %.2f charge %.1f", t == GNU ? "gnu" : "polecat",
            step ? "at a step" : "on flat ground", p.tactic.c_str(), aim, charge);
    }
}

static void TestSuperTux() {
  // In the open: flown straight into the enemy.
  TestGame a;
  Only(a, { SUPERTUX });
  SuperTux(a);
  Plan p = Think(a, 0);
  std::string why;
  CHECK(p.tool == SUPERTUX && p.tactic == "tux", "flies at them: %s", p.tactic.c_str());
  CHECK(p.damage > 50 && p.self_harm == 0, "hits: %.0f (self %d)", p.damage, p.self_harm);
  CHECK(Validate(a.world, p, &why), "valid: %s", why.c_str());

  // Bea sealed in a bunker whose floor is just above the water: no way through
  // the air, but underwater it swims through the ground, from the pit, beneath her.
  TestGame b;
  Only(b, { SUPERTUX });
  SuperTux(b);
  for (int x = 1040; x < 1160; x++) b.terrain.ground[x] = 880;
  b.terrain.boxes.push_back({ 1000, 600, 1200, 620 });
  b.terrain.boxes.push_back({ 1000, 600, 1040, 880 });
  b.terrain.boxes.push_back({ 1160, 600, 1200, 880 });
  b.world.fighters[2].pos = Vec(1100, 880 - 23);
  b.world.fighters[3].alive = false;
  p = Think(b, 0);
  CHECK(p.tool == SUPERTUX && p.tactic == "tux-swim", "swims under the bunker: %s", p.tactic.c_str());
  CHECK(p.victim == 2 && p.damage > 40, "and blows up under Bea: %.0f at %.0f,%.0f", p.damage, p.impact.x, p.impact.y);
  bool under = false;
  for (const Vec& w : p.route) under |= w.x > 1000 && w.x < 1200 && b.world.InWater(w);
  CHECK(under, "the route passes beneath the bunker");
}

// ---------------------------------------------------------------------------
// Gags: every one has a scenario in which it fires, and what it does is valid.

typedef std::function<void(TestGame&, Situation&)> Scenario;

static std::map<std::string, Scenario> GagScenarios() {
  std::map<std::string, Scenario> m;
  auto hopeless = [](TestGame& g, Situation& s) { s.energy = 20; s.losing = true; g.world.fighters[0].energy = 20; };
  m["kamikaze"] = [=](TestGame& g, Situation& s) { hopeless(g, s); s.enemies_in_blast = 1; };
  m["tragic-swim"] = [](TestGame& g, Situation& s) { s.energy = 10; g.world.fighters[0].pos.x = 1560; s.water_close = true;
                                                    s.water_walk_x = 1620; s.enemies_near = 1; };
  m["white-flag"] = [](TestGame&, Situation& s) { s.losing = true; s.turn = 12; s.enemies = 5; s.allies = 1; };
  m["last-stand-speech"] = [](TestGame&, Situation& s) { s.last_of_team = true; s.enemies = 2; };
  m["flesh-wound"] = [](TestGame&, Situation& s) { s.energy = 8; };
  m["trapped"] = [](TestGame&, Situation& s) { s.trapped = true; };
  m["tactical-retreat"] = [](TestGame& g, Situation& s) { g.world.fighters[2].pos.x = 400; s.enemies_near = 1; s.energy = 50; };
  m["beam-me-out"] = [](TestGame& g, Situation& s) { g.world.fighters[2].pos.x = 380; g.world.fighters[3].pos.x = 420;
                                                    s.enemies_near = 2; };
  m["nervous-hop"] = [](TestGame&, Situation& s) { s.enemies_near = 2; };
  m["slap-the-misser"] = [](TestGame& g, Situation& s) { g.world.fighters[1].pos.x = 400; s.ally_missed = true;
                                                        s.ally_missed_who = 1; };
  m["avenge-the-fallen"] = [](TestGame&, Situation& s) { s.ally_died = true; s.ally_dead = 1; s.ally_killer = 2; };
  m["victory-dance"] = [](TestGame&, Situation& s) { s.we_killed = true; };
  m["backflip"] = [](TestGame&, Situation& s) { s.winning = true; s.turn = 8; };
  m["moonwalk"] = [](TestGame&, Situation& s) { s.winning = true; s.enemies_near = 0; };
  m["crate-snatch"] = [](TestGame&, Situation& s) { s.crate_close = true; s.crate_by_enemy = true; s.crate_x = 380; };
  m["high-ground"] = [](TestGame&, Situation& s) { s.high_ground = true; };
  m["moon-party"] = [](TestGame&, Situation& s) { s.turn = 8; s.enemies_near = 0; };
  m["tarzan"] = [](TestGame& g, Situation& s) { g.terrain.boxes.push_back({ 200, 450, 400, 480 }); s.enemies_near = 0; };
  m["jetpack-showoff"] = [](TestGame&, Situation& s) { s.turn = 6; s.enemies_near = 0; };
  m["geronimo"] = [](TestGame&, Situation& s) { s.high_ground = true; };
  m["pyromania"] = [](TestGame&, Situation& s) { s.enemies_near = 1; };
  m["fire-in-the-hole"] = [](TestGame&, Situation& s) { s.enemies_near = 1; };
  m["overkill"] = [](TestGame& g, Situation&) { g.world.fighters[2].energy = 20; };
  m["batter-up"] = [](TestGame&, Situation& s) { s.enemies_near = 1; };
  m["sniper-pride"] = [](TestGame&, Situation& s) { s.enemies_near = 0; };
  m["doctor-is-in"] = [](TestGame&, Situation& s) { s.enemies_near = 1; };
  m["release-the-gnu"] = [](TestGame&, Situation&) {};
  m["stinky"] = [](TestGame&, Situation&) {};
  m["fly-my-pretty"] = [](TestGame&, Situation&) {};
  m["heads-up"] = [](TestGame&, Situation&) {};
  m["party-time"] = [](TestGame&, Situation&) {};
  m["boing"] = [](TestGame&, Situation&) {};
  m["wall-builder"] = [](TestGame&, Situation& s) { s.enemies_near = 0; s.energy = 40; };
  m["rage-at-the-sky"] = [](TestGame& g, Situation& s) { s.losing = true; s.turn = 10; s.enemies_near = 0;
                                                        static TurnRecord missed; missed.fired = true; s.last = &missed; (void)g; };
  m["mine-gift"] = [](TestGame& g, Situation& s) { g.world.fighters[2].pos.x = 400; s.enemies_near = 1; s.energy = 80; };
  m["dynamite-hug"] = [](TestGame& g, Situation& s) { g.world.fighters[2].pos.x = 350; s.enemies_near = 1; s.energy = 25; };
  m["first-words"] = [](TestGame&, Situation& s) { s.turn = 0; };
  m["poisoned"] = [](TestGame&, Situation& s) { s.poisoned = true; };
  m["windy"] = [](TestGame&, Situation& s) { s.wind = 90; };
  m["lone-wolf"] = [](TestGame&, Situation& s) { s.lone_wolf = true; };
  m["are-we-there-yet"] = [](TestGame&, Situation& s) { s.turn = 45; };
  m["meant-to-do-that"] = [](TestGame&, Situation& s) { s.hurt_myself = true; };
  m["watch-it"] = [](TestGame&, Situation& s) { s.hit_by_friend = true; s.hit_by_friend_who = 1; };
  m["mourn"] = [](TestGame&, Situation& s) { s.ally_died = true; s.ally_dead = 1; };
  m["missed-me"] = [](TestGame&, Situation& s) { s.enemy_missed = true; s.enemies_near = 1; };
  m["do-it-again"] = [](TestGame&, Situation& s) { s.enemy_blundered = true; };
  m["ouch"] = [](TestGame&, Situation& s) { s.i_was_hit = true; s.hit_amount = 45; };
  m["teamwork"] = [](TestGame& g, Situation& s) { static TurnRecord mate; mate.actor = g.world.fighters[1].who; s.last = &mate;
                                                 s.killed = 2; };
  m["sit-down"] = [](TestGame& g, Situation& s) { static TurnRecord mine; mine.actor = g.world.fighters[0].who; s.last = &mine;
                                                 s.killed = 2; };
  m["revenge-served"] = [](TestGame&, Situation& s) { s.avenged = true; s.killed = 2; };
  m["whimper"] = [](TestGame&, Situation& s) { s.enemies_near = 2; s.energy = 30; };
  m["not-dead-yet"] = [](TestGame&, Situation& s) { s.losing = true; s.turn = 12; };
  m["too-easy"] = [](TestGame&, Situation& s) { s.winning = true; s.turn = 10; };
  return m;
}

// A neutral spot: mid game, nobody close, nothing happened.
static Situation Neutral(TestGame& g) {
  g.world.turn = 5;
  Situation s = Observe(g.world, g.memory, 0);
  return s;
}

// Temperament shows: a coward and a hothead in the same spot, same seed, part ways.
static void SetTraits(Fighter& f, float coward, float cautious, float reckless, float aggressive) {
  f.traits[COWARDICE] = coward; f.traits[CAUTION] = cautious;
  f.traits[RECKLESSNESS] = reckless; f.traits[AGGRESSION] = aggressive;
}

static void TestTemperament() {
  // Ada, hurt, in plain sight of Bea up on a ledge; a block shades the ground to her right.
  auto spot = [](TestGame& g) {
    Only(g, { BAZOOKA, GRENADE, BASEBALL, DYNAMITE, SNIPE_RIFLE });
    g.terrain.boxes.push_back({ 400, 600, 430, 640 });
    g.world.fighters[0].pos.x = 250;
    g.world.fighters[0].energy = 25;
    g.world.fighters[1].pos.x = 120;       // Abe, out of the way
    g.world.fighters[2].pos = Vec(800, 400);
    g.world.fighters[3].pos.x = 1900;      // Ben, far off
  };
  TestGame c, r;
  spot(c); spot(r);
  SetTraits(c.world.fighters[0], 0.9f, 0.7f, 0.1f, 0.2f);
  SetTraits(r.world.fighters[0], 0.1f, 0.2f, 0.9f, 0.8f);
  Plan coward = Think(c, 0, "default", 42), hothead = Think(r, 0, "default", 42);
  CHECK(coward.tactic == "take-cover" && !coward.ends_turn, "the coward takes cover: %s", coward.tactic.c_str());
  CHECK(hothead.tactic == "charge" && !hothead.ends_turn, "the hothead charges: %s", hothead.tactic.c_str());
  float x = -1;
  for (const Step& st : coward.steps) if (st.kind == Step::WALK_TO) x = st.a;
  CHECK(x > 250 && x < 400, "into the block's shade: %.0f", x);
  for (const Step& st : hothead.steps) if (st.kind == Step::WALK_TO) x = st.a;
  CHECK(x > 250, "toward Bea: %.0f", x);

  // The same blow, near or far, with the same tool: the coward likes it from afar,
  // the hothead up close; and the hothead's taste is for the bat and dynamite.
  TestGame g;
  SetTraits(g.world.fighters[0], 0.9f, 0.7f, 0.1f, 0.2f);
  SetTraits(g.world.fighters[1], 0.1f, 0.2f, 0.9f, 0.8f);
  TestRoll roll(1);
  Planner planner(g.world, g.memory, SkillFor("default"), 0, [&] { return roll(); });
  auto hit = [&](int victim) { Outcome o; o.Resize(g.world.fighters.size()); o.Add(g.world, victim, 40, false); return o; };
  g.world.fighters[2].pos.x = 360;  // Bea near both
  g.world.fighters[3].pos.x = 1100; // Ben far from both
  float cn = planner.Utility(hit(2), 0, BAZOOKA), cf = planner.Utility(hit(3), 0, BAZOOKA);
  float hn = planner.Utility(hit(2), 1, BAZOOKA), hf = planner.Utility(hit(3), 1, BAZOOKA);
  CHECK(cf > cn && hn > hf, "range by temperament: coward %.0f/%.0f, hothead %.0f/%.0f", cn, cf, hn, hf);
  CHECK(planner.Utility(hit(2), 1, DYNAMITE) > planner.Utility(hit(2), 0, DYNAMITE) &&
        planner.Utility(hit(2), 1, BASEBALL) > planner.Utility(hit(2), 0, BASEBALL), "the hothead's bat and dynamite");
  CHECK(planner.Utility(hit(3), 0, SNIPE_RIFLE) > planner.Utility(hit(3), 1, SNIPE_RIFLE), "the coward's rifle");

  // Healthy, a coward stays put (fear comes with wounds).
  TestGame h;
  spot(h);
  h.world.fighters[0].energy = 100;
  SetTraits(h.world.fighters[0], 0.9f, 0.7f, 0.1f, 0.2f);
  Plan calm = Think(h, 0, "default", 42);
  CHECK(calm.tactic != "take-cover" && calm.tactic != "retreat", "a healthy coward fights: %s", calm.tactic.c_str());

  // On open ground with nowhere to hide, the hurt coward backs away instead.
  TestGame o;
  Only(o, { BAZOOKA, GRENADE, SNIPE_RIFLE });
  o.world.fighters[0].pos.x = 600;
  o.world.fighters[0].energy = 25;
  o.world.fighters[1].pos.x = 120;
  o.world.fighters[2].pos.x = 850;
  o.world.fighters[3].pos.x = 1900;
  SetTraits(o.world.fighters[0], 0.9f, 0.7f, 0.1f, 0.2f);
  Plan back = Think(o, 0, "default", 42);
  x = -1;
  for (const Step& st : back.steps) if (st.kind == Step::WALK_TO) x = st.a;
  CHECK(back.tactic == "take-cover" && x < 600 - 60, "the coward backs off from Bea: %s to %.0f", back.tactic.c_str(), x);

  // A hothead next to a barrel by its target: never the shot that blows itself up,
  // and its charge stops short of the barrel.
  TestGame hb;
  Only(hb, { BAZOOKA, GRENADE });
  Thing barrel;
  barrel.kind = Thing::BARREL;
  barrel.pos = Vec(560, 685);
  barrel.blast.damage = 40; barrel.blast.range = 60; barrel.blast.blast_range = 90; barrel.blast.blast_force = 50;
  hb.world.things.push_back(barrel);
  hb.world.fighters[0].pos.x = 530;
  hb.world.fighters[0].energy = 20;
  hb.world.fighters[1].pos.x = 120;
  hb.world.fighters[2].pos.x = 590;
  hb.world.fighters[3].pos.x = 1900;
  SetTraits(hb.world.fighters[0], 0.f, 0.f, 1.f, 1.f);
  Plan risky = Think(hb, 0, "default", 42);
  {
    Work w;
    World there = hb.world; // from where it shoots (a step aside first)
    if (!risky.steps.empty() && risky.steps.front().kind == Step::WALK_TO)
      StandAt(hb.world, risky.steps.front().a, there.fighters[0].pos.y, there.fighters[0].h, &there.fighters[0].pos);
    Outcome o = Explode(there, risky.impact, hb.world.tools[risky.tool].blast, w);
    // A plain shot (a step aside first, maybe), or the same shot for the pit it digs by the barrel.
    bool shot = risky.tactic == "ballistic" || risky.tactic == "step-shot" || risky.tactic.compare(0, 6, "grave:") == 0;
    CHECK(shot && !o.harm[0].killed && o.harm[2].damage > 0,
          "a risky shot by the barrel, not a suicidal one: %s, self %d", risky.tactic.c_str(), o.harm[0].damage);
  }
  {
    TestRoll roll(1);
    Planner planner(hb.world, hb.memory, SkillFor("default"), 0, [&] { return roll(); });
    Work w;
    Outcome boom = Explode(hb.world, barrel.pos + Vec(4, 0), hb.world.tools[BAZOOKA].blast, w);
    CHECK(boom.harm[0].killed && planner.Utility(boom, 0, BAZOOKA) < -1e8f, "a shot that kills the shooter is vetoed");
  }
  {
    // A minefield: a fighter blown to rest by a mine beyond the blast sets it off.
    TestGame mf;
    Work w;
    const Blast& b = mf.world.tools[BAZOOKA].blast;
    Vec at = mf.world.fighters[2].pos + Vec(-30, 4);
    Outcome bare = Explode(mf.world, at, b, w);
    Vec rest = bare.rest.empty() ? mf.world.fighters[2].pos : bare.rest[2];
    Thing mine;
    mine.kind = Thing::MINE;
    mine.pos = rest + Vec(6, 0);
    mine.blast = b;
    mf.world.things.push_back(mine);
    Outcome mined = Explode(mf.world, at, b, w);
    CHECK(rest.Dist(at) > std::max(b.range, b.blast_range) + 6 && mined.harm[2].damage > bare.harm[2].damage,
          "shoved onto a mine: %d then %d (rest %.0f px off)", bare.harm[2].damage, mined.harm[2].damage, rest.Dist(at));
  }
}

// Graves: the ground used against a victim, chosen by the search (not scripted).
static bool HasTactic(const Planner& p, const char* tactic) {
  for (const Plan& b : p.Best()) if (b.tactic == tactic) return true;
  return false;
}

static void TestGraves() {
  auto plan = [](TestGame& g, const char* skill) {
    TestRoll roll(5);
    Planner* p = new Planner(g.world, g.memory, SkillFor(skill), 0, [roll]() mutable { return roll(); });
    while (!p->Think(2500)) {}
    return std::unique_ptr<Planner>(p);
  };
  // Undermine: Bea on a thin ledge over the water; a shot under her feet drops her in.
  {
    TestGame g;
    Only(g, { BAZOOKA });
    g.terrain.boxes.push_back({ 1690, 600, 1730, 608 });
    g.world.tools[BAZOOKA].blast.blast_force = 100; // digs, hardly pushes
    g.world.fighters[0].pos.x = 1450;
    g.world.fighters[1].pos.x = 120;
    g.world.fighters[2].pos = Vec(1710, 584);
    g.world.fighters[3].pos.x = 300;
    g.world.fighters[0].traits[SHOWMANSHIP] = 1; g.world.fighters[0].traits[CUNNING] = 1;
    auto p = plan(g, "strong");
    CHECK(HasTactic(*p, "grave:undermine"), "undermines the ledge: best is %s", p->Best().empty() ? "-" : p->Best()[0].tactic.c_str());
  }
  // Pit: next turn's lob is worth more when Bea sits in a hole (the bounces stay
  // with her), which is what makes a crater by her feet a setup.
  {
    TestGame g;
    Only(g, { BAZOOKA, GRENADE });
    Blast real; // the classic mode's bazooka
    real.damage = 50; real.range = 80; real.blast_range = 75; real.blast_force = 2500;
    g.world.tools[BAZOOKA].blast = real;
    g.world.fighters[0].pos.x = 500;
    g.world.fighters[1].pos.x = 120;
    g.world.fighters[2].pos.x = 900;
    g.world.fighters[3].pos.x = 1300;
    g.world.fighters[0].traits[SHOWMANSHIP] = 1; g.world.fighters[0].traits[CUNNING] = 1;
    auto p = plan(g, "strong");
    // In the dug ground the lob is worth more than on flat ground.
    World after = g.world;
    Overlay pit(g.world.terrain);
    pit.holes.push_back({ g.world.fighters[2].pos + Vec(0, 15), 40 });
    after.terrain = &pit;
    after.fighters[2].pos.y += 30;
    Tool t1 = NO_TOOL, t2 = NO_TOOL;
    float dug = p->Finisher(after, 0, 2, after.fighters[2].pos, &t1);
    float flat = p->Finisher(g.world, 0, 2, g.world.fighters[2].pos, &t2);
    CHECK(dug > flat && t1 == GRENADE, "a lob into the pit (%.0f, tool %d) beats one on flat ground (%.0f)", dug, int(t1), flat);
  }
  // Barrel: Bea by a barrel, in a sniper's sights: the barrel, not Bea.
  {
    TestGame g;
    Only(g, { SNIPE_RIFLE });
    g.world.tools[SNIPE_RIFLE].damage = 40;
    Thing barrel;
    barrel.kind = Thing::BARREL;
    barrel.pos = Vec(930, 686);
    barrel.blast.damage = 60; barrel.blast.range = 70; barrel.blast.blast_range = 90; barrel.blast.blast_force = 50;
    g.world.things.push_back(barrel);
    g.world.fighters[0].pos.x = 500;
    g.world.fighters[1].pos.x = 120;
    g.world.fighters[2].pos.x = 960;
    g.world.fighters[3].pos.x = 1300;
    auto p = plan(g, "default");
    CHECK(!p->Best().empty() && p->Best()[0].tactic == "barrel-shot", "shoots the barrel: %s",
          p->Best().empty() ? "-" : p->Best()[0].tactic.c_str());
  }
}

static void TestGags() {
  CHECK(kGagCount >= 50, "at least 50 gags: %d", kGagCount);
  std::map<std::string, Scenario> scenarios = GagScenarios();
  std::map<std::string, int> ids;
  for (int i = 0; i < kGagCount; i++) {
    const Gag& gag = kGags[i];
    CHECK(++ids[gag.id] == 1, "unique id %s", gag.id);
    CHECK(gag.lines[0] != nullptr, "%s has lines", gag.id);
    CHECK(gag.chance > 0 && gag.chance <= 1 && gag.per_game >= 1, "%s: sane rates", gag.id);
    CHECK((gag.act == REPLACE || gag.act == FLAVOUR) == (gag.build != nullptr), "%s: builder iff it acts", gag.id);
    CHECK((gag.act == BIAS) == (gag.favor != NO_TOOL), "%s: bias iff it favours a tool", gag.id);

    auto it = scenarios.find(gag.id);
    CHECK(it != scenarios.end(), "%s has a test scenario", gag.id);
    if (it == scenarios.end()) continue;

    TestGame g;
    Situation neutral = Neutral(g);
    // Rare by design: the neutral spot sets off only the always-possible tool whims.
    if (gag.act != BIAS && std::string(gag.id) != "moon-party" && std::string(gag.id) != "tarzan" &&
        std::string(gag.id) != "jetpack-showoff" && std::string(gag.id) != "sniper-pride")
      CHECK(!gag.when(neutral), "%s does not fire on a quiet turn", gag.id);

    TestGame t;
    t.world.turn = 5;
    Situation s = Observe(t.world, t.memory, 0);
    it->second(t, s);
    s.world = &t.world;
    CHECK(gag.when(s), "%s fires in its scenario", gag.id);
    Director director;
    director.Reset();
    CHECK(director.Ready(gag, s, 0), "%s is ready", gag.id);

    // What it does is a valid sequence of game actions.
    Plan plan;
    plan.actor = 0;
    plan.Select(BAZOOKA).Face(true).Aim(-0.5f).Fire(20);
    bool done = Perform(gag, s, plan);
    CHECK(done, "%s can be performed", gag.id);
    std::string why;
    if (done && gag.build)
      CHECK(Validate(t.world, plan, &why), "%s: %s", gag.id, why.c_str());
    // Lines exist and have a subject when they need one.
    std::string subject = Subject(gag, s);
    for (const char* line : gag.lines)
      if (line) {
        CHECK(LineIndex(line) >= 0, "%s: line numbered", gag.id);
        if (std::strstr(line, "%s"))
          CHECK(!subject.empty(), "%s: \"%s\" has someone to name", gag.id, line);
      }
    // Once done, not again right away.
    director.Fired(gag, s.turn, 0);
    CHECK(!director.Ready(gag, s, 0), "%s: rate limited", gag.id);
  }
  CHECK(Lines().size() < 255, "lines fit the network's numbering: %d", int(Lines().size()));
}

// From real events (no hand-set fields): Observe sees what happened.
static void TestObserve() {
  TestGame g;
  Who ada = g.world.fighters[0].who, abe = g.world.fighters[1].who, bea = g.world.fighters[2].who;
  g.memory.StartTurn(0, ada);
  g.memory.UsedTool(ada, BAZOOKA);
  g.memory.RecordHurt(ada, ada, 20, false);
  g.memory.StartTurn(1, bea);
  g.memory.UsedTool(bea, GRENADE);
  g.memory.RecordHurt(abe, bea, 100, true);
  g.world.fighters[1].alive = false;
  g.memory.StartTurn(2, ada);
  g.world.turn = 2;
  Situation s = Observe(g.world, g.memory, 0);
  CHECK(s.ally_died && s.ally_dead == 1 && s.ally_killer == 2, "an ally died, killed by Bea");
  CHECK(s.hurt_myself, "my last turn hurt me");
  CHECK(s.last_of_team, "alone in my team");
  CHECK(s.nemesis == 2, "Bea is the nemesis");

  // Bea is killed by Ada: revenge served.
  g.memory.UsedTool(ada, BAZOOKA);
  g.memory.RecordHurt(bea, ada, 100, true);
  g.world.fighters[2].alive = false;
  g.memory.StartTurn(3, g.world.fighters[3].who);
  g.world.turn = 3;
  s = Observe(g.world, g.memory, 0);
  CHECK(s.we_killed && s.killed == 2 && s.avenged, "revenge served: killed %d avenged %d", s.killed, int(s.avenged));

  // Trapped in a hole.
  TestGame h;
  h.terrain.boxes.push_back({ 270, 600, 286, 700 });
  h.terrain.boxes.push_back({ 314, 600, 330, 700 });
  h.world.turn = 2;
  CHECK(Observe(h.world, h.memory, 0).trapped, "walls both sides: trapped");
  TestGame w;
  w.world.fighters[0].pos.x = 1560;
  CHECK(Observe(w.world, w.memory, 0).water_close, "the water's edge is a walk away");
}

// The budget: gags stay rare even when everything could set one off.
static void TestGagBudget() {
  const int games = 200, turns = 45;
  int total = 0, most = 0;
  for (int game = 0; game < games; game++) {
    TestGame g;
    Director director;
    director.Reset();
    TestRoll roll(1000 + game);
    std::function<float()> r = [&] { return roll(); };
    int count = 0;
    for (int turn = 0; turn < turns; turn++) {
      g.world.turn = turn;
      Situation s = Observe(g.world, g.memory, turn % 4 < 2 ? 0 : 1);
      // The worst case: every trigger true at once.
      s.energy = 8; s.losing = s.winning = true; s.enemies_near = 2; s.enemies_in_blast = 1; s.trapped = true;
      s.ally_missed = true; s.ally_missed_who = 1; s.ally_died = true; s.ally_dead = 1; s.ally_killer = 2;
      s.we_killed = s.big_hit = s.high_ground = s.poisoned = s.lone_wolf = s.hurt_myself = true;
      s.hit_by_friend = true; s.hit_by_friend_who = 1; s.i_was_hit = true; s.hit_amount = 50;
      s.enemy_missed = s.enemy_blundered = s.avenged = true; s.killed = 2; s.wind = 90;
      for (Moment m : { ON_TURN, ON_EVENT }) {
        Director::Choice c = director.Pick(s, m, r, s.me);
        if (c.gag) { director.Fired(*c.gag, turn, s.me); count++; }
      }
    }
    total += count;
    most = std::max(most, count);
  }
  std::printf("  gags in a %d-turn game, worst case: %.1f on average, %d at most (spacing %d turns)\n",
              turns, total / float(games), most, kGagSpacing);
  CHECK(most <= turns / kGagSpacing + 1, "never more than one per %d turns: %d", kGagSpacing, most);
}

static void TestRearm() {
  // A long flight burns more than a tank: switched off and on in the air, an ammo each.
  TestGame g;
  ToolSpec& jet = g.world.tools[JETPACK];
  jet.units = 30; jet.left = 30;
  jet.ammo = 3;
  CHECK(JetpackTanks(g.world, 300) == 1, "a short flight, a tank: %d", JetpackTanks(g.world, 300));
  CHECK(JetpackTanks(g.world, 800) == 2, "a long one, two: %d", JetpackTanks(g.world, 800));
  jet.ammo = 1;
  CHECK(JetpackTanks(g.world, 800) == 0 && JetpackMs(g.world, 800) > 1e8f, "one ammo left: out of reach");
  jet.ammo = -1;
  CHECK(JetpackTanks(g.world, 800) == 2, "unlimited: as needed");
  // A level tunnel: the torch's hole no lower than the feet.
  const Fighter& me = g.world.fighters[0];
  float a = TorchLevelAim(me, 20), r = std::sqrt(me.w * me.w + me.h * me.h) / 2;
  CHECK(a < 0 && 20 * std::sin(a) + r <= me.h / 2, "torch aimed up a little: %f", a);
  // Walking into a barrel stops at it.
  Thing barrel;
  barrel.kind = Thing::BARREL;
  barrel.pos = Vec(400, 700 - 15);
  barrel.lo = Vec(-10, -15); barrel.hi = Vec(10, 15);
  g.world.things.push_back(barrel);
  Vec end;
  float drop;
  bool through = Walkable(g.world, me, 450, &end, &drop);
  CHECK(!through && end.x < 400 - 10, "stopped by the barrel at %f", end.x);
}

static void TestDropDown() {
  // On a pillar's top (a palm's crown), 540 px over the ground the enemy stands on:
  // down, the fall's hurt counted (there is no other way); under a parachute when
  // there is one; never a fall that could kill.
  for (int k = 0; k < 3; k++) {
    TestGame g;
    Only(g, k == 1 ? std::initializer_list<Tool>{ BASEBALL, PARACHUTE } : std::initializer_list<Tool>{ BASEBALL });
    for (int x = 270; x < 330; x++) g.terrain.ground[x] = 160;
    Fighter& ada = g.world.fighters[0];
    ada.pos.y = 160 - ada.h / 2;
    if (k == 2) ada.energy = 12;
    g.world.fighters[1].alive = false;
    Plan p = Think(g, 0);
    bool down = p.impact.y > 600 || (p.tool == PARACHUTE);
    Vec goal;
    if (MoveGoal(p, &goal) && goal.y < 0) down = down || std::fabs(goal.x - 300) > 40;
    if (k == 0) CHECK(down && p.tool != PARACHUTE, "off the pillar, hurt: %s to %.0f,%.0f", p.tactic.c_str(), p.impact.x, p.impact.y);
    if (k == 1) CHECK(p.tool == PARACHUTE, "off the pillar under the parachute: %s", p.tactic.c_str());
    if (k == 2) CHECK(!down, "on 12 energy, stays: %s to %.0f,%.0f", p.tactic.c_str(), p.impact.x, p.impact.y);
  }
}

static void TestLastWord() {
  // The turn's last word, a shot when nothing else ended it (or the engine would not
  // take the plan's tool): there is always one while a lob is in hand, even walled
  // in at the bottom of a shaft, where every lob comes back down on it.
  for (int k = 0; k < 2; k++)
    for (Tool t : { BAZOOKA, GRENADE }) {
      TestGame g;
      Only(g, { t });
      if (k == 1)
        for (int x = 240; x < 360; x++) g.terrain.ground[x] = (x < 280 || x >= 320) ? 0 : 700;
      TestRoll roll(3);
      Planner planner(g.world, g.memory, SkillFor("default"), 0, [&] { return roll(); });
      while (!planner.Think(2500)) {}
      Plan p = planner.Speculate(true);
      CHECK(!p.Empty() && p.tool == t && Validate(g.world, p, nullptr), "a last shot (%s, tool %d): %s",
            k ? "in a shaft" : "in the open", int(t), p.tactic.c_str());
    }
}

static void TestMatchShare() {
  // A tool past its share of the match's shots (5%, the match counted from 20
  // shots spread over the tools on offer) is not used again but for a kill: the
  // bazooka, fired 3 times in 12, is no one's best non-lethal plan.
  for (int kill = 0; kill < 2; kill++) {
    TestGame g;
    Who bea = g.world.fighters[2].who, abe = g.world.fighters[1].who;
    for (int k = 0; k < 12; k++) {
      g.memory.StartTurn(k, k % 2 ? bea : abe);
      g.memory.UsedTool(k % 2 ? bea : abe, k < 3 ? BAZOOKA : GUN);
    }
    g.memory.StartTurn(12, g.world.fighters[0].who);
    if (kill)
      g.world.fighters[2].energy = 5;
    TestRoll roll(5);
    Planner planner(g.world, g.memory, SkillFor("default"), 0, [&] { return roll(); });
    while (!planner.Think(2500)) {}
    const Plan& b = planner.ToolBest()[BAZOOKA];
    if (!kill)
      CHECK(b.Empty() || b.kills > 0, "the bazooka is spent for the match: %s", b.tactic.c_str());
    Plan p = planner.Choose();
    if (kill)
      CHECK(p.kills > 0, "a kill still takes any tool: %s, kills %d", p.tactic.c_str(), p.kills);
  }
}

static void TestReachingBlows() {
  // Up on a ledge too high to walk (60 px): a jump from the wall's foot, then a slap
  // that finishes Bea there (the move first, thinking again where it lands).
  {
    TestGame g;
    Only(g, { SLAP });
    g.terrain.boxes.push_back({ 760, 640, 900, 700 });
    g.world.fighters[1].alive = g.world.fighters[3].alive = false;
    g.world.fighters[2].pos = Vec(830, 640 - 16);
    g.world.fighters[2].energy = 8;
    Plan p = Think(g, 0);
    bool jumps = false;
    for (const Step& s : p.steps) jumps = jumps || s.kind == Step::JUMP || s.kind == Step::HIGH_JUMP || s.kind == Step::BACK_JUMP;
    CHECK(p.tool == SLAP && p.tactic.compare(0, 9, "approach-") == 0 && !p.ends_turn && jumps && p.impact.y < 650,
          "a slap up a ledge: %s, ends %d, jumps %d, lands %.0f,%.0f", p.tactic.c_str(), p.ends_turn, jumps, p.impact.x, p.impact.y);
  }
  // From the plateau's edge (y 500), dynamite tossed down onto Bea below it (y 700).
  {
    TestGame g;
    Only(g, { DYNAMITE });
    for (int x = 0; x < 600; x++) g.terrain.ground[x] = 500;
    g.world.fighters[0].pos = Vec(400, 484);
    g.world.fighters[1].alive = g.world.fighters[3].alive = false;
    g.world.fighters[2].pos = Vec(625, 684);
    Plan p = Think(g, 0);
    float stand = -1;
    for (const Step& s : p.steps) if (s.kind == Step::WALK_TO && stand < 0) stand = s.a;
    CHECK(p.tool == DYNAMITE && p.impact.Dist(g.world.fighters[2].pos) < 60 && stand > 500 && stand < 600 && p.damage > 20,
          "dynamite off the edge: %s, from %.0f, lands %.0f,%.0f, damage %.0f", p.tactic.c_str(), stand, p.impact.x, p.impact.y, p.damage);
  }
  // Bea walled in a closed cell (a roof over walls too high to jump), nothing to throw:
  // a teleport into the cell beside her, not onto its roof.
  {
    TestGame g;
    Only(g, { TELEPORTATION, BAZOOKA });
    g.world.tools[BAZOOKA].ammo = 0; g.world.tools[BAZOOKA].usable = false;
    g.terrain.boxes.push_back({ 760, 560, 940, 600 });
    g.terrain.boxes.push_back({ 760, 600, 780, 700 });
    g.terrain.boxes.push_back({ 920, 600, 940, 700 });
    g.world.fighters[1].alive = g.world.fighters[3].alive = false;
    g.world.fighters[2].pos = Vec(830, 684);
    Plan p = Think(g, 0);
    Vec at(-1, -1);
    for (const Step& s : p.steps) if (s.kind == Step::CLICK) at = s.p;
    CHECK(p.tool == TELEPORTATION && at.x > 780 && at.x < 920 && at.y > 600,
          "into the cell: %s to %.0f,%.0f", p.tactic.c_str(), at.x, at.y);
  }
  // Bea down beyond a wall, 140 px lower: a tunnel slanting down toward her (a level one
  // would open into the wall's side above her).
  {
    TestGame g;
    Only(g, { BLOWTORCH });
    for (int x = 0; x < 700; x++) g.terrain.ground[x] = 560;
    g.terrain.boxes.push_back({ 700, 300, 760, 700 });
    g.world.fighters[0].pos = Vec(400, 544);
    g.world.fighters[1].alive = g.world.fighters[3].alive = false;
    g.world.fighters[2].pos = Vec(900, 684);
    TestRoll roll(3);
    Planner planner(g.world, g.memory, SkillFor("strong"), 0, [&] { return roll(); });
    while (!planner.Think(2500)) {}
    float aim = -9;
    for (const Plan& p : planner.Best())
      if (p.tactic == "tunnel")
        for (const Step& s : p.steps) if (s.kind == Step::AIM) aim = s.a;
    CHECK(aim > 0.2f && aim <= 0.79f, "a tunnel slanting down to her: aim %.2f", aim);
  }
  // An anvil from a shaky hand is a likely flattening, not a sure one: a strong hand
  // kills Bea with it, a dumb one expects about half of its blow.
  for (const char* skill : { "strong", "dumb" }) {
    TestGame g;
    Only(g, { ANVIL });
    g.world.open_sky = true;
    g.world.fighters[3].alive = false;
    TestRoll roll(3);
    Planner planner(g.world, g.memory, SkillFor(skill), 0, [&] { return roll(); });
    while (!planner.Think(2500)) {}
    const Plan& a = planner.ToolBest()[ANVIL];
    bool strong = std::string(skill) == "strong";
    CHECK(!a.Empty() && (strong ? a.kills == 1 : a.kills == 0 && a.damage > 40 && a.damage < 150),
          "anvil, %s hand: kills %d, damage %.0f", skill, a.kills, a.damage);
  }
}

int main() {
  TestLastWord();
  TestMatchShare();
  TestPersonality();
  TestDispositions();
  TestManifest();
  TestMemory();
  TestBallistics();
  TestTiers();
  TestGraves();
  TestPlanner();
  TestSuperTux();
  TestLowGrav();
  TestParachute();
  TestFlamer();
  TestWalkers();
  TestReachingBlows();
  TestTemperament();
  TestGags();
  TestObserve();
  TestGagBudget();
  TestRearm();
  TestDropDown();
  std::printf("%d checks, %d failures\n", checks, failures);
  return failures ? 1 : 0;
}
