file(GLOB_RECURSE LIBWARMUX_SRCS CONFIGURE_DEPENDS *.cpp)
add_library(libwarmux STATIC ${LIBWARMUX_SRCS})
set_target_properties(libwarmux PROPERTIES PREFIX "") # not liblibwarmux
target_include_directories(libwarmux PRIVATE ${PROJECT_SOURCE_DIR}/src)
target_link_libraries(libwarmux PUBLIC warmux_settings warmux_deps libfixedpoint)
