// The world as text, for the page's Abacus quality (web/src/abacus): a grid
// of characters over the view, everything snapped to its cells. Only what is
// shown is: the simulation goes on in its own units, in step with any peer's.
#ifndef WARMUX_WEB_TEXT_H
#define WARMUX_WEB_TEXT_H

#include <WARMUX_point.h>

namespace web {

// While the frame is drawn: the terrain when it changed on the grid, and what
// stands in it (Module.onText, layout in text.cpp). The page glides each thing,
// and the view, from cell to cell.
void ReportText();
}

#endif
