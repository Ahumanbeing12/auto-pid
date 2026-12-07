# Repository Guidelines

## Project Structure

- `src/dataflash.hpp` declares the DataFlash reader and record types. `src/dataflash.cpp` handles binary framing, format definitions, and field decoding.
- `src/main.cpp` implements the `inspect` and `roll` commands. Keep command-line handling and CSV output here so the decoder can be reused by the planned local web app.
- `CMakeLists.txt` defines the C++20 executable. `.vscode/c_cpp_properties.json` configures IntelliSense using the generated compilation database. Build outputs belong in `build/`.

## Build and Run

Run these commands from the repository root on Ubuntu or WSL.

```bash
cmake -S . -B build
cmake --build build
./build/pid-tuner inspect "/path/to/flight.BIN"
./build/pid-tuner roll "/path/to/flight.BIN" > /tmp/roll.csv
```

The first two commands configure and compile the project. `inspect` counts complete records by message name. `roll` exports roll-rate samples to stdout and writes diagnostics to stderr. Under WSL, quote Windows-mounted paths under `/mnt/c` that contain spaces.

## C++ Style

Use four spaces per indentation level, PascalCase for types, and snake_case for functions and variables. Keep implementation helpers in unnamed namespaces. Use short comments for byte order, field units, and assumptions about record layouts. The build enables `-Wall -Wextra -Wpedantic`. Resolve new warnings before submitting changes.

## Verification

The project currently uses manual checks. After decoder changes, build the CLI and run both commands against a representative log. Check record counts and spot-check exported timestamps and values against the raw bytes or ArduPilot PID Review. When changing parsing or export behavior, exercise the `RATE` fallback, an incomplete final record, and an invalid header. Use synthetic fixtures for edge cases and keep personal flight logs outside version control.

## Commits and Pull Requests

There is no commit history to establish a convention. Use short, imperative commit subjects such as “Decode roll rate records.” In pull requests, summarize the behavior change, list the commands and cases verified, and link the relevant issue when one exists.
