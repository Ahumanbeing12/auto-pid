cmake_minimum_required(VERSION 3.20)
project(pid_tuner LANGUAGES CXX)

set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

add_executable(pid-tuner src/main.cpp src/dataflash.cpp)
target_compile_features(pid-tuner PRIVATE cxx_std_20)
set_target_properties(pid-tuner PROPERTIES CXX_EXTENSIONS OFF)
target_compile_options(pid-tuner PRIVATE -Wall -Wextra -Wpedantic)
