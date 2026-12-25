// The world as text (web/text.h). The page picks the characters.
#include <emscripten.h>
#include <algorithm>
#include <cmath>
#include <string>
#include <vector>

#include "web/bridge.h"
#include "web/text.h"
#include "character/character.h"
#include "graphic/video.h"
#include "include/app.h"
#include "map/camera.h"
#include "map/map.h"
#include "object/objects_list.h"
#include "particles/particle.h"
#include "team/team.h"
#include "team/teams_list.h"
#include "weapon/grapple.h"
#include "weapon/weapon.h"

// cells: a byte each, by rows, or 0 when as last sent: which quarters are
// ground (1 top left, 2 top right, 4 bottom left, 8 bottom right).
// left, top: the first cell's column and row in the world; MARGIN cells of it
// lie out of the view on each side, seen while the page glides it.
// w, h: a cell's size in frame pixels. water: its first row in the world, -1 none.
// things: int32 {id, kind, column, row (in the world), detail} each, the last on
// top; the same thing keeps its id.
EM_JS(void, text_frame, (const unsigned char* cells, int left, int top, int cols, int rows, float w, float h, int water, const int* things, int n), {
  Module.onText?.({ cells: cells ? HEAPU8.slice(cells, cells + cols * rows) : null, left, top, cols, rows, w, h, water,
    things: HEAP32.slice(things >> 2, (things >> 2) + 5 * n) });
});
static const int MARGIN = 2; // (web/src/abacus/world.ts)

// (web/src/abacus/glyphs.ts THINGS, in this order)
enum Thing { FIGHTER, AIM, CROSSHAIR, ROPE, PARTICLE, MEDKIT, BONUS, BARREL, MINE, GNU, PLANE, DYNAMITE, FOOTBOMB, POLECAT, SHOT };

static std::vector<unsigned char> grid;
static std::vector<int> things;

// The grid over the view: its cells' size in world pixels, the view's first cell.
struct Grid {
  float w, h;
  int left, top, cols, rows;
  Grid()
  {
    const Camera* camera = Camera::GetConstInstance();
    float scale = camera->GetBase() / camera->GetZoom();
    w = web::CELL_W * scale; h = web::CELL_H * scale;
    Point2i pos = camera->GetPosition(), size = camera->GetSize(); // (on a cell's corner)
    left = lroundf(pos.x / w) - MARGIN; top = lroundf(pos.y / h) - MARGIN;
    cols = int(ceilf(size.x / w)) + 2 * MARGIN; rows = int(ceilf(size.y / h)) + 2 * MARGIN;
  }
  int Column(int x) const { return floorf(x / w); }
  int Row(int y) const { return floorf(y / h); }
  // The quarters of a cell that are ground, by their centres
  int Ground(int column, int row) const
  {
    const Map& world = GetWorld();
    int mask = 0;
    for (int q = 0; q < 4; q++) {
      int x = (column + (q & 1 ? 0.75f : 0.25f)) * w, y = (row + (q & 2 ? 0.75f : 0.25f)) * h;
      if (x >= 0 && y >= 0 && x < world.GetWidth() && y < world.GetHeight() && !world.IsInVacuum(x, y)) mask |= 1 << q;
    }
    return mask;
  }
  // The row where what is centred at x, y shows: on the ground, not in it
  int Standing(int x, int y) const
  {
    int column = Column(x), row = Row(y);
    for (int up = 0; up < 2; up++)
      if (Ground(column, row - up) == 0) return row - up;
    return row;
  }
};

static void Add(const Grid& g, int id, Thing kind, int column, int row, int detail = 0)
{
  if (column < g.left || row < g.top || column >= g.left + g.cols || row >= g.top + g.rows) return;
  int v[] = { id, kind, column, row, detail };
  things.insert(things.end(), v, v + 5);
}
static int Id(const PhysicalObj* object) { return int(intptr_t(object)); }

static Thing KindOf(const std::string& name)
{
  static const struct { const char* name; Thing kind; } KINDS[] = {
    { "medkit", MEDKIT }, { "bonus_box", BONUS }, { "barrel", BARREL }, { "mine", MINE }, { "gnu", GNU },
    { "air_attack_plane", PLANE }, { "dynamite_bullet", DYNAMITE }, { "footbomb", FOOTBOMB }, { "polecat", POLECAT },
  };
  for (const auto& k : KINDS) if (name == k.name) return k.kind;
  return SHOT;
}

// `n` marks along a line, each the same from frame to frame
static void Line(const Grid& g, Thing kind, const Point2i& a, const Point2i& b, int from, int steps)
{
  for (int i = 0; i <= steps; i++)
    Add(g, -(kind * 1000 + from + i), kind, g.Column(a.x + (b.x - a.x) * i / steps), g.Row(a.y + (b.y - a.y) * i / steps));
}

void web::ReportText()
{
  const Grid g;
  const size_t MAX_PARTICLES = 80;
  static const int AIM_FROM = 40, AIM_TO = 170; // world pixels from the gun: far enough to tell angles apart by cells

  // The terrain: read again only when the view moved by a cell or the ground
  // changed (as the minimap knows it: every hole and girder redraws it)
  static int last[6];
  static uint last_ground = 0;
  static double last_sent = 0;
  int now[6] = { g.left, g.top, g.cols, g.rows, int(g.w * 100), GetWorld().GetWidth() };
  uint ground = GetWorld().ground.GetLastPreviewRedrawTime();
  bool moved = !std::equal(now, now + 6, last) || ground != last_ground || emscripten_get_now() - last_sent > 1000; // (a page that just began listening)
  if (moved) {
    std::copy(now, now + 6, last);
    last_ground = ground;
    last_sent = emscripten_get_now();
    grid.resize(g.cols * g.rows);
    for (int r = 0; r < g.rows; r++)
      for (int c = 0; c < g.cols; c++)
        grid[r * g.cols + c] = g.Ground(g.left + c, g.top + r);
  }

  things.clear();
  size_t particles = 0;
  for (Particle* p : ParticleEngine::GetList())
    if (!p->IsGhost() && particles++ < MAX_PARTICLES) Add(g, Id(p), PARTICLE, g.Column(p->GetCenterX()), g.Row(p->GetCenterY()));
  FOR_EACH_OBJECT(object) {
    Point2i at = (*object)->GetCenter();
    Thing kind = KindOf((*object)->GetName());
    bool lies = kind == MEDKIT || kind == BONUS || kind == BARREL || kind == MINE;
    Add(g, Id(*object), kind, g.Column(at.x), lies ? g.Standing(at.x, at.y) : g.Row(at.y));
  }
  const Weapon& weapon = ActiveTeam().GetWeapon();
  if (const Grapple* grapple = dynamic_cast<const Grapple*>(&weapon)) {
    std::list<Point2i> rope = grapple->GetRope();
    int knots = 1;
    for (auto a = rope.begin(); a != rope.end() && std::next(a) != rope.end(); a++) {
      Point2i b = *std::next(a);
      int steps = std::max(1.0f, std::max(std::abs(b.x - a->x) / g.w, std::abs(b.y - a->y) / g.h));
      Line(g, ROPE, *a, b, knots, steps);
      knots += steps + 1;
    }
  }
  if (ActiveTeam().crosshair.IsShown()) {
    double angle = ActiveCharacter().GetFiringAngle().tofloat();
    Point2i gun = weapon.GetGunHolePosition();
    auto at = [&](int ray) { return Point2i(gun.x + int(ray * std::cos(angle)), gun.y + int(ray * std::sin(angle))); };
    Line(g, AIM, at(AIM_FROM), at(AIM_TO), 1, 6);
    Point2i end = at(AIM_TO);
    Add(g, -1, CROSSHAIR, g.Column(end.x), g.Row(end.y));
  }
  // The fighters, in the order of the labels (web/overlay.cpp): detail their
  // place there, + 1000 the active one, + 2000 a dead one
  int i = 0, active = -1;
  const Character* active_one = NULL;
  for (Team* t : GetTeamsList().playing_list)
    for (Team::iterator c = t->begin(); c != t->end(); ++c, i++) {
      if (!c->MustBeDrawn()) continue;
      Point2i at = c->GetCenter();
      if (c->IsActiveCharacter() && !c->IsDead()) { active = i; active_one = &*c; continue; }
      Add(g, Id(&*c), FIGHTER, g.Column(at.x), g.Standing(at.x, at.y), i + (c->IsDead() ? 2000 : 0));
    }
  if (active_one) { // on top
    Point2i at = active_one->GetCenter();
    Add(g, Id(active_one), FIGHTER, g.Column(at.x), g.Standing(at.x, at.y), active + 1000);
  }

  const Water& water = GetWorld().water;
  const Camera* camera = Camera::GetConstInstance();
  text_frame(moved ? grid.data() : NULL, g.left, g.top, g.cols, g.rows, g.w * camera->GetZoom(), g.h * camera->GetZoom(),
             water.IsActive() ? g.Row(GetWorld().GetHeight() - int(water.GetSelfHeight())) : -1, things.data(), things.size() / 5);
}
