#include "dataflash.hpp"

#include <bit>
#include <stdexcept>

namespace dataflash {
namespace {

constexpr unsigned char format_id = 128;
constexpr std::size_t header_size = 3;
constexpr std::size_t format_payload_size = 2 + 4 + 16 + 64;

// Copy a fixed-width text field up to its first NUL byte, if present.
std::string fixed_string(std::span<const unsigned char> bytes)
{
    std::string_view value(reinterpret_cast<const char*>(bytes.data()), bytes.size());
    return std::string(value.substr(0, value.find('\0')));
}

// Return the on-disk byte width of a format code, or zero for an unknown code.
std::size_t field_width(char type)
{
    switch (type) {
    case 'b': case 'B': case 'M': return 1;
    case 'h': case 'H': case 'c': case 'C': return 2;
    case 'i': case 'I': case 'f': case 'e': case 'E': case 'L': case 'n': return 4;
    case 'd': case 'q': case 'Q': return 8;
    case 'N': return 16;
    case 'Z': case 'a': return 64;
    default: return 0;
    }
}

// Walk column names and type codes together, skipping each field by its byte
// width. Return a view of the matching field, or an empty span if unavailable.
std::span<const unsigned char> field(const Record& record, std::string_view wanted, char type)
{
    std::string_view columns = record.format.columns;
    auto remaining = record.payload;
    for (char code : record.format.types) {
        const auto comma = columns.find(',');
        const auto width = field_width(code);
        if (width == 0 || width > remaining.size()) {
            break;
        }
        if (columns.substr(0, comma) == wanted) {
            return code == type ? remaining.first(width) : std::span<const unsigned char>{};
        }
        if (comma == std::string_view::npos) {
            break;
        }
        columns.remove_prefix(comma + 1);
        remaining = remaining.subspan(width);
    }
    return {};
}

// Reconstruct an unsigned integer from bytes stored least significant first.
template <typename UInt>
UInt little_endian(std::span<const unsigned char> bytes)
{
    // Assemble the on-disk integer without requiring aligned memory or a native byte order.
    UInt value = 0;
    for (std::size_t i = 0; i < bytes.size(); ++i) {
        value |= static_cast<UInt>(bytes[i]) << (8 * i);
    }
    return value;
}

}

std::optional<std::uint64_t> Record::timestamp() const
{
    // Q is the DataFlash format code for an unsigned 64-bit integer.
    const auto bytes = field(*this, "TimeUS", 'Q');
    if (bytes.empty()) {
        return std::nullopt;
    }
    return little_endian<std::uint64_t>(bytes);
}

std::optional<float> Record::read_float(std::string_view column) const
{
    const auto bytes = field(*this, column, 'f');
    if (bytes.empty()) {
        return std::nullopt;
    }
    // Assemble the bits in order, then interpret that bit pattern as a float.
    return std::bit_cast<float>(little_endian<std::uint32_t>(bytes));
}

std::optional<std::uint32_t> Record::read_unsigned(std::string_view column) const
{
    for (char type : {'B', 'I'}) {
        const auto bytes = field(*this, column, type);
        if (!bytes.empty()) {
            return little_endian<std::uint32_t>(bytes);
        }
    }
    return std::nullopt;
}

std::optional<std::string> Record::read_text16(std::string_view column) const
{
    const auto bytes = field(*this, column, 'N');
    if (bytes.empty()) {
        return std::nullopt;
    }
    return fixed_string(bytes);
}

bool Reader::read_exact(std::span<unsigned char> bytes)
{
    if (!input_.read(reinterpret_cast<char*>(bytes.data()),
                     static_cast<std::streamsize>(bytes.size()))) {
        if (input_.eof() && !input_.bad()) {
            // offset_ still points to the beginning of the incomplete record.
            truncated_offset_ = offset_;
            return false;
        }
        throw std::runtime_error("Unreadable record at byte " + std::to_string(offset_));
    }
    return true;
}

std::optional<Record> Reader::next()
{
    // Check for EOF before starting a record so a clean ending isn't marked as truncated.
    if (input_.peek() == std::char_traits<char>::eof() && input_.eof() && !input_.bad()) {
        return std::nullopt;
    }

    std::array<unsigned char, header_size> header{};
    if (!read_exact(header)) {
        return std::nullopt;
    }
    if (header[0] != 0xa3 || header[1] != 0x95) {
        throw std::runtime_error("Invalid DataFlash header at byte " + std::to_string(offset_));
    }

    // The third header byte identifies the schema that gives us the record length.
    const auto id = header[2];
    if (id != format_id && !formats_[id]) {
        throw std::runtime_error("Missing format for record ID " + std::to_string(id) +
                                 " at byte " + std::to_string(offset_));
    }

    // FMT has a fixed payload layout so it can bootstrap the table, including its own entry.
    static const Format fmt{header_size + format_payload_size, "FMT", "BBnNZ",
                            "Type,Length,Name,Format,Columns"};
    const auto& format = id == format_id ? fmt : *formats_[id];
    auto bytes = std::span(payload_).first(format.length - header_size);
    if (!read_exact(bytes)) {
        return std::nullopt;
    }

    if (id == format_id) {
        // An FMT payload starts with the ID and length of the message it describes.
        if (bytes[1] < header_size) {
            throw std::runtime_error("Invalid format length at byte " + std::to_string(offset_));
        }
        formats_[bytes[0]] = Format{bytes[1], fixed_string(bytes.subspan(2, 4)),
                                    fixed_string(bytes.subspan(6, 16)),
                                    fixed_string(bytes.subspan(22, 64))};
    }

    offset_ += format.length;
    return Record{format, bytes};
}

}
