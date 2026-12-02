cmake_minimum_required(VERSION 3.16)
project(physarum_render CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

find_package(PkgConfig REQUIRED)
pkg_check_modules(EPOXY REQUIRED epoxy)
pkg_check_modules(EGL REQUIRED egl)

add_executable(physarum-render src/main.cpp)
target_include_directories(physarum-render PRIVATE ${EPOXY_INCLUDE_DIRS} ${EGL_INCLUDE_DIRS})
target_link_libraries(physarum-render PRIVATE ${EPOXY_LIBRARIES} ${EGL_LIBRARIES})
