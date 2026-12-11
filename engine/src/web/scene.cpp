// The world as a display list for the page's GPU renderer (web/scene.h).
//
// One frame is a list of records of 16 32-bit words in wasm memory, read by
// the page (web/src/render/scene.ts) during Module.onScene, synchronously:
// the pixels the records point at are only read then.
//   FRAME   1, width, height, zoom                   the frame's size in pixels; (float)
//           frame pixels per view pixel, the unit of every record that follows
//           (the camera's zoom: map/camera.h)
//   TEXTURE 2, id, pixels, width, height, pitch, alpha, origin, ox, oy
//           a surface the page has not seen; origin (0: unknown): the image
//           file its pixels are from (a C string, under the data directory),
//           from its pixel (ox, oy)
//   RELEASE 3, id                                    a surface freed
//   QUAD    4, id (0: plain colour), sx, sy, sw, sh, a, b, c, d, tx, ty, r, g, b, alpha
//           (floats from sx on) the source rectangle, mapped to frame pixels by
//           x' = a x + c y + tx, y' = b x + d y + ty, its colour times (r, g, b, alpha)
//   GROUND_SIZE 5, width, height, serial, pristine, x, y, image
//           a ground (every cell follows): which one (a new one, or sent
//           again), whether nothing of it has changed since it was loaded,
//           where its image's pixel (0, 0) is (the map's padding), and its
//           image file (a C string under the data directory; 0: unknown)
//   GROUND_CELL 6, x, y, pixels (0: empty), pitch    a 64 x 64 cell of the ground changed
//   GROUND  7                                        the ground, in its layer (at 0, 0)
//   GROUND_FILL 8, id (0: none), r, g, b, a, count, points
//           after GROUND_SIZE, a generated ground's polygon (count points: floats
//           x, y, in its image's pixels), filled with the colour (bytes), then the
//           texture tiled from the ground's origin, even-odd
//   GROUND_IMAGE 9, id, x, y                         then an image merged at x, y
//   GROUND_DIG 10, x, y, radius, border              a circle dug (before its cells),
//           its edge darkened border pixels wide; after GROUND_SIZE, all so far
//   LAYER  11, id, z, a, b, c, d, tx, ty             (floats from z on) what follows
//           is layer id's (SceneLayer), in its pixels: view pixel = (a x + c y + tx, b x + d y + ty)
// Pixels are SDL's ARGB8888 (bytes B, G, R, A), or RGB888 without alpha.
// A surface's id is kept in its SDL userdata from its first blit until it is
// freed, so each is sent once (again under the same id once touched); the
// page uploads it as a texture.
#include <emscripten.h>
#include <SDL.h>
#include <cstring>
#include <map>
#include <vector>

#include "web/scene.h"
#include "game/config.h"
#include "graphic/color.h"
#include "graphic/polygon.h"
#include "graphic/surface.h"
#include "graphic/video.h"
#include "include/app.h"
#include "map/camera.h"
#include "map/map.h"
#include "map/tileitem.h"

enum { FRAME = 1, TEXTURE, RELEASE, QUAD, GROUND_SIZE, GROUND_CELL, GROUND, GROUND_FILL, GROUND_IMAGE, GROUND_DIG, LAYER };
union Word { int32_t i; float f; };
struct Record { Word w[16]; };

bool web::scene_recording = false;
static std::vector<Record> records;
static int next_id = 1;
// Surfaces the page holds, by id: the surface, and its 32-bit copy when it is not 32-bit.
struct Held { SDL_Surface *surface, *copy; bool touched; };
static std::map<int, Held> held;
static std::vector<int> released;
static bool ground_reset = false;
static int ground_serial = 0;
static bool ground_pristine = false;
static Point2i ground_origin;
static std::string ground_image; // under the data directory
static std::vector<int> digs; // the ground's circles dug: x, y, radius, border
static size_t digs_sent = 0;
static std::vector<int> ground_dirty; // cell indices
static std::vector<bool> ground_marked;
static int epoch = 0; // the page renderer's, to send everything again to a new one
static bool presented = false, shown = false;

// The page's renderer, if any: its epoch (a new one has seen nothing yet), else 0.
EM_JS(int, scene_epoch, (), { return Module.onScene ? Module.sceneEpoch || 1 : 0; });
EM_JS(void, scene_render, (const void* list, int n), {
  Module.onScene?.(n ? { heap: HEAPU8, list: list, count: n } : null);
});

static Record& Add(int op)
{
  records.emplace_back();
  Record& r = records.back();
  memset(&r, 0, sizeof r);
  r.w[0].i = op;
  return r;
}

static int Id(SDL_Surface* s) { return (int)(intptr_t)s->userdata; }

// Image files the surfaces' pixels are from, and where in them.
struct Origin { std::string path; Point2i offset; };
static std::map<const SDL_Surface*, Origin> origins;

// `path` under the data directory, or "".
static std::string UnderData(const std::string& path)
{
  const std::string& data = Config::GetInstance()->GetDataDir();
  if (path.compare(0, data.size(), data) != 0)
    return "";
  size_t start = path.find_first_not_of('/', data.size());
  return path.substr(start == std::string::npos ? path.size() : start);
}

void web::SceneOrigin(const Surface& surface, const std::string& path)
{
  std::string under = UnderData(path);
  if (!surface.IsNull() && !under.empty())
    origins[surface.GetSurface()] = Origin{ under, Point2i() };
}

void web::SceneOrigin(const Surface& surface, const Surface& from, const Point2i& offset)
{
  if (surface.IsNull() || from.IsNull() || surface.GetSurface() == from.GetSurface())
    return;
  std::map<const SDL_Surface*, Origin>::const_iterator o = origins.find(from.GetSurface());
  if (o != origins.end())
    origins[surface.GetSurface()] = Origin{ o->second.path, o->second.offset + offset };
}

static void Announce(int id, const Held& h)
{
  SDL_Surface* s = h.copy ? h.copy : h.surface;
  Record& r = Add(TEXTURE);
  r.w[1].i = id;
  r.w[2].i = (int)(intptr_t)s->pixels;
  r.w[3].i = s->w;
  r.w[4].i = s->h;
  r.w[5].i = s->pitch;
  r.w[6].i = s->format->Amask != 0;
  std::map<const SDL_Surface*, Origin>::const_iterator o = origins.find(h.surface);
  if (o != origins.end()) {
    r.w[7].i = (int)(intptr_t)o->second.path.c_str();
    r.w[8].i = o->second.offset.x;
    r.w[9].i = o->second.offset.y;
  }
}

// A 32-bit copy of a surface in another format, or locked to be read (RLE).
static SDL_Surface* Copy(SDL_Surface* s)
{
  Uint32 f = s->format->format;
  if ((f == SDL_PIXELFORMAT_ARGB8888 || f == SDL_PIXELFORMAT_RGB888) && !SDL_MUSTLOCK(s))
    return NULL;
  return SDL_ConvertSurfaceFormat(s, s->format->Amask || SDL_HasColorKey(s) ? SDL_PIXELFORMAT_ARGB8888
                                                                           : SDL_PIXELFORMAT_RGB888, 0);
}

// The surface's id, sent to the page the first time (and again once touched).
static int Texture(const Surface& surface)
{
  SDL_Surface* s = const_cast<SDL_Surface*>(surface.GetSurface());
  int id = Id(s);
  if (id && !held[id].touched)
    return id;
  if (!id) {
    id = next_id++;
    s->userdata = (void*)(intptr_t)id;
  }
  Held& h = held[id];
  if (h.copy)
    SDL_FreeSurface(h.copy);
  h.surface = s;
  h.copy = Copy(s);
  h.touched = false;
  Announce(id, h);
  return id;
}

void web::SceneFreed(SDL_Surface* s)
{
  origins.erase(s);
  int id = Id(s);
  std::map<int, Held>::iterator h = held.find(id);
  if (h == held.end())
    return;
  if (h->second.copy)
    SDL_FreeSurface(h->second.copy);
  held.erase(h);
  released.push_back(id);
  s->userdata = NULL;
}

void web::SceneTouched(Surface& surface)
{
  if (!surface.IsNull() && Id(surface.GetSurface()))
    held[Id(surface.GetSurface())].touched = true;
}

static Point2i Cells() { return GetWorld().ground.GetCellCount(); }

void web::GroundLoaded(const Point2i& origin, const std::string& image)
{
  ground_origin = origin;
  ground_image = UnderData(image);
  digs.clear();
  digs_sent = 0;
  ground_reset = ground_pristine = true;
  ground_serial++;
}

void web::GroundDug(const Point2i& center, int radius, int border)
{
  digs.insert(digs.end(), { center.x, center.y, radius, border });
}

void web::GroundChanged(const Rectanglei& world)
{
  ground_pristine = false;
  Point2i n = Cells(), from = (world.GetPosition() >> CELL_BITS).clamp(Point2i(), n - 1),
          to = (world.GetBottomRightPoint() >> CELL_BITS).clamp(Point2i(), n - 1);
  if ((int)ground_marked.size() != n.x * n.y)
    return; // not sent yet: all of it will be
  for (int y = from.y; y <= to.y; y++)
    for (int x = from.x; x <= to.x; x++)
      if (!ground_marked[y * n.x + x]) {
        ground_marked[y * n.x + x] = true;
        ground_dirty.push_back(y * n.x + x);
      }
}

// The generated ground's shapes (GroundShape): a polygon (its exact points,
// not the whole pixels it is rasterised from), or an image at a position.
struct Shape { std::vector<float> points; Color color; Surface image; Point2i position; };
static std::vector<Shape> shapes;

void web::GroundShape(Polygon& polygon)
{
  Shape shape;
  for (const Point2d& p : polygon.GetPoints()) {
    shape.points.push_back(p.x.tofloat());
    shape.points.push_back(p.y.tofloat());
  }
  shape.color = polygon.IsPlaneColor() ? polygon.GetPlaneColor() : Color(0, 0, 0, 0);
  if (polygon.IsTextured())
    shape.image = *polygon.GetTexture();
  shapes.push_back(shape);
}

void web::GroundShape(const Surface& image, const Point2i& position)
{
  Shape shape;
  shape.image = image;
  shape.position = position;
  shapes.push_back(shape);
}

void web::GroundShapesClear() { shapes.clear(); }

static void SendShapes()
{
  for (const Shape& s : shapes) {
    int id = s.image.IsNull() ? 0 : Texture(s.image);
    if (s.points.empty()) {
      Record& r = Add(GROUND_IMAGE);
      r.w[1].i = id;
      r.w[2].i = s.position.x;
      r.w[3].i = s.position.y;
      continue;
    }
    Record& r = Add(GROUND_FILL);
    r.w[1].i = id;
    r.w[2].i = s.color.GetRed();
    r.w[3].i = s.color.GetGreen();
    r.w[4].i = s.color.GetBlue();
    r.w[5].i = s.color.GetAlpha();
    r.w[6].i = s.points.size() / 2;
    r.w[7].i = (int)(intptr_t)s.points.data();
  }
}

static void SendGround()
{
  const Ground& ground = GetWorld().ground;
  Point2i n = Cells();
  if (ground_reset) {
    ground_reset = false;
    Record& r = Add(GROUND_SIZE);
    r.w[1].i = ground.GetSizeX();
    r.w[2].i = ground.GetSizeY();
    r.w[3].i = ground_serial;
    r.w[4].i = ground_pristine;
    r.w[5].i = ground_origin.x;
    r.w[6].i = ground_origin.y;
    r.w[7].i = ground_image.empty() ? 0 : (int)(intptr_t)ground_image.c_str();
    ground_marked.assign(n.x * n.y, true);
    ground_dirty.clear();
    for (int i = 0; i < n.x * n.y; i++)
      ground_dirty.push_back(i);
    SendShapes();
    digs_sent = 0;
  }
  for (; digs_sent < digs.size(); digs_sent += 4) {
    Record& r = Add(GROUND_DIG);
    for (int k = 0; k < 4; k++)
      r.w[1 + k].i = digs[digs_sent + k];
  }
  for (int i : ground_dirty) {
    Point2i cell(i % n.x, i / n.x);
    int pitch = 0;
    const uint8_t* pixels = ground.CellPixels(cell, pitch);
    Record& r = Add(GROUND_CELL);
    r.w[1].i = cell.x << CELL_BITS;
    r.w[2].i = cell.y << CELL_BITS;
    r.w[3].i = (int)(intptr_t)pixels;
    r.w[4].i = pitch;
    ground_marked[i] = false;
  }
  ground_dirty.clear();
}

void web::SceneBegin()
{
  int e = scene_epoch();
  scene_recording = e && GetMainWindow().GetSurface()->format->BytesPerPixel == 4;
  if (!scene_recording)
    return;
  records.clear();
  Record& r = Add(FRAME); // first: the page sizes its frame from it
  r.w[1].i = GetMainWindow().GetWidth();
  r.w[2].i = GetMainWindow().GetHeight();
  r.w[3].f = Camera::GetConstInstance()->GetZoom();
  if (e != epoch) { // a new renderer: everything again
    epoch = e;
    released.clear();
    for (std::map<int, Held>::iterator h = held.begin(); h != held.end(); ++h)
      Announce(h->first, h->second);
    ground_reset = true;
  }
  for (int id : released)
    Add(RELEASE).w[1].i = id;
  released.clear();
  SendGround();
}

void web::SceneEnd()
{
  if (!scene_recording)
    return;
  scene_recording = false;
  scene_render(records.data(), records.size() * 16);
  presented = shown = true;
}

bool web::ScenePresented()
{
  bool p = presented;
  presented = false;
  if (!p && shown) { // the software frame is shown again
    shown = false;
    scene_render(NULL, 0);
    AppWarmux::GetInstance()->RefreshDisplay(); // its last software frame is old
  }
  return p;
}

void web::SceneQuad(const Surface& src, const Rectanglei& rect, const float m[6], float alpha)
{
  int id = Texture(src);
  Record& r = Add(QUAD);
  r.w[1].i = id;
  r.w[2].f = rect.GetPositionX();
  r.w[3].f = rect.GetPositionY();
  r.w[4].f = rect.GetSizeX();
  r.w[5].f = rect.GetSizeY();
  for (int i = 0; i < 6; i++)
    r.w[6 + i].f = m[i];
  r.w[12].f = r.w[13].f = r.w[14].f = 1;
  r.w[15].f = alpha;
}

void web::SceneBlit(const Surface& src, const Rectanglei* src_rect, const Point2i& dst)
{
  Rectanglei rect = src_rect ? *src_rect : Rectanglei(Point2i(), src.GetSize());
  SceneBlit(src, rect, Rectanglei(dst, rect.GetSize()));
}

void web::SceneBlit(const Surface& src, const Rectanglei& rect, const Rectanglei& dst)
{
  SDL_Surface* s = const_cast<SDL_Surface*>(src.GetSurface());
  SDL_BlendMode mode;
  Uint8 alpha = 255;
  SDL_GetSurfaceBlendMode(s, &mode);
  if (mode != SDL_BLENDMODE_NONE)
    SDL_GetSurfaceAlphaMod(s, &alpha);
  const float m[6] = { dst.GetSizeX() / float(rect.GetSizeX()), 0, 0, dst.GetSizeY() / float(rect.GetSizeY()),
                       float(dst.GetPositionX()), float(dst.GetPositionY()) };
  SceneQuad(src, rect, m, alpha / 255.0f);
}

static Record& Colored(const Color& c)
{
  Record& r = Add(QUAD);
  r.w[12].f = c.GetRed() / 255.0f;
  r.w[13].f = c.GetGreen() / 255.0f;
  r.w[14].f = c.GetBlue() / 255.0f;
  r.w[15].f = c.GetAlpha() / 255.0f;
  r.w[4].f = r.w[5].f = 1; // a pixel of plain colour, stretched
  return r;
}

void web::SceneBox(const Rectanglei& rect, const Color& color)
{
  Record& r = Colored(color);
  r.w[6].f = rect.GetSizeX();
  r.w[9].f = rect.GetSizeY();
  r.w[10].f = rect.GetPositionX();
  r.w[11].f = rect.GetPositionY();
}

// A line one pixel wide, through the centres of the end pixels.
void web::SceneLine(const Point2i& from, const Point2i& to, const Color& color)
{
  float dx = to.x - from.x, dy = to.y - from.y, len = sqrtf(dx * dx + dy * dy);
  if (len == 0) { dx = 1; len = 1; }
  float ux = dx / len, uy = dy / len;
  Record& r = Colored(color);
  r.w[6].f = dx + ux;  r.w[7].f = dy + uy; // along, one pixel longer: both ends covered
  r.w[8].f = -uy;      r.w[9].f = ux;      // across, one pixel
  r.w[10].f = from.x + 0.5f - ux / 2 + uy / 2;
  r.w[11].f = from.y + 0.5f - uy / 2 - ux / 2;
}

void web::SceneGround()
{
  Point2i origin = -Camera::GetInstance()->GetPosition();
  const float m[6] = { 1, 0, 0, 1, float(origin.x), float(origin.y) };
  SceneLayer(LAYER_GROUND, Z_GROUND, m);
  Add(GROUND);
}

void web::SceneLayer(int id, float z, const float m[6])
{
  if (!scene_recording)
    return;
  static const float same[6] = { 1, 0, 0, 1, 0, 0 };
  Record& r = Add(LAYER);
  r.w[1].i = id;
  r.w[2].f = z;
  for (int i = 0; i < 6; i++)
    r.w[3 + i].f = (m ? m : same)[i];
}
