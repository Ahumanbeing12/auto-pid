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

The `Axis` table in `main.cpp` tells the shared export function which message and fields to read. Each dedicated PID message uses `Tar` and `Act`. A `RATE` record contains all three axes, so the field names depend on the command.

| Command | Dedicated PID message | `RATE` target | `RATE` actual |
| --- | --- | --- | --- |
| `roll` | `PIDR` | `RDes` | `R` |
| `pitch` | `PIDP` | `PDes` | `P` |
| `yaw` | `PIDY` | `YDes` | `Y` |

With `RATE`, the CSV's error and PID contribution columns are blank. For example, `RATE.P` is measured pitch rate and goes under `Actual`. The CSV's `P` column is reserved for the proportional contribution from the dedicated PID message. `TimeUS` is in microseconds since autopilot startup.

A clean end of file stops the scan. A partial final record is skipped and its starting byte offset is reported on stderr. An invalid header or a missing format definition stops decoding with an error. CSV goes to stdout so diagnostics stay out of the redirected file.
