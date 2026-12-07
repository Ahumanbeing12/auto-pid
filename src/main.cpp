#include "dataflash.hpp"

#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <map>
#include <stdexcept>

namespace {

void export_roll(std::ifstream& input, std::string_view source)
{
    const bool pid = source == "PIDR";
    std::cout << "TimeUS,Target,Actual,Err,P,I,D,FF,DFF\n";
    std::cout << std::setprecision(std::numeric_limits<float>::max_digits10);

    dataflash::Reader reader(input);
    while (const auto record = reader.next()) {
        if (record->format.name != source) {
            continue;
        }
        const auto time = record->timestamp();
        const auto target = record->read_float(pid ? "Tar" : "RDes");
        const auto actual = record->read_float(pid ? "Act" : "R");
        if (!time || !target || !actual) {
            throw std::runtime_error("Unsupported " + std::string(source) + " schema");
        }

        std::cout << *time << ',' << *target << ',' << *actual;
        for (auto column : {"Err", "P", "I", "D", "FF", "DFF"}) {
            std::cout << ',';
            if (pid) {
                if (const auto value = record->read_float(column)) {
                    std::cout << *value;
                }
            }
        }
        std::cout << '\n';
    }
}

}

int main(int argc, char** argv)
{
    if (argc != 3 || (std::string_view(argv[1]) != "inspect" && std::string_view(argv[1]) != "roll")) {
        std::cerr << "Usage: pid-tuner <inspect|roll> <log.BIN>\n";
        return 2;
    }

    try {
        std::ifstream input(argv[2], std::ios::binary);
        if (!input) {
            throw std::runtime_error("Cannot open input log");
        }

        std::map<std::string, std::size_t> counts;
        dataflash::Reader reader(input);
        while (const auto record = reader.next()) {
            ++counts[record->format.name];
        }
        if (const auto offset = reader.truncated_offset()) {
            std::cerr << "Ignoring incomplete final record at byte " << *offset << '\n';
        }
        if (counts.empty()) {
            throw std::runtime_error("Input log is empty");
        }

        if (std::string_view(argv[1]) == "inspect") {
            for (const auto& [name, count] : counts) {
                std::cout << name << '\t' << count << '\n';
            }
        } else {
            const std::string_view source = counts.contains("PIDR") ? "PIDR" : "RATE";
            if (!counts.contains(std::string(source))) {
                throw std::runtime_error("No PIDR or RATE records found");
            }
            std::cerr << "Roll source: " << source << '\n';
            input.clear();
            input.seekg(0);
            if (!input) {
                throw std::runtime_error("Cannot rewind input log");
            }
            export_roll(input, source);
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
