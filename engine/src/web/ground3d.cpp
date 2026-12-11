// A map's 3D parts for the page (web/ground3d.h).
#include <emscripten.h>
#include <SDL.h>
#include <cstdint>
#include <cstdio>
#include <vector>

#include "web/ground3d.h"
#include "graphic/surface.h"
#include "tool/xml_document.h"

// A generated ground's shapes, for the page to read: u32 width, u32 height, then an alpha byte per pixel, row by row.
static const char SHAPES[] = "/tmp/ground-shapes";

EM_JS(void, set_ground3d, (const char* directory, const char* shapes), {
  Module.ground3d = directory ? { dir: UTF8ToString(directory), shapes: UTF8ToString(shapes) } : null;
});

void web::Ground3d(const std::string& directory, const xmlNode* config)
{
  bool any = false;
  const xmlNode* parts = XmlReader::GetMarker(config, "parts");
  xmlNodeArray list = parts ? XmlReader::GetNamedChildren(parts, "part") : xmlNodeArray();
  for (xmlNodeArray::const_iterator p = list.begin(); p != list.end() && !any; ++p) {
    std::string kind;
    any = XmlReader::ReadStringAttr(*p, "kind", kind) && kind == "3d";
  }
  remove(SHAPES); // the last map's
  set_ground3d(any ? directory.c_str() : NULL, SHAPES);
}

void web::GroundShapesMask(Surface& ground)
{
  SDL_Surface* s = ground.GetSurface();
  if (!s || s->format->BytesPerPixel != 4 || !s->format->Amask)
    return;
  std::vector<uint8_t> alpha((size_t)s->w * s->h);
  SDL_LockSurface(s);
  for (int y = 0; y < s->h; y++) {
    const Uint32* row = (const Uint32*)((const Uint8*)s->pixels + y * s->pitch);
    for (int x = 0; x < s->w; x++)
      alpha[(size_t)y * s->w + x] = (row[x] & s->format->Amask) >> s->format->Ashift;
  }
  SDL_UnlockSurface(s);
  FILE* f = fopen(SHAPES, "wb");
  if (!f)
    return;
  const uint32_t size[2] = { (uint32_t)s->w, (uint32_t)s->h };
  fwrite(size, sizeof size, 1, f);
  fwrite(alpha.data(), 1, alpha.size(), f);
  fclose(f);
}
