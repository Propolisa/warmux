/******************************************************************************
 *  Warmux is a convivial mass murder game.
 *  Copyright (C) 2001-2011 Warmux Team.
 *
 *  This program is free software; you can redistribute it and/or modify
 *  it under the terms of the GNU General Public License as published by
 *  the Free Software Foundation; either version 2 of the License, or
 *  (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful,
 *  but WITHOUT ANY WARRANTY; without even the implied warranty of
 *  MERCHANTABILITY or FITNESS FOR A ARTICULAR PURPOSE.  See the
 *  GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU GeneralPublic License
 *  along with this program; if not, write to the Free Software
 *  Foundation, Inc., 59 Temple Place - Suite 330, Boston, MA 02111-1307, USA
 ******************************************************************************
 * Handle a SDL Surface
 *****************************************************************************/

#include <iostream>
#include <SDL.h>
#include <SDL2_gfxPrimitives.h>
#include <SDL_image.h>
#include <SDL2_rotozoom.h>

#include "graphic/surface.h"
#include "graphic/video.h"
#include "map/camera.h"
#include "tool/math_tools.h"
#include "web/bridge.h"
#include "web/scene.h"


#include "graphic/fading_effect.h"

/**
 * Constructor building a surface by reading the image from a file.
 *
 * @param filename_str A string containing the path to the graphic file.
 */
Surface::Surface(const std::string &filename)
{
  surface = NULL;
  autoFree = true;
  if (!ImgLoad(filename))
    Error(Format("Unable to open image file '%s': %s", filename.c_str(), IMG_GetError()));
}

/**
 * Copy constructor: build a surface from an other surface.
 *
 * The two surfaces share the same graphic data.
 */
Surface::Surface(const Surface &src)
{
  surface = src.surface;
  autoFree = true;
  if (!IsNull())
    surface->refcount++;
}

Surface &Surface::operator=(const Surface & src)
{
  AutoFree();
  surface = src.surface;
  autoFree = true;
  if (!IsNull())
    surface->refcount++;

  return *this;
}

/**
 * Free the memory occupied by the surface.
 *
 * The memory is really freed if the reference counter reach 0.
 */
void Surface::Free()
{
  if (!IsNull()) {
    if (surface->refcount == 1)
      web::SceneFreed(surface);
    SDL_FreeSurface(surface);
    surface = NULL;
  }
}

/**
 * Create a new surface.
 *
 * @param size
 * @param flags
 * @param useAlpha
 */
// Surfaces without alpha use the frame buffer format so blits onto it are
// plain copies; surfaces with alpha all share one 32-bit format.
static const Uint32 ALPHA_FORMAT = SDL_PIXELFORMAT_ARGB8888;
static Uint32 ScreenFormat() { return GetMainWindow().GetSurface()->format->format; }

void Surface::NewSurface(const Point2i &size, bool useAlpha)
{
  if (autoFree)
    Free();

  surface = SDL_CreateRGBSurfaceWithFormat(0, size.x, size.y, 0,
                                           useAlpha ? ALPHA_FORMAT : ScreenFormat());
  if (!surface)
    Error(std::string("Can't create SDL RGB(A) surface: ") + SDL_GetError());
}

void Surface::SetBlending(bool blend)
{
  SDL_SetSurfaceBlendMode(surface, blend ? SDL_BLENDMODE_BLEND : SDL_BLENDMODE_NONE);
}

void Surface::SetAlphaMod(Uint8 alpha)
{
  SDL_SetSurfaceAlphaMod(surface, alpha);
  SetBlending(true);
}

/**
 * Lock the surface to permit direct access.
 *
 */
void Surface::Lock()
{
  if (SDL_MUSTLOCK(surface)) {
    if (SDL_LockSurface(surface) < 0) {
      fprintf(stderr, "Failed to lock surface: %s\n", SDL_GetError());
      exit(-1);
    }
  }
}

/**
 * Unlock the surface.
 *
 */
void Surface::Unlock()
{
  SDL_UnlockSurface(surface);
}

void Surface::SwapClipRect(Rectanglei& rect)
{
  SDL_Rect newClipRect = GetSDLRect(rect);
  SDL_Rect oldClipRect;

  SDL_GetClipRect(surface, &oldClipRect);
  SDL_SetClipRect(surface, &newClipRect);

  rect.SetPositionX(oldClipRect.x);
  rect.SetPositionY(oldClipRect.y);
  rect.SetSizeX(oldClipRect.w);
  rect.SetSizeY(oldClipRect.h);
}


// The world is drawn onto the main window in view pixels (world pixels from
// the camera), which the camera's zoom scales to frame pixels: the frame's
// cost stays its size, whatever the zoom (map/camera.h). Natively, and out of
// games, the zoom is 1.
static bool Zoomed(const SDL_Surface* s)
{
  return s == GetMainWindow().GetSurface() && Camera::GetConstInstance()->GetZoom() != 1;
}
static float Zoom(const SDL_Surface* s)
{
  return Zoomed(s) ? Camera::GetConstInstance()->GetZoom() : 1;
}
static Rectanglei ToFrame(const SDL_Surface* s, const Rectanglei& view)
{
  return Zoomed(s) ? Camera::GetConstInstance()->ViewToFrame(view) : view;
}

int Surface::Blit(const Surface& src, SDL_Rect *srcRect, SDL_Rect *dstRect)
{
  if (web::Scene(*this)) {
    Rectanglei rect;
    if (srcRect)
      rect = Rectanglei(srcRect->x, srcRect->y, srcRect->w, srcRect->h);
    web::SceneBlit(src, srcRect ? &rect : NULL, dstRect ? Point2i(dstRect->x, dstRect->y) : Point2i());
    return 0;
  }
  if (Zoomed(surface)) {
    Rectanglei part = srcRect ? Rectanglei(srcRect->x, srcRect->y, srcRect->w, srcRect->h) : Rectanglei(Point2i(), src.GetSize());
    return BlitStretched(src, part, Rectanglei(dstRect ? Point2i(dstRect->x, dstRect->y) : Point2i(), part.GetSize()));
  }
  int ret = SDL_BlitSurface(src.surface, srcRect, surface, dstRect);
  if (ret < 0) {
    printf("Blit failed (code=%i): %s\n", ret, SDL_GetError());
  }
  return ret;
}

int Surface::BlitStretched(const Surface& src, const Rectanglei& srcRect, const Rectanglei& dstRect)
{
  if (web::Scene(*this)) {
    web::SceneBlit(src, srcRect, dstRect);
    return 0;
  }
  SDL_Rect part = GetSDLRect(srcRect), frame = GetSDLRect(ToFrame(surface, dstRect));
  return SDL_BlitScaled(src.surface, &part, surface, &frame);
}

/**
 * Blit a surface (src) on the current surface at a certain position (dst)
 *
 * @src The source surface.
 * @dst A point defining the destination coordinate on the current surface.
 */
int Surface::Blit(const Surface& src, const Point2i &dst)
{
  SDL_Rect dstRect = GetSDLRect(dst);

  return Blit(src, NULL, &dstRect);
}

/**
 * Blit a part (srcRect) of surface (src) at a certaint position (dst) of the current surface/
 *
 * @param src
 * @param srcRect
 * @param dstPoint
 */
int Surface::Blit(const Surface& src, const Rectanglei &srcRect, const Point2i &dstPoint)
{
  SDL_Rect sdlSrcRect = GetSDLRect(srcRect);
  SDL_Rect sdlDstRect = GetSDLRect(dstPoint);

  return Blit(src, &sdlSrcRect, &sdlDstRect);
}

/**
 * Merge a sprite (spr) with current Surface at a given position.
 *
 * No more buggy but slow ! :) Don't use it for quick blit. Needed by the ground generator.
 *
 * @param spr
 * @param position
 */
void Surface::MergeSurface(Surface &spr, const Point2i &pos)
{
  spr.Lock();
  Lock();

  SDL_PixelFormat* cur_fmt = surface->format;
  SDL_PixelFormat * spr_fmt = spr.surface->format;

  // for each pixel lines of a source image
  if (cur_fmt->BytesPerPixel == spr_fmt->BytesPerPixel && cur_fmt->BytesPerPixel == 4) {
    int     cur_pitch = (surface->pitch>>2);
    Uint32* cur_ptr   = (Uint32*)surface->pixels;
    int     spr_pitch = (spr.surface->pitch>>2);
    Uint32* spr_ptr   = (Uint32*)spr.surface->pixels;
    Uint32  spr_pix, cur_pix, a, p_a;
    Point2i offset;

    offset.y = (pos.y > 0) ? 0 : -pos.y;

    cur_ptr += pos.x + (pos.y + offset.y) * cur_pitch;
    spr_ptr += offset.y * spr_pitch;

    // Same masks: use more optimized version
    if (cur_fmt->Amask == spr_fmt->Amask) {
      Uint32  ashift    = cur_fmt->Ashift;
      Uint32  amask     = cur_fmt->Amask;
      // shift necessary to move the RGB triplet into the LSBs
      Uint32  shift     = (ashift) ? 0 : 8;

      for (; offset.y < spr.GetHeight() && pos.y + offset.y < GetHeight(); offset.y++) {
        for (offset.x = (pos.x > 0 ? 0 : -pos.x); offset.x < spr.GetWidth() && pos.x + offset.x < GetWidth(); offset.x++) {
          // Retrieving a pixel of sprite to merge
          spr_pix = spr_ptr[offset.x];
          cur_pix = cur_ptr[offset.x];

          a   = (spr_pix&amask)>>ashift;
          p_a = (cur_pix&amask)>>ashift;

          if (a == SDL_ALPHA_OPAQUE || (!p_a && a)) // new pixel with no alpha or nothing on previous pixel
            cur_ptr[offset.x] = spr_pix;
          else if (a) { // alpha is lower => merge color with previous value
            uint f_a  = a + 1;
            uint f_ca = 256 - f_a;

            // A will be discarded either by this shift or the bitmasks used
            cur_pix >>= shift;
            spr_pix >>= shift;
            // Only do 2 components at a time, and avoid one component overflowing
            // to bleed into other components
            Uint32 tmp = ((cur_pix&0xFF00FF)*f_ca + (spr_pix&0xFF00FF)*f_a)>>8;
            tmp &= 0xFF00FF;

            tmp |= (((cur_pix&0xFF00)*f_ca + (spr_pix&0xFF00)*f_a)>>8) & 0xFF00;

            a = (a > p_a) ? a : p_a;
            cur_ptr[offset.x] = (tmp<<shift) | (a<<ashift);
          }
        }

        spr_ptr += spr_pitch;
        cur_ptr += cur_pitch;
      }
    } else {
      // Troublesome masks: use generic version
      for (; offset.y < spr.GetHeight() && pos.y + offset.y < GetHeight(); offset.y++) {
        for (offset.x = (pos.x > 0 ? 0 : -pos.x); offset.x < spr.GetWidth() && pos.x + offset.x < GetWidth(); offset.x++) {
          // Retrieving a pixel of sprite to merge
          spr_pix = spr_ptr[offset.x];
          cur_pix = cur_ptr[offset.x];

          a   = (spr_pix&spr_fmt->Amask)>>spr_fmt->Ashift;
          p_a = (cur_pix&cur_fmt->Amask)>>cur_fmt->Ashift;

          if (a == SDL_ALPHA_OPAQUE || (!p_a && a)) {
            // new pixel with no alpha or nothing on previous pixel
            cur_ptr[offset.x] = spr_pix;
          } else if (a) {
            // alpha is lower => merge color with previous value
            uint f_a  = a + 1;
            uint f_ca = 256 - f_a;

            Uint32 r = (((cur_pix&cur_fmt->Rmask)>>cur_fmt->Rshift)*f_ca +
                        ((spr_pix&spr_fmt->Rmask)>>spr_fmt->Rshift)*f_a)>>8;
            Uint32 g = (((cur_pix&cur_fmt->Gmask)>>cur_fmt->Gshift)*f_ca +
                        ((spr_pix&spr_fmt->Gmask)>>spr_fmt->Gshift)*f_a)>>8;
            Uint32 b = (((cur_pix&cur_fmt->Bmask)>>cur_fmt->Bshift)*f_ca +
                        ((spr_pix&spr_fmt->Bmask)>>spr_fmt->Bshift)*f_a)>>8;

            a = (a > p_a) ? a : p_a;
            cur_ptr[offset.x] = (r<<cur_fmt->Rshift)|(g<<cur_fmt->Gshift)|
                                (b<<cur_fmt->Bshift)|(a<<cur_fmt->Ashift);
          }
        }

        spr_ptr += spr_pitch;
        cur_ptr += cur_pitch;
      }
    }
  } else {
    fprintf(stderr, "Not handling: spr=(bpp=%u,rmask=%X) vs surf=(bpp=%u,rmask=%X)\n",
            spr_fmt->BytesPerPixel, spr_fmt->Rmask, cur_fmt->BytesPerPixel, cur_fmt->Rmask);
    Blit(spr, pos);
  }

  Unlock();
  spr.Unlock();
}

void Surface::SetColorKey(Uint32 key, bool rle)
{
  SDL_SetColorKey(surface, SDL_TRUE, key);
  SDL_SetSurfaceRLE(surface, rle);
}

Uint32 Surface::GetColorKey() const
{
  Uint32 key = 0;
  SDL_GetColorKey(surface, &key);
  return key;
}

void Surface::GetRGBA(Uint32 color, Uint8 &r, Uint8 &g, Uint8 &b, Uint8 &a) const
{
  SDL_GetRGBA(color, surface->format, &r, &g, &b, &a);
}

Uint32 Surface::MapRGBA(Uint8 r, Uint8 g, Uint8 b, Uint8 a) const
{
  return SDL_MapRGBA(surface->format, r, g, b, a);
}

Color Surface::GetColor(Uint32 color) const
{
  Uint8 r, g, b, a;
  GetRGBA(color, r, g, b, a);
  return Color(r, g, b, a);
}

Uint32 Surface::MapColor(const Color& color) const
{
  return MapRGBA(color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

// SDL2_gfx only draws through an SDL_Renderer: wrap the surface in a software
// renderer for the duration of one primitive, honouring its clip rectangle
// and drawing in view pixels when zoomed (Zoom).
class SurfaceRenderer
{
  SDL_Surface *surface;
  SDL_Rect clip;
  SDL_Renderer *renderer;
public:
  explicit SurfaceRenderer(SDL_Surface *s, float zoom) : surface(s)
  {
    SDL_GetClipRect(surface, &clip);
    renderer = SDL_CreateSoftwareRenderer(surface);
    SDL_RenderSetScale(renderer, zoom, zoom);
    SDL_Rect view = { int(clip.x / zoom), int(clip.y / zoom), int(ceilf(clip.w / zoom)), int(ceilf(clip.h / zoom)) };
    SDL_RenderSetClipRect(renderer, &view);
  }
  explicit SurfaceRenderer(SDL_Surface *s) : SurfaceRenderer(s, Zoom(s)) {}
  ~SurfaceRenderer()
  {
    SDL_DestroyRenderer(renderer);
    SDL_SetClipRect(surface, &clip);
  }
  operator SDL_Renderer*() const { return renderer; }
};

int Surface::BoxColor(const Rectanglei &rect, const Color &color)
{
  if (rect.IsSizeZero())
    return 0;
  if (web::Scene(*this)) {
    web::SceneBox(rect, color);
    return 0;
  }

  // In frame pixels, exactly where blits of the same rectangle land
  Rectanglei r = ToFrame(surface, rect);
  if (r.IsSizeZero())
    return 0;
  Point2i ptBR = r.GetBottomRightPoint();
  return boxRGBA(SurfaceRenderer(surface, 1), r.GetPositionX(), r.GetPositionY(), ptBR.GetX(), ptBR.GetY(), color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

int Surface::RectangleColor(const Rectanglei &rect, const Color &color,
                            const uint &border_size)
{
  if (rect.IsSizeZero())
    return 0;
  if (web::Scene(*this)) {
    int b = border_size, w = rect.GetSizeX(), h = rect.GetSizeY();
    Point2i p = rect.GetPosition();
    web::SceneBox(Rectanglei(p, Point2i(w, b)), color);
    web::SceneBox(Rectanglei(p + Point2i(0, h - b), Point2i(w, b)), color);
    web::SceneBox(Rectanglei(p + Point2i(0, b), Point2i(b, h - 2*b)), color);
    web::SceneBox(Rectanglei(p + Point2i(w - b, b), Point2i(b, h - 2*b)), color);
    return 0;
  }

  Point2i ptBR = rect.GetBottomRightPoint();

  if (border_size == 1)
    return rectangleRGBA(SurfaceRenderer(surface), rect.GetPositionX(), rect.GetPositionY(), ptBR.GetX(), ptBR.GetY(), color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());

  // top border
  boxRGBA(SurfaceRenderer(surface),
           rect.GetPositionX(), rect.GetPositionY(), ptBR.GetX(), rect.GetPositionY()+border_size,
           color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());

  // bottom border
  boxRGBA(SurfaceRenderer(surface),
           rect.GetPositionX(), ptBR.GetY() - border_size, ptBR.GetX(), ptBR.GetY(),
           color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());

  // left border
  boxRGBA(SurfaceRenderer(surface),
           rect.GetPositionX(), rect.GetPositionY() + border_size, rect.GetPositionX()+border_size, ptBR.GetY()-border_size,
           color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());

  // right border
  boxRGBA(SurfaceRenderer(surface),
           ptBR.GetX() - border_size, rect.GetPositionY() + border_size, ptBR.GetX(), ptBR.GetY()-border_size,
           color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());

  return 1;
}

int Surface::VlineColor(const uint &x, const uint &y1, const uint &y2, const Color &color)
{
  if (web::Scene(*this)) {
    web::SceneLine(Point2i(x, y1), Point2i(x, y2), color);
    return 0;
  }
  return vlineRGBA(SurfaceRenderer(surface), x, y1, y2, color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

int Surface::HlineColor(const uint &x1, const uint &x2, const uint &y, const Color &color)
{
  if (web::Scene(*this)) {
    web::SceneLine(Point2i(x1, y), Point2i(x2, y), color);
    return 0;
  }
  return hlineRGBA(SurfaceRenderer(surface), x1, x2, y, color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

int Surface::LineColor(const uint &x1, const uint &x2, const uint &y1, const uint &y2, const Color &color)
{
  if (web::Scene(*this)) {
    web::SceneLine(Point2i(x1, y1), Point2i(x2, y2), color);
    return 0;
  }
  return lineRGBA(SurfaceRenderer(surface), x1, y1, x2, y2, color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

int Surface::AALineColor(const uint &x1, const uint &x2, const uint &y1, const uint &y2, const Color &color)
{
  if (web::Scene(*this)) {
    web::SceneLine(Point2i(x1, y1), Point2i(x2, y2), color);
    return 0;
  }
  return aalineRGBA(SurfaceRenderer(surface), x1, y1, x2, y2, color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

int Surface::AAFadingLineColor(const uint &x1, const uint &x2, const uint &y1, const uint &y2, const Color &color1, const Color &color2)
{
  // Approximated by segments of interpolated colors
  const int steps = 16;
  if (web::Scene(*this)) {
    for (int i = 0; i < steps; i++)
      web::SceneLine(Point2i(x1 + ((int)x2 - (int)x1) * i / steps, y1 + ((int)y2 - (int)y1) * i / steps),
                     Point2i(x1 + ((int)x2 - (int)x1) * (i+1) / steps, y1 + ((int)y2 - (int)y1) * (i+1) / steps),
                     Color(color1.GetRed()   + (color2.GetRed()   - color1.GetRed())   * i / steps,
                           color1.GetGreen() + (color2.GetGreen() - color1.GetGreen()) * i / steps,
                           color1.GetBlue()  + (color2.GetBlue()  - color1.GetBlue())  * i / steps,
                           color1.GetAlpha() + (color2.GetAlpha() - color1.GetAlpha()) * i / steps));
    return 0;
  }
  SurfaceRenderer renderer(surface);
  for (int i = 0; i < steps; i++) {
    Color c(color1.GetRed()   + (color2.GetRed()   - color1.GetRed())   * i / steps,
            color1.GetGreen() + (color2.GetGreen() - color1.GetGreen()) * i / steps,
            color1.GetBlue()  + (color2.GetBlue()  - color1.GetBlue())  * i / steps,
            color1.GetAlpha() + (color2.GetAlpha() - color1.GetAlpha()) * i / steps);
    aalineRGBA(renderer, x1 + ((int)x2 - (int)x1) * i / steps, y1 + ((int)y2 - (int)y1) * i / steps,
               x1 + ((int)x2 - (int)x1) * (i+1) / steps, y1 + ((int)y2 - (int)y1) * (i+1) / steps,
               c.GetRed(), c.GetGreen(), c.GetBlue(), c.GetAlpha());
  }
  return 0;
}

int Surface::CircleColor(const uint &x, const uint &y, const uint &rad, const Color &color)
{
  return circleRGBA(SurfaceRenderer(surface), x, y, rad, color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

int Surface::FilledCircleColor(const uint &x, const uint &y, const uint &rad, const Color &color)
{
  return filledCircleRGBA(SurfaceRenderer(surface), x, y, rad, color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

int Surface::PieColor(const uint &x, const uint &y, const uint &rad, const int &start, const int &end, const Color &color)
{
  return pieRGBA(SurfaceRenderer(surface), x, y, rad, start, end, color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

int Surface::FilledPieColor(const uint &x, const uint &y, const uint &rad, const int &start, const int &end, const Color &color)
{
  return filledPieRGBA(SurfaceRenderer(surface), x, y, rad, start, end, color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

int Surface::AAPolygonColor(const Sint16 * vx, const Sint16 * vy, const int n, const Color & color) {
  return aapolygonRGBA(SurfaceRenderer(surface), vx, vy, n, color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

int Surface::AAPolygonColor(std::list<Point2i> polygon, const Color & color)
{
  Sint16 * vx, * vy;
  vx = new Sint16[polygon.size()];
  vy = new Sint16[polygon.size()];
  int i = 0;
  for (std::list<Point2i>::iterator point = polygon.begin(); point != polygon.end(); point++, i++) {
    vx[i] = point->x;
    vy[i] = point->y;
  }
  int result = aapolygonRGBA(SurfaceRenderer(surface), vx, vy, polygon.size(), color.GetRed(),
                             color.GetGreen(), color.GetBlue(), color.GetAlpha());
  delete[] vx;
  delete[] vy;
  return result;
}

int Surface::FilledPolygon(const Sint16 * vx, const Sint16 * vy, const int n, const Color & color)
{
  // Internal static leak in sdl_gfx
  return filledPolygonRGBA(SurfaceRenderer(surface), vx, vy, n, color.GetRed(), color.GetGreen(), color.GetBlue(), color.GetAlpha());
}

int Surface::FilledPolygon(std::list<Point2i> polygon, const Color & color)
{
  Sint16 * vx, * vy;
  vx = new Sint16[polygon.size()];
  vy = new Sint16[polygon.size()];
  int i = 0;
  for (std::list<Point2i>::iterator point = polygon.begin(); point != polygon.end(); point++, i++) {
    vx[i] = point->x;
    vy[i] = point->y;
  }
  int result = filledPolygonRGBA(SurfaceRenderer(surface), vx, vy, polygon.size(), color.GetRed(),
                                 color.GetGreen(), color.GetBlue(), color.GetAlpha());
  delete[] vx;
  delete[] vy;
  return result;
}

int Surface::TexturedPolygon(const Sint16 * vx, const Sint16 * vy, const int n, const Surface *texture, const int texture_dx, const int texture_dy)
{
  return texturedPolygon(SurfaceRenderer(surface), vx, vy, n, texture->surface, texture_dx, texture_dy);
}

int Surface::TexturedPolygon(std::list<Point2i> polygon, const Surface * texture)
{
  Sint16 * vx, * vy;
  vx = new Sint16[polygon.size()];
  vy = new Sint16[polygon.size()];
  int i = 0;
  for (std::list<Point2i>::iterator point = polygon.begin(); point != polygon.end(); point++, i++) {
    vx[i] = point->x;
    vy[i] = point->y;
  }
  int result = texturedPolygon(SurfaceRenderer(surface), vx, vy, polygon.size(), texture->surface, 0, 0);
  delete[] vx;
  delete[] vy;
  return result;
}

/**
 *
 * @param color
 */
int Surface::Fill(Uint32 color) const
{
  return SDL_FillRect(surface, NULL, color);
}

int Surface::Fill(const Color &color) const
{
  return Fill(MapColor(color));
}

/**
 *
 * @param dstRect
 * @param color
 */
int Surface::FillRect(const Rectanglei &dstRect, Uint32 color) const
{
  SDL_Rect sdlDstRect = GetSDLRect(dstRect);

  return SDL_FillRect(surface, &sdlDstRect, color);
}

/**
 *
 * @param dstRect
 * @param color
 */
int Surface::FillRect(const Rectanglei &dstRect, const Color &color) const
{
  return FillRect(dstRect, MapColor(color));
}

/**
 *
 * @param filename
 */
int Surface::ImgLoad(const std::string& filename)
{
  AutoFree();
  surface = IMG_Load(filename.c_str());

  return !IsNull();
}

#ifdef __EMSCRIPTEN__
Surface Surface::Decode(const std::string& filename, bool alpha)
{
  // Without alpha in a 32-bit display format, its unused byte 0 as
  // SDL_ConvertSurface leaves it; other display formats are converted after.
  bool opaque = !alpha && ScreenFormat() == SDL_PIXELFORMAT_RGB888;
  int w, h;
  uint8_t *pixels = web::DecodeImage(filename, !opaque, w, h);
  if (!pixels)
    return Surface();
  SDL_Surface *surf = SDL_CreateRGBSurfaceWithFormatFrom(pixels, w, h, 32, w * 4,
                                                         opaque ? SDL_PIXELFORMAT_RGB888 : ALPHA_FORMAT);
  if (!surf) {
    free(pixels);
    return Surface();
  }
  surf->flags &= ~SDL_PREALLOC; // its pixels are freed with it
  Surface decoded(surf);
  return alpha ? decoded.DisplayFormatAlpha() : decoded.DisplayFormat();
}
#endif

/**
 *
 * @param filename
 */
bool Surface::ImgSave(const std::string& filename, bool bmp)
{
  if (!surface)
    return false;
  return (bmp ? SDL_SaveBMP(surface, filename.c_str())
              : IMG_SavePNG(surface, filename.c_str())) == 0;
}

Surface Surface::Mirror()
{
  return Surface(zoomSurface(surface, -1, 1, 1)).DisplayFormatAlpha();
}

/**
 *
 * @param angle in radian
 * @param zoomx
 * @param zoomy
 * @param smooth
* Warning rotozoomSurfaceXY uses degrees so the rotation of image use degrees here,
* but when accessing thanks to GetSurfaceForAngle the index is using radian
* (because we juste need an index in array, not an angle) */
static const Double ratio_deg_to_rad = 180 / PI;
Surface Surface::RotoZoom(Double angle, Double zoomx, Double zoomy)
{
  SDL_Surface *surf;

  if (EqualsZero(angle)) {
    if (zoomx!=ONE || zoomy!=ONE)
      surf = zoomSurface(surface, zoomx.toDouble(), zoomy.toDouble(), 1);
    else {
      return *this;
    }
  } else if (zoomx == zoomy && zoomx > ZERO) {
    surf = rotozoomSurface(surface, (angle * ratio_deg_to_rad).toDouble() , zoomx.toDouble(), 1);
  } else {
    surf = rotozoomSurfaceXY(surface, (angle * ratio_deg_to_rad).toDouble() , zoomx.toDouble(), zoomy.toDouble(), 1);
  }

  if (!surf)
    Error("Unable to make a rotozoom on the surface !");

  return surface->format->Amask ? Surface(surf).DisplayFormatAlpha() : Surface(surf).DisplayFormat();
}

Surface Surface::DisplayFormatAlpha()
{
  if (surface->format->format == ALPHA_FORMAT)
    return *this;
  // A colorkey is turned into transparent pixels
  SDL_Surface *surf = SDL_ConvertSurfaceFormat(surface, ALPHA_FORMAT, 0);
  if (!surf)
    Error("Unable to convert the surface to a surface compatible with the display format with alpha.");
  Surface converted(surf);
  web::SceneOrigin(converted, *this, Point2i());
  return converted;
}

Surface Surface::DisplayFormat()
{
  Uint32 format = ScreenFormat();
  if (surface->format->format == format)
    return *this;
  SDL_Surface *surf = SDL_ConvertSurfaceFormat(surface, format, 0);
  if (!surf)
    Error("Unable to convert the surface to a surface compatible with the display format.");
  Surface converted(surf);
  web::SceneOrigin(converted, *this, Point2i());
  return converted;
}

/**
 * GetPixel.
 *
 * From the SDL wiki.
 * @param x
 * @param y
 */
Uint32 Surface::GetPixel(int x, int y) const
{
  int bpp = surface->format->BytesPerPixel;
  /* Here p is the address to the pixel we want to retrieve */
  Uint8 *p = (Uint8 *)surface->pixels + y * surface->pitch + x * bpp;

  switch(bpp) {
  case 1:
    return *p;

  case 2:
    return *(Uint16 *)p;

  case 3:
#if SDL_BYTEORDER == SDL_BIG_ENDIAN
    return p[0] << 16 | p[1] << 8 | p[2];
#else
    return p[0] | p[1] << 8 | p[2] << 16;
#endif
  case 4:
    return *(Uint32 *)p;

  default:
    Error("Unknow bpp!");
    return 0;   // To make gcc happy
  }
}

/**
 *
 * @param x
 * @param y
 * @param pixel
 */
void Surface::PutPixel(int x, int y, Uint32 pixel) const
{
  int bpp = surface->format->BytesPerPixel;
  /* Here p is the address to the pixel we want to set */
  Uint8 *p = (Uint8 *)surface->pixels + y * surface->pitch + x * bpp;

  switch(bpp) {
  case 1:
    *p = pixel;
    break;

  case 2:
    *(Uint16 *)p = pixel;
    break;

  case 3:
#if SDL_BYTEORDER == SDL_BIG_ENDIAN
    p[0] = (pixel >> 16) & 0xff;
    p[1] = (pixel >> 8) & 0xff;
    p[2] = pixel & 0xff;
#else
    p[0] = pixel & 0xff;
    p[1] = (pixel >> 8) & 0xff;
    p[2] = (pixel >> 16) & 0xff;
#endif
    break;

  case 4:
    *(Uint32 *)p = pixel;
    break;
  }
}

SDL_Rect Surface::GetSDLRect(const Rectanglei &r)
{
  SDL_Rect sdlRect;

  sdlRect.x = r.GetPositionX();
  sdlRect.y = r.GetPositionY();
  sdlRect.w = r.GetSizeX();
  sdlRect.h = r.GetSizeY();

  return sdlRect;
}

SDL_Rect Surface::GetSDLRect(const Point2i &pt)
{
  SDL_Rect sdlRect;

  sdlRect.x = pt.GetX();
  sdlRect.y = pt.GetY();
  sdlRect.w = 0;
  sdlRect.h = 0;

  return sdlRect;
}

Surface Surface::DisplayFormatColorKey(const uint32_t* data, SDL_PixelFormat *sfmt,
                                       int w, int h, int stride,
                                       uint8_t threshold, bool rle)
{
  bool             screen16 = SDL_BYTESPERPIXEL(ScreenFormat()) == 2;
  Surface          surf(SDL_CreateRGBSurfaceWithFormat(0, w, h, 0, screen16 ? SDL_PIXELFORMAT_RGB565
                                                                          : SDL_PIXELFORMAT_RGB24));
  const uint32_t  *src   = data;
  int              pitch = stride>>2;
  Uint32           ckey  = SDL_MapRGB(surf.surface->format, 0xFF, 0, 0xFF);

  surf.Lock();

  // Set pixels considered as transparent as colorkey
  for (int y=0; y<h; y++) {
    for (int x=0; x<w; x++) {
      uint8_t r, g, b, a;
      SDL_GetRGBA(*(src + x), sfmt, &r, &g, &b, &a);
      surf.PutPixel(x, y, (a < threshold) ? ckey : SDL_MapRGB(surf.surface->format, r, g, b));
    }

    src += pitch;
  }

  surf.Unlock();
  surf.SetColorKey(ckey, rle);

  return surf;
}

Surface Surface::DisplayFormatColorKey(uint8_t alpha_threshold, bool rle)
{
  Lock();
  Surface tmp = DisplayFormatColorKey((uint32_t*)surface->pixels, surface->format,
                                      surface->w, surface->h, surface->pitch,
                                      alpha_threshold, rle);
  Unlock();
  return tmp;
}

Surface Surface::Crop(const Rectanglei& area) const
{
  Surface sub(area.GetSize(), surface->format->Amask!=0);
  SDL_SetSurfaceBlendMode(surface, SDL_BLENDMODE_NONE);
  sub.Blit(*this, -area.GetPosition());
  web::SceneOrigin(sub, *this, area.GetPosition());
  return sub;
}
