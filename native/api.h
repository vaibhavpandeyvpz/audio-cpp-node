#pragma once
#include "vendor/audiocpp.h"
#include <filesystem>
#include <stdexcept>
#include <string>
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <dlfcn.h>
#endif

// Resolve the official release's symbols against the pinned header. The addon
// is identical for CPU and GPU packages, including user-built shared libraries.
class Library {
#ifdef _WIN32
    HMODULE handle;
    HMODULE cuda = nullptr;
#else
    void *handle;
#endif
public:
    explicit Library(const std::string &path) {
#ifdef _WIN32
        handle = LoadLibraryExW(std::filesystem::u8path(path).c_str(), nullptr,
                                LOAD_WITH_ALTERED_SEARCH_PATH);
        if (!handle) throw std::runtime_error("Cannot load " + path + " (Windows error " +
                                              std::to_string(GetLastError()) + ")");
        // ggml loads plugins later with LoadLibrary. Preload the CUDA plugin
        // with its own search path so the matching cuBLAS DLLs are resolved
        // without changing process-wide PATH or SetDllDirectory.
        const auto plugin = std::filesystem::u8path(path).parent_path() / L"ggml-cuda.dll";
        cuda = LoadLibraryExW(plugin.c_str(), nullptr, LOAD_WITH_ALTERED_SEARCH_PATH);
#else
        handle = dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
        if (!handle) throw std::runtime_error(dlerror());
#endif
    }

    Library(const Library &) = delete;
    ~Library() {
#ifdef _WIN32
        FreeLibrary(handle);
        if (cuda) FreeLibrary(cuda);
#else
        dlclose(handle);
#endif
    }

    template <class T> T symbol(const char *name) {
#ifdef _WIN32
        auto address = GetProcAddress(handle, name);
#else
        auto address = dlsym(handle, name);
#endif
        if (!address) throw std::runtime_error(std::string("Missing audio.cpp symbol ") + name);
        return reinterpret_cast<T>(address);
    }
};

struct Api {
    Library library;
    explicit Api(const std::string &path) : library(path) {
        const auto version = abi_version();
        if (version < 0x700 || version >= 0x10000)
            throw std::runtime_error("Expected audio.cpp ABI 0.7 or newer within major version 0");
    }

#define BIND(name) decltype(&audiocpp_##name) name = library.symbol<decltype(&audiocpp_##name)>("audiocpp_" #name)
    BIND(abi_version);
    BIND(build_version);
    BIND(last_error);
    BIND(registry_create);
    BIND(registry_free);
    BIND(model_load);
    BIND(model_free);
    BIND(model_supports);
    BIND(model_family);
    BIND(options_create);
    BIND(options_set);
    BIND(options_free);
    BIND(session_create);
    BIND(session_backend);
    BIND(session_free);
    BIND(session_run);
    BIND(request_create);
    BIND(request_free);
    BIND(request_set_text);
    BIND(request_set_voice_id);
    BIND(request_set_audio);
    BIND(request_set_option);
    BIND(result_free);
    BIND(result_text);
    BIND(result_word_count);
    BIND(result_word);
    BIND(result_audio);
    BIND(result_named_audio_count);
    BIND(result_named_audio);
    BIND(stream_policy);
    BIND(stream_set_event_callback);
    BIND(stream_start);
    BIND(stream_push);
    BIND(stream_next_event);
    BIND(stream_finish);
    BIND(stream_reset);
    BIND(event_as_result);
    BIND(event_free);
#undef BIND

    void check(audiocpp_status status) const {
        if (status != AUDIOCPP_OK)
            throw std::runtime_error("audio.cpp (" + std::to_string(status) + "): " + last_error());
    }
};
