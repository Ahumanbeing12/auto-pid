# PID Tuner

The first milestone is a C++20 command-line reader for ArduPilot DataFlash logs. It counts records by name and exports roll, pitch, and yaw rate data for comparison with PID Review.

## Build on Ubuntu or WSL

```bash
cmake -S . -B build
cmake --build build
```

The CMake target enables C++20 for `std::span`. Open the `pid_tuner` folder
directly in VS Code so the C/C++ extension picks up the project's IntelliSense
configuration and uses `build/compile_commands.json`.
To build directly with GCC, pass the same language flag and compile both sources.

```bash
g++ -std=c++20 src/main.cpp src/dataflash.cpp -o pid-tuner
```

## Read a log

```bash
./build/pid-tuner inspect "/path/to/flight.BIN"
./build/pid-tuner roll "/path/to/flight.BIN" > roll.csv
./build/pid-tuner pitch "/path/to/flight.BIN" > pitch.csv
./build/pid-tuner yaw "/path/to/flight.BIN" > yaw.csv
./build/pid-tuner all "/path/to/flight.BIN" > axes.csv
```

`all` exports the available axes to one CSV. Its first column, `Axis`, identifies each row as `roll`, `pitch`, or `yaw`. Missing axes are reported on stderr. The command fails if no axis has samples.

Use a mounted Windows path under `/mnt/c` to read logs from WSL. Each axis uses its dedicated PID message when present (`PIDR`, `PIDP`, or `PIDY`). When the selected PID message is absent, the command uses the corresponding fields from `RATE` and leaves error and PID contribution columns blank. `TimeUS` is the timestamp in microseconds since autopilot startup. Numeric fields retain their logged values. Diagnostics go to stderr.

ArduPilot's [logger definitions](https://github.com/ArduPilot/ardupilot/blob/master/libraries/AP_Logger/LogStructure.h) describe the fixed `FMT` record. Each such record associates a numeric message ID with a length, a name, and a list of field types and names. The reader uses that table to walk the file and uses the field names to find the values needed for export. A partial record at EOF is reported and discarded. Invalid headers or missing format definitions stop decoding with an error.
