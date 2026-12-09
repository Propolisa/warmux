file(GLOB_RECURSE WARMUX_SERVER_SRCS CONFIGURE_DEPENDS src/*.cpp)
add_library(warmux-server STATIC ${WARMUX_SERVER_SRCS})
target_include_directories(warmux-server PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_link_libraries(warmux-server PUBLIC libwarmux)
