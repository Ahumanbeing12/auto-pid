#include "dataflash.hpp"

#include <algorithm>
#include <array>
#include <cmath>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <map>
#include <stdexcept>

namespace {

struct Axis {
    std::string_view command;
    std::string_view pid_message;
    std::string_view rate_target;
    std::string_view rate_actual;
};

// PID messages share Tar and Act. RATE uses different column names for each axis.
constexpr std::array axes{
    Axis{"roll", "PIDR", "RDes", "R"},
    Axis{"pitch", "PIDP", "PDes", "P"},
    Axis{"yaw", "PIDY", "YDes", "Y"},
};

using AxisSources = std::array<std::string_view, axes.size()>;

void write_gain(const dataflash::Record& record)
{
    const auto name = record.read_text16("Name");
    if (!name) {
        throw std::runtime_error("Unsupported PARM name field");
    }

    // Select the rate gains and exclude parameters such as filters and limits.
    constexpr std::array<std::string_view, 3> prefixes{
        "ATC_RAT_RLL_", "ATC_RAT_PIT_", "ATC_RAT_YAW_",
    };
    constexpr std::array<std::string_view, 5> suffixes{"P", "I", "D", "FF", "D_FF"};
    const auto prefix = std::ranges::find_if(prefixes, [&](auto candidate) {
        return name->starts_with(candidate);
    });
    if (prefix == prefixes.end()) {
        return;
    }
    const auto suffix = std::string_view(*name).substr(prefix->size());
    if (std::ranges::find(suffixes, suffix) == suffixes.end()) {
        return;
    }

    const auto time = record.timestamp();
    const auto value = record.read_float("Value");
    if (!time || !value) {
        throw std::runtime_error("Unsupported PARM value or timestamp field");
    }
    if (std::isfinite(*value)) {
        std::cout << *time << ',' << *name << ',' << *value << '\n';
    }
}

bool write_vibration(const dataflash::Record& record)
{
    const auto time = record.timestamp();
    const auto imu = record.read_unsigned("IMU");
    const auto x = record.read_float("VibeX");
    const auto y = record.read_float("VibeY");
    const auto z = record.read_float("VibeZ");
    const auto clip = record.read_unsigned("Clip");
    if (!time || !imu || !x || !y || !z || !clip) {
        return false;
    }
    std::cout << *time << ',' << *imu << ',' << *x << ',' << *y << ',' << *z << ',' << *clip << '\n';
    return true;
}

void write_sample(const dataflash::Record& record, const Axis& axis, bool include_axis)
{
    const bool pid = record.format.name == axis.pid_message;
    const auto time = record.timestamp();
    const auto target = record.read_float(pid ? "Tar" : axis.rate_target);
    const auto actual = record.read_float(pid ? "Act" : axis.rate_actual);
    if (!time || !target || !actual) {
        throw std::runtime_error("Unsupported " + record.format.name + " schema");
    }

    if (include_axis) {
        std::cout << axis.command << ',';
    }
    std::cout << *time << ',' << *target << ',' << *actual;
    for (auto column : {"Err", "P", "I", "D", "FF", "DFF"}) {
        std::cout << ',';
        if (pid) {
            if (const auto value = record.read_float(column)) {
                std::cout << *value;
            }
        }
    }
    std::cout << '\n';
}

void export_samples(std::ifstream& input, const AxisSources& sources, bool include_axis)
{
    if (include_axis) {
        std::cout << "Axis,";
    }
    std::cout << "TimeUS,Target,Actual,Err,P,I,D,FF,DFF\n";
    std::cout << std::setprecision(std::numeric_limits<float>::max_digits10);

    dataflash::Reader reader(input);
    while (const auto record = reader.next()) {
        // A single RATE record can supply a row for each axis that uses it.
        for (std::size_t i = 0; i < axes.size(); ++i) {
            if (!sources[i].empty() && record->format.name == sources[i]) {
                write_sample(*record, axes[i], include_axis);
            }
        }
    }
}

}

int main(int argc, char** argv)
{
    const std::string_view command = argc == 3 ? argv[1] : "";
    const bool all = command == "all";
    const bool gains = command == "gains";
    const bool vibration = command == "vibration";
    const auto axis = std::ranges::find(axes, command, &Axis::command);
    if (command != "inspect" && !all && !gains && !vibration && axis == axes.end()) {
        std::cerr << "Usage: pid-tuner <inspect|roll|pitch|yaw|all|gains|vibration> <log.BIN>\n";
        return 2;
    }

    try {
        std::ifstream input(argv[2], std::ios::binary);
        if (!input) {
            throw std::runtime_error("Cannot open input log");
        }

        std::map<std::string, std::size_t> counts;
        dataflash::Reader reader(input);
        bool unsupported_vibration = false;
        if (gains) {
            std::cout << "TimeUS,Name,Value\n";
        } else if (vibration) {
            std::cout << "TimeUS,IMU,VibeX,VibeY,VibeZ,Clip\n";
        }
        if (gains || vibration) {
            std::cout << std::setprecision(std::numeric_limits<float>::max_digits10);
        }
        while (const auto record = reader.next()) {
            ++counts[record->format.name];
            if (gains && record->format.name == "PARM") {
                write_gain(*record);
            }
            if (vibration && record->format.name == "VIBE" && !write_vibration(*record)) {
                unsupported_vibration = true;
            }
        }
        if (unsupported_vibration) {
            std::cerr << "Skipped VIBE records without a supported per-IMU layout\n";
        }
        if (const auto offset = reader.truncated_offset()) {
            std::cerr << "Ignoring incomplete final record at byte " << *offset << '\n';
        }
        if (counts.empty()) {
            throw std::runtime_error("Input log is empty");
        }

        if (command == "inspect") {
            for (const auto& [name, count] : counts) {
                std::cout << name << '\t' << count << '\n';
            }
        } else if (!gains && !vibration) {
            AxisSources sources{};
            for (std::size_t i = 0; i < axes.size(); ++i) {
                const auto& selected = axes[i];
                if (!all && &selected != axis) {
                    continue;
                }
                if (counts.contains(std::string(selected.pid_message))) {
                    sources[i] = selected.pid_message;
                } else if (counts.contains("RATE")) {
                    sources[i] = "RATE";
                } else if (!all) {
                    throw std::runtime_error("No " + std::string(selected.pid_message) +
                                             " or RATE records found");
                }
                if (sources[i].empty()) {
                    std::cerr << "No samples for " << selected.command << '\n';
                } else {
                    std::cerr << "Source for " << selected.command << ": " << sources[i] << '\n';
                }
            }
            if (std::ranges::all_of(sources, &std::string_view::empty)) {
                throw std::runtime_error("No roll, pitch, or yaw records found");
            }
            input.clear();
            input.seekg(0);
            if (!input) {
                throw std::runtime_error("Cannot rewind input log");
            }
            export_samples(input, sources, all);
        }

        std::cout.flush();
        if (!std::cout) {
            throw std::runtime_error("Cannot write output");
        }
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
