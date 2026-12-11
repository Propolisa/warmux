// A map's 3D parts (docs/ARCHITECTURE.md "3D layers"): the page draws them
// (web/src/render/layer3d) from the map's config.xml and, for a generated
// ground, from the mask of its shapes that this keeps. The engine itself
// only ever uses the 2D mask: its ground. Natively these are no-ops.
#ifndef WARMUX_WEB_GROUND3D_H
#define WARMUX_WEB_GROUND3D_H

#include <string>

class Surface;
struct _xmlNode;

namespace web {

#ifdef __EMSCRIPTEN__
// A map is loaded to be played from `directory`: Module.ground3d tells the
// page whether its config (`config`, the root) declares a 3D part, and
// where to read the shapes GroundShapesMask keeps.
void Ground3d(const std::string& directory, const _xmlNode* config);
// A generated ground's shapes, before the images merged onto them: their
// alpha, kept for the page (a file in the engine's file system).
void GroundShapesMask(Surface& ground);
#else
inline void Ground3d(const std::string&, const _xmlNode*) {}
inline void GroundShapesMask(Surface&) {}
#endif

} // namespace web

#endif
