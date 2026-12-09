#pragma once

#include <array>
#include <cstddef>
#include <cstdint>
#include <istream>
#include <optional>
#include <span>
#include <string>
#include <string_view>

namespace dataflash {

// Describes the on-disk layout for one DataFlash message type.
struct Format {
    std::size_t length;  // Total record size in bytes, including the header.
    std::string name;   // Short message name, such as PIDR.
    std::string types;  // One format code per field, in payload order.
    std::string columns;  // Comma-separated field names in the same order.
};

// A decoded record's schema and a borrowed view of its raw payload bytes.
struct Record {
    const Format& format;
    std::span<const unsigned char> payload;

    // Read TimeUS as microseconds since autopilot startup, if available.
    std::optional<std::uint64_t> timestamp() const;

    // Read a named field stored as a float, or return nullopt if it cannot be read as one.
    std::optional<float> read_float(std::string_view column) const;

    // Read an unsigned byte (B) or unsigned 32-bit integer (I).
    std::optional<std::uint32_t> read_unsigned(std::string_view column) const;

    // Copy a named 16-byte text field, stopping at the first NUL.
    std::optional<std::string> read_text16(std::string_view column) const;
};

// Reads records sequentially and learns their layouts from FMT records.
class Reader {
public:
    // Borrow an input stream that the caller keeps alive for the reader's lifetime.
    explicit Reader(std::istream& input) : input_(input) {}

    // Read one complete record, or return nullopt at EOF. Use the returned
    // record before the next call to next(), which reuses the payload buffer.
    std::optional<Record> next();

    // Return the starting byte offset of a partial final record, if one was found.
    std::optional<std::size_t> truncated_offset() const { return truncated_offset_; }

private:
    std::istream& input_;
    std::array<std::optional<Format>, 256> formats_{};
    std::array<unsigned char, 255> payload_{};
    std::size_t offset_ = 0;

    std::optional<std::size_t> truncated_offset_;
    // Fill the requested span. Return false for a short read at EOF and throw for an I/O error.
    bool read_exact(std::span<unsigned char> bytes);
};

}
