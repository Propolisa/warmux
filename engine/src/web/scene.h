// The world as a display list for the page's GPU renderer (web/scene.cpp,
// web/src/render; docs/ARCHITECTURE.md "World renderer"). While Game::Draw
// records, what would be drawn onto the main window is recorded instead:
// image blits as textured quads (sprites with their rotation, scale, flip and
// alpha), boxes and lines as coloured quads, and the ground as one layer that
// the page keeps in step with the engine's tiles. Natively nothing records:
// these are no-ops, so callers need no #ifdef.
#ifndef WARMUX_WEB_SCENE_H
#define WARMUX_WEB_SCENE_H

#include <string>
#include <WARMUX_point.h>
#include <WARMUX_rectangle.h>

class Color;
class Polygon;
class Surface;
struct SDL_Surface;

namespace web {

#ifdef __EMSCRIPTEN__
extern bool scene_recording;
// Game::Draw is recording (the page renders the world): drawing onto `target` records.
inline bool Scene(const Surface& target);
// Game::Draw brackets its drawing; SceneEnd hands the list to the page (false:
// the page has no renderer, the frame was drawn in software instead).
void SceneBegin();
void SceneEnd();
// The last frame was the page's: Video::Flip has nothing to present.
bool ScenePresented();
// A blit of `src` (its `src_rect`, its whole surface if NULL) at `dst`, in frame pixels.
void SceneBlit(const Surface& src, const Rectanglei* src_rect, const Point2i& dst);
// `src_rect` of `src` stretched over `dst`.
void SceneBlit(const Surface& src, const Rectanglei& src_rect, const Rectanglei& dst);
// `src` drawn by an affine map from its pixels to frame pixels:
// x' = a x + c y + tx, y' = b x + d y + ty.
void SceneQuad(const Surface& src, const Rectanglei& src_rect, const float m[6], float alpha);
void SceneBox(const Rectanglei& rect, const Color& color);
void SceneLine(const Point2i& from, const Point2i& to, const Color& color);
// The ground's layer, here in the drawing order, at its place under the camera.
void SceneGround();
// The ground's pixels changed (dug, a sprite put or merged): its cells are sent again.
void GroundChanged(const Rectanglei& world);
// A circle dug in the ground (map/tileitem.cpp), its edge darkened `border`
// pixels wide: sent before its cells, so that the page draws its edges round.
void GroundDug(const Point2i& center, int radius, int border);
// A new ground was loaded, its image's pixel (0, 0) at `origin`: all of it is sent.
void GroundLoaded(const Point2i& origin);
// A surface's pixels changed after the page got them: it is sent again where drawn.
void SceneTouched(Surface& surface);
// An SDL surface is about to be freed: the page forgets its texture.
void SceneFreed(SDL_Surface* surface);
// Where a surface's pixels come from, so that the page can draw the image's
// vector art instead (web/public/hd/world): the image file `path`, or the
// pixels of `from` at `offset` (a crop, a format conversion).
void SceneOrigin(const Surface& surface, const std::string& path);
void SceneOrigin(const Surface& surface, const Surface& from, const Point2i& offset);
// A generated ground (map/random_map.cpp) as it is drawn: its polygons (each
// filled with its colour, then its texture tiled from the map's origin) and
// the images merged onto them, in order. Sent with the ground, so that the
// page draws them as shapes, sharp at any zoom; forgotten when a map loads.
void GroundShape(Polygon& polygon);
void GroundShape(const Surface& image, const Point2i& position);
void GroundShapesClear();
#else
inline bool Scene(const Surface&) { return false; }
inline void SceneBegin() {}
inline void SceneEnd() {}
inline bool ScenePresented() { return false; }
inline void SceneBlit(const Surface&, const Rectanglei*, const Point2i&) {}
inline void SceneBlit(const Surface&, const Rectanglei&, const Rectanglei&) {}
inline void SceneQuad(const Surface&, const Rectanglei&, const float[6], float) {}
inline void SceneBox(const Rectanglei&, const Color&) {}
inline void SceneLine(const Point2i&, const Point2i&, const Color&) {}
inline void SceneGround() {}
inline void GroundChanged(const Rectanglei&) {}
inline void GroundLoaded(const Point2i&) {}
inline void GroundDug(const Point2i&, int, int) {}
inline void SceneTouched(Surface&) {}
inline void SceneFreed(SDL_Surface*) {}
inline void SceneOrigin(const Surface&, const std::string&) {}
inline void SceneOrigin(const Surface&, const Surface&, const Point2i&) {}
inline void GroundShape(Polygon&) {}
inline void GroundShape(const Surface&, const Point2i&) {}
inline void GroundShapesClear() {}
#endif

} // namespace web

#ifdef __EMSCRIPTEN__
#include "graphic/video.h"
inline bool web::Scene(const Surface& target)
{
  return scene_recording && target.GetSurface() == GetMainWindow().GetSurface();
}
#endif

#endif
