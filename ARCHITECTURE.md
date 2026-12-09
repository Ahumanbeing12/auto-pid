# PID Tuner Architecture

PID Tuner is a C++20 command-line program that reads ArduPilot DataFlash `.BIN` files. The decoder reads records from a binary stream. The CLI decides which records to count or export.

| File | Responsibility |
| --- | --- |
| [src/dataflash.hpp](src/dataflash.hpp) | Declares `Format`, `Record`, and `Reader`. |
| [src/dataflash.cpp](src/dataflash.cpp) | Reads record boundaries, learns message layouts, and decodes requested fields. |
| [src/main.cpp](src/main.cpp) | Opens the input file and implements `inspect`, `roll`, `pitch`, `yaw`, and `all`. |
| [CMakeLists.txt](CMakeLists.txt) | Compiles and links both source files into `pid-tuner`. |

## What an FMT record contains

Think of an `FMT` record as a set of instructions for reading one type of record. A `PIDR` sample contains the numbers for one roll-rate measurement. The `FMT` for `PIDR` tells the reader how to find those numbers.

Both records begin with the same two marker bytes and a one-byte message ID. This example uses the IDs from `00000081.BIN` and shows the header bytes in hexadecimal.

```text
A3 95 80 | 67 34 | PIDR | QffffffffffB | TimeUS,Tar,Act,Err,...
A3 95 67 | bytes for TimeUS, Tar, Act, Err, ...
```

The first line is an `FMT` record. Its header ID is `0x80` (128), which tells the reader it is reading a format definition. The first byte *inside* that definition is `0x67` (103), the ID of the message it describes. The next byte, `0x34` (52), is the total size of a `PIDR` record, including its three-byte header. The text fields give the message name, one type code per field, and the matching field names. In the diagram, the text fields omit zero padding and the column list is shortened.

The second line is a `PIDR` sample. Its header ID is `0x67`, so the reader uses the saved layout for ID 103 and reads 49 more bytes. Each subsequent sample with that ID can use the same definition.

## How the reader learns and uses the layout

1. `Reader::next()` reads the three-byte header and checks the two marker bytes.
2. For an `FMT` header, it uses the built-in `FMT` layout. The payload is always 86 bytes in this reader. It contains a one-byte described ID, a one-byte record length, a four-byte name, a 16-byte type string, and a 64-byte column string. This fixed layout lets the reader decode format definitions before it has learned any other format.
3. It copies the definition into a C++ `Format` and stores it in `formats_` at the index for the described ID. For other records, it looks up the stored layout to determine how much payload to read.
4. It returns a `Record` containing a reference to the layout and a `std::span` over the payload. The span borrows the reader's buffer, which is reused on the next call. The CLI reads the fields it needs before advancing.

For example, `record->read_float("Tar")` calls `field()`. The function walks the column names and type codes together. It skips the first eight payload bytes because `TimeUS` has type `Q`, an unsigned 64-bit integer. It then finds `Tar` with type `f` and takes the next four bytes. `read_float()` assembles those bytes in little-endian order and uses `std::bit_cast` to interpret the bits as a float. The CLI writes that value to the CSV's `Target` column.

## How the commands use the reader

- **`inspect`** reads the file once and counts complete records by name. A format definition for a message can exist even if the log has zero samples of that message.
- **`roll`, `pitch`, and `yaw`** count records on the first pass to choose the selected axis's PID message or fall back to `RATE`. They rewind the file and use a fresh reader to export the selected records to CSV.
- **`all`** chooses a source independently for each axis from those same counts. On the second pass, it emits matching samples in file order and adds an `Axis` column. One `RATE` record can supply multiple rows at the same timestamp when multiple axes use it. Axes with no source are reported and omitted. If every axis lacks a source, the command returns an error.
- **`gains`** scans once for `PARM` records and exports `TimeUS`, `Name`, and `Value` for the three axes' rate gains. `read_text16()` uses the `N` type code to find the 16-byte name and copies it up to the first NUL, or copies all 16 bytes if there is no NUL.
- **`vibration`** exports the per-IMU `VIBE` layout. The decoder reads the IMU and clipping counter as unsigned integers, and the three acceleration vibration fields as floats. It reports unsupported layouts and skips those samples.

The `Axis` table in `main.cpp` tells the shared export function which message and fields to read. Each dedicated PID message uses `Tar` and `Act`. A `RATE` record contains all three axes, so the field names depend on the command.

| Command | Dedicated PID message | `RATE` target | `RATE` actual |
| --- | --- | --- | --- |
| `roll` | `PIDR` | `RDes` | `R` |
| `pitch` | `PIDP` | `PDes` | `P` |
| `yaw` | `PIDY` | `YDes` | `Y` |

With `RATE`, the CSV's error and PID contribution columns are blank. For example, `RATE.P` is measured pitch rate and goes under `Actual`. The CSV's `P` column is reserved for the proportional contribution from the dedicated PID message. `TimeUS` is in microseconds since autopilot startup.

A clean end of file stops the scan. A partial final record is skipped and its starting byte offset is reported on stderr. An invalid header or a missing format definition stops decoding with an error. CSV goes to stdout so diagnostics stay out of the redirected file.

## Local browser plot

Vite serves the React and TypeScript frontend in `web/` and registers a Node.js API route on the same loopback address. The UI targets ArduCopter logs. The data flows through these steps:

1. `web/src/main.tsx` sends the selected file as the binary body of `POST /api/log`.
2. `web/log-api.ts` streams the body to a temporary file, runs `build/pid-tuner all`, and removes the temporary file when the request finishes. The executable and its arguments are passed directly to Node's `execFile`.
3. The API groups the CSV rows by axis and reads the source and warnings from stderr. It converts microseconds to seconds since startup and ArduCopter rates from radians per second to degrees per second, following [PID Review's conventions](https://github.com/ArduPilot/WebTools/blob/main/PIDReview/PIDReview.js#L1495). The C++ CLI still exports raw values.
4. React stores the returned series and the active axis in state. `RateReview` uses `web/src/tracking.ts` to compute tracking error as target minus actual, leaving a gap where either value is missing. The chart receives all three traces. Changing axes uses the data already in memory.
5. An applied interval sets the visible x-axis range and selects the samples for the summary. The calculation includes both endpoints and skips missing or non-finite errors. RMS uses the square root of the mean squared error, with each valid sample weighted equally. The peak is the largest absolute error among those samples. Switching axes clears the interval.

The browser reuses the CLI so both entry points exercise the same decoder and source selection. The current API buffers the CLI output for each upload. This gives the browser all three axes in one response and sets a 64 MiB limit on captured CLI output.

The API also calls `pid-tuner gains` for the same upload. It groups the parameter rows by axis and gain, sorts them by timestamp, and removes consecutive records with identical values. The frontend filters this history to the selected interval and uses `gainAt()` to find the most recent value at or before the interval start.

The API calls `pid-tuner vibration` and groups the samples by IMU. It keeps the raw clipping counts and converts timestamps to seconds. React stores the signal checkbox settings across axis changes. Plotly uses the same time axis for visible rates and vibration, with a separate vertical scale for each. The checkbox settings control chart visibility. The applied interval controls the tracking summary.

`summarizeClipping()` in `web/src/clipping.ts` sorts the paired timestamps and counts for one IMU and compares adjacent readings. A comparison belongs to the interval when the later timestamp falls within its bounds, including the endpoints. A counter drop is reported separately. If there are no comparable pairs, the observed increase is unavailable.

## Automated verification

`scripts/test.sh` runs the builds and invokes `scripts/smoke-test.mjs`. The smoke checks generate a DataFlash file with a mix of dedicated PID and fallback `RATE` samples, exercise the compiled CLI, and upload the same bytes to Vite's preview server. Assertions cover the built page, source selection, rate and time conversions, and handling of invalid or incomplete records. The script closes its server and removes the generated files after the run.

![PIDR FMT record](image.png)

The following PIDR FMT record defines how a PIDR record is set. The 'a3 95' are marker bytes with '67' that follows being the message ID which corresponds to the PIDR message. 0x34 (which is in hex) corresponds to size of message in decimal in bytes so 0x34 in hex is 52 in decimal meaning a PIDR message is 52 bytes long. 
