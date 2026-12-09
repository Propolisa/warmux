Building Warmux
===============

Warmux uses CMake and SDL2 (SDL2, SDL2_image, SDL2_mixer, SDL2_ttf, SDL2_net,
SDL2_gfx), libxml2, libpng and optionally gettext (translations) and fribidi.
On Debian/Ubuntu:

    apt install cmake ninja-build pkg-config libsdl2-dev libsdl2-image-dev \
      libsdl2-mixer-dev libsdl2-ttf-dev libsdl2-net-dev libsdl2-gfx-dev \
      libxml2-dev libpng-dev gettext

Build, test and run from the tree (presets in CMakePresets.json):

    cmake --preset native-release      # or native-debug (logging, -d flags)
    cmake --build --preset native-release
    scripts/smoke-native.sh            # headless menu + AI game, saves PNGs
    cmake --build build-native-release --target run

The web build uses the `web` preset (see ../scripts).

Useful options: -DENABLE_NLS=OFF (no gettext), -DCMAKE_INSTALL_PREFIX=/usr,
-DDATA_PATH=<dir> (relocatable data).
Other targets: install, translations, update-po, xmlcheck.

Debugging aids: `warmux --screenshot out.png [--screenshot-delay 5]` saves the
frame shown after the delay and exits; `--play` skips the menus.

ccache is used automatically when installed.
