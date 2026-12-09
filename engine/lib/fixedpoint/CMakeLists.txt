file(GLOB_RECURSE LIBFIXEDPOINT_SRCS CONFIGURE_DEPENDS *.cpp)
add_library(libfixedpoint STATIC ${LIBFIXEDPOINT_SRCS})
set_target_properties(libfixedpoint PROPERTIES PREFIX "") # not liblibfixedpoint
target_include_directories(libfixedpoint PUBLIC ${CMAKE_CURRENT_SOURCE_DIR})
