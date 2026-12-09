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
./build/pid-tuner gains "/path/to/flight.BIN" > gains.csv
./build/pid-tuner vibration "/path/to/flight.BIN" > vibration.csv
```

`all` exports the available axes to one CSV. Its first column, `Axis`, identifies each row as `roll`, `pitch`, or `yaw`. Missing axes are reported on stderr. The command fails if no axis has samples.

`gains` exports logged roll, pitch, and yaw rate gain settings as `TimeUS,Name,Value` rows from `PARM` records.

`vibration` exports per-IMU `VIBE` samples as `TimeUS,IMU,VibeX,VibeY,VibeZ,Clip`. The clipping field is the raw cumulative count.

Use a mounted Windows path under `/mnt/c` to read logs from WSL. Each axis uses its dedicated PID message when present (`PIDR`, `PIDP`, or `PIDY`). When the selected PID message is absent, the command uses the corresponding fields from `RATE` and leaves error and PID contribution columns blank. `TimeUS` is the timestamp in microseconds since autopilot startup. Numeric fields retain their logged values. Diagnostics go to stderr.

ArduPilot's [logger definitions](https://github.com/ArduPilot/ardupilot/blob/master/libraries/AP_Logger/LogStructure.h) describe the fixed `FMT` record. Each such record associates a numeric message ID with a length, a name, and a list of field types and names. The reader uses that table to walk the file and uses the field names to find the values needed for export. A partial record at EOF is reported and discarded. Invalid headers or missing format definitions stop decoding with an error.

## Open the local browser plot

Build the C++ CLI first using the commands above. From the repository root, run:

```bash
npm --prefix web ci
npm --prefix web run dev
```

Open the URL Vite prints, usually `http://127.0.0.1:5173`. Select **Open log** and choose an ArduCopter `.BIN` file. Select an available axis, hover over the plot to read the rates, or drag to zoom. The heading above the plot identifies the source message and sample count. Decoder warnings appear below the file picker.

The dashed tracking error trace shows target rate minus actual rate.

Use the checkboxes to show or hide **Target**, **Actual**, **Tracking error**, and **Vibration** independently. Vibration starts off. When enabled, the X, Y, and Z traces for each IMU share the chart's time axis and use a separate scale in m/s². Logs without the supported per-IMU `VIBE` layout leave the Vibration checkbox disabled.

With **Vibration** on, the **Accelerometer clipping** table shows the observed increase and any counter drops for each IMU. It summarizes the applied interval, or the entire log when no interval is applied. An increase is assigned to the timestamp of the later reading. If a clip count decreases, the next comparison starts from the new count.

Use **Start (s)**, **End (s)**, and **Apply interval** to set the chart's time range and summarize the samples inside it. The summary shows the number of valid samples and their root mean square (RMS) tracking error in degrees per second. Plotly's drag-to-zoom changes the view. The form controls which samples go into the summary.

**Peak absolute error** is the largest tracking error magnitude in the selected interval. The summary shows a dash for both error metrics when there are no valid samples.

**Logged rate gains** lists the first recorded value and subsequent changes that fall inside the interval. **At interval start** displays the last value recorded at or before the start time, or a dash when no such value was recorded.

Use `npm --prefix web run build` to type-check and bundle the frontend, then `npm --prefix web run preview` to try that bundle with the same local API. The log stays on your machine. The app accepts logs up to 128 MiB, subject to the decoder's time and output limits.

## Run the automated checks

```bash
./scripts/test.sh
./scripts/test.sh "/path/to/flight.BIN"
```

The script builds the CLI, installs the locked npm dependencies, type-checks and builds the web app, then runs smoke checks against a temporary loopback server. The default run generates its own log. Passing a file also checks that the real log's combined and individual exports agree and that the API returns the same sample counts. The script exits nonzero when a check fails.

Add CLI and HTTP cases to `scripts/smoke-test.mjs` as those features change. Browser interactions such as chart zoom and hover are checked manually.
