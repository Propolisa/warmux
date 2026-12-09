Building Warmux
===============

Warmux uses CMake and SDL2 (SDL2, SDL2_image, SDL2_mixer, SDL2_ttf, SDL2_net,
SDL2_gfx), libxml2, libpng, libcurl and optionally gettext and fribidi.
On Debian/Ubuntu:

    apt install cmake ninja-build pkg-config libsdl2-dev libsdl2-image-dev \
      libsdl2-mixer-dev libsdl2-ttf-dev libsdl2-net-dev libsdl2-gfx-dev \
      libxml2-dev libpng-dev libcurl4-openssl-dev gettext

Build and run from the tree:

    cmake -S . -B build-native -G Ninja
    cmake --build build-native
    cmake --build build-native --target run

Useful options: -DCMAKE_BUILD_TYPE=Debug (enables logging, -d flags),
-DCMAKE_INSTALL_PREFIX=/usr, -DDATA_PATH=<dir> (relocatable data),
-DBUILD_SERVERS=ON (headless game server and index server).
Other targets: install, translations, update-po, xmlcheck.

ccache is used automatically when installed.
