#include "api.h"
#include <napi.h>
#include <algorithm>
#include <cmath>
#include <map>
#include <memory>
#include <vector>

namespace {
using namespace Napi;
using Info = CallbackInfo;
using Session = audiocpp_session;
using Result = audiocpp_result;
using Request = audiocpp_request;

template<class T> auto own(T *value, void (*release)(T *)) {
    if (!value) throw std::runtime_error("audio.cpp returned a null handle");
    return std::unique_ptr<T, decltype(release)>(value, release);
}

std::string text(Napi::Value value) {
    auto s = value.As<String>().Utf8Value();
    if (s.find('\0') != std::string::npos) throw std::invalid_argument("Unexpected NUL in string");
    return s;
}

template<class Set> void forOptions(Napi::Value value, Set set) {
    auto opts = value.As<Array>();
    for (uint32_t i = 0; i < opts.Length(); ++i) {
        auto pair = opts.Get(i).As<Array>();
        set(text(pair.Get(0u)).c_str(), text(pair.Get(1u)).c_str());
    }
}

// The C API owns samples until its handle is freed. Encode directly into a
// transferable JS buffer, never exposing borrowed memory to the application.
Object audio(napi_env env, const float *data, size_t frames, int rate, int channels) {
    if (!data || !frames || rate <= 0 || channels <= 0 || frames > SIZE_MAX / channels / 2)
        throw std::runtime_error("Invalid audio output");
    auto bytes = Uint8Array::New(env, frames * channels * 2);
    auto *out = bytes.Data();
    for (size_t i = 0; i < frames * channels; ++i) {
        const auto sample = static_cast<uint16_t>(std::lround(std::clamp(data[i], -1.f, 32767.f / 32768.f) * 32768));
        *out++ = static_cast<uint8_t>(sample);
        *out++ = static_cast<uint8_t>(sample >> 8);
    }
    auto result = Object::New(env);
    result.Set("data", bytes);
    result.Set("sampleRate", rate);
    result.Set("channels", channels);
    result.Set("format", "pcm");
    return result;
}

struct Sink {
    Api &api;
    Function emit;
    bool active = true;
    bool emitted = false;
    std::exception_ptr error;

    void send(const Result *result) {
        const float *data = nullptr;
        size_t frames = 0;
        int rate = 0, channels = 0;
        auto publish = [&] {
            if (!frames) return;
            HandleScope scope(emit.Env());
            active = emit.Call({audio(emit.Env(), data, frames, rate, channels)}).ToBoolean().Value();
            emitted = true;
        };
        auto status = api.result_audio(result, &data, &frames, &rate, &channels);
        if (status == AUDIOCPP_ERR_NOT_AVAILABLE) {
            const auto count = api.result_named_audio_count(result);
            for (size_t i = 0; active && i < count; ++i) {
                api.check(api.result_named_audio(result, i, nullptr, &data, &frames, &rate, &channels));
                publish();
            }
        } else {
            api.check(status);
            publish();
        }
    }

    // Synchronous on the model's JS worker. Never unwind through a C callback.
    static void event(const audiocpp_event *event, void *context) noexcept {
        auto &sink = *static_cast<Sink *>(context);
        if (!sink.active) return;
        try { sink.send(sink.api.event_as_result(event)); }
        catch (...) { sink.error = std::current_exception(); sink.active = false; }
    }
};

class Model : public ObjectWrap<Model> {
    Api api;
    std::unique_ptr<audiocpp_model, decltype(api.model_free)> model{nullptr, api.model_free};
    std::map<std::string, std::unique_ptr<Session, decltype(api.session_free)>> sessions;
    std::unique_ptr<audiocpp_options, decltype(api.options_free)> settings{nullptr, api.options_free};
    std::string backend;
    int device, threads;
    Session *live = nullptr;
    int64_t offset = 0;

    auto options(Napi::Value entries) {
        auto opts = own(api.options_create(), api.options_free);
        forOptions(entries, [&](auto key, auto value) {
            api.check(api.options_set(opts.get(), key, value));
        });
        return opts;
    }

    auto request(Napi::Value entries) {
        auto req = own(api.request_create(), api.request_free);
        forOptions(entries, [&](auto key, auto value) {
            api.check(api.request_set_option(req.get(), key, value));
        });
        return req;
    }

    Session *session(const std::string &task, bool streaming) {
        if (!model) throw std::runtime_error("Model is closed");
        const char *mode = streaming ? "streaming" : "offline";
        const auto key = task + "/" + mode;
        auto found = sessions.find(key);
        if (found != sessions.end()) return found->second.get();
        if (!api.model_supports(model.get(), task.c_str(), mode))
            throw std::runtime_error("Model does not support " + key);
        audiocpp_backend_config config{backend.c_str(), device, threads};
        Session *ptr = nullptr;
        api.check(api.session_create(model.get(), task.c_str(), mode, &config, settings.get(), &ptr));
        auto handle = own(ptr, api.session_free);
        const char *actual = nullptr, *description = nullptr;
        api.check(api.session_backend(ptr, &actual, nullptr, nullptr, &description));
        if (backend != "best" && (!actual || backend != actual))
            throw std::runtime_error("Requested backend " + backend + " is unavailable");
        // Apple's virtual GPU lacks SIMD-group operations. ggml can abort on
        // unsupported graphs, so switch before submitting any inference work.
        if (actual && std::string(actual) == "metal" && description &&
            std::string(description) == "Apple Paravirtual device") {
            if (backend != "best")
                throw std::runtime_error("Metal inference is unsupported on the Apple Paravirtual device");
            handle.reset();
            backend = "cpu";
            return session(task, streaming);
        }
        sessions.emplace(key, std::move(handle));
        return ptr;
    }

    Napi::Value inspect(const Info &info) {
        auto obj = Object::New(info.Env());
        obj.Set("family", api.model_family(model.get()));
        obj.Set("version", api.build_version());
        auto supports = [&](auto task, auto mode) { return api.model_supports(model.get(), task, mode) != 0; };
        obj.Set("transcription", supports("asr", "offline"));
        obj.Set("realtime", supports("asr", "streaming"));
        obj.Set("speech", supports("tts", "offline"));
        obj.Set("streamingSpeech", supports("tts", "streaming"));
        return obj;
    }

    Napi::Value getBackend(const Info &info) {
        auto *s = session(text(info[0]), info[1].ToBoolean().Value());
        const char *name = nullptr, *description = nullptr;
        int index = 0;
        api.check(api.session_backend(s, &name, &index, nullptr, &description));
        auto obj = Object::New(info.Env());
        obj.Set("backend", name ? name : "");
        obj.Set("device", index);
        obj.Set("description", description ? description : "");
        return obj;
    }

    Napi::Value transcript(napi_env env, const Result *result, int rate, int64_t frames) {
        const char *sentence = nullptr, *language = nullptr;
        api.check(api.result_text(result, &sentence, &language));
        auto obj = Object::New(env);
        obj.Set("text", sentence ? sentence : "");
        if (language && *language) obj.Set("language", language);
        obj.Set("duration", double(frames) / rate);
        const auto count = api.result_word_count(result);
        auto words = Array::New(env, count);
        for (size_t i = 0; i < count; ++i) {
            HandleScope scope(env);
            const char *word = nullptr;
            int64_t start = 0, end = 0;
            float confidence = 0;
            api.check(api.result_word(result, i, &word, &start, &end, &confidence));
            auto item = Object::New(env);
            item.Set("word", word ? word : "");
            // Streaming decoders may timestamp the padded tail used to flush
            // the final token. Keep all returned intervals on the input clock.
            start = std::clamp<int64_t>(start, 0, frames);
            end = std::clamp<int64_t>(end, start, frames);
            item.Set("start", double(start) / rate);
            item.Set("end", double(end) / rate);
            item.Set("confidence", confidence);
            words.Set(static_cast<uint32_t>(i), item);
        }
        obj.Set("words", words);
        return obj;
    }

    auto run(Session *s, Request *req = nullptr) {
        Result *result = nullptr;
        api.check(req ? api.session_run(s, req, &result) : api.stream_finish(s, &result));
        return own(result, api.result_free);
    }

    Napi::Value transcribe(const Info &info) {
        auto samples = info[0].As<Float32Array>();
        int rate = info[1].As<Number>().Int32Value();
        auto req = request(info[2]);
        api.check(api.request_set_audio(req.get(), samples.Data(), samples.ElementLength(), rate, 1));
        auto result = run(session("asr", false), req.get());
        return transcript(info.Env(), result.get(), rate, samples.ElementLength());
    }

    void start(const Info &info) {
        auto req = request(info[0]);
        // Nemotron requires an audio contract during preparation.
        api.check(api.request_set_audio(req.get(), nullptr, 0, 16000, 1));
        auto *s = session("asr", true);
        api.check(api.stream_start(s, req.get()));
        live = s;
        offset = 0;
    }

    Napi::Value append(const Info &info) {
        auto samples = info[0].As<Float32Array>();
        audiocpp_event *event = nullptr;
        api.check(api.stream_push(live, samples.Data(), samples.ElementLength(), 16000, 1, offset, &event));
        auto handle = own(event, api.event_free);
        offset += samples.ElementLength();
        const char *delta = nullptr;
        auto status = api.result_text(api.event_as_result(event), &delta, nullptr);
        if (status != AUDIOCPP_ERR_NOT_AVAILABLE) api.check(status);
        return String::New(info.Env(), delta ? delta : "");
    }

    Napi::Value finish(const Info &info) {
        if (!offset) throw std::runtime_error("Cannot commit empty audio");
        auto result = run(live);
        live = nullptr;
        return transcript(info.Env(), result.get(), 16000, offset);
    }

    void reset(const Info &) {
        if (live) api.check(api.stream_reset(live));
        live = nullptr;
    }

    Napi::Value speech(const Info &info) {
        auto req = request(info[3]);
        auto input = text(info[0]);
        auto language = text(info[1]);
        api.check(api.request_set_text(req.get(), input.c_str(), language.empty() ? nullptr : language.c_str()));
        if (!info[2].IsNull()) api.check(api.request_set_voice_id(req.get(), text(info[2]).c_str()));
        const bool streaming = info[4].IsFunction();
        auto *s = session("tts", streaming);
        if (!streaming) {
            auto result = run(s, req.get());
            const float *data = nullptr;
            size_t frames = 0;
            int rate = 0, channels = 0;
            api.check(api.result_audio(result.get(), &data, &frames, &rate, &channels));
            return audio(info.Env(), data, frames, rate, channels);
        }
        Sink sink{api, info[4].As<Function>(), true, false, nullptr};
        audiocpp_stream_output_kind kind;
        api.check(api.stream_policy(s, nullptr, &kind, nullptr, nullptr));
        struct Cleanup {
            Api &api;
            Session *s;
            ~Cleanup() {
                api.stream_set_event_callback(s, nullptr, nullptr);
                api.stream_reset(s);
            }
        } cleanup{api, s};
        if (kind == AUDIOCPP_STREAM_OUTPUT_FINAL_RESULT)
            api.check(api.stream_set_event_callback(s, Sink::event, &sink));
        api.check(api.stream_start(s, req.get()));
        while (kind == AUDIOCPP_STREAM_OUTPUT_PULL_EVENTS && sink.active) {
            audiocpp_event *event = nullptr;
            api.check(api.stream_next_event(s, &event));
            if (!event) break;
            auto handle = own(event, api.event_free);
            Sink::event(event, &sink);
        }
        if (sink.error) std::rethrow_exception(sink.error);
        if (sink.active) {
            auto result = run(s);
            if (!sink.emitted) sink.send(result.get());
            if (!sink.emitted) throw std::runtime_error("Model returned no audio");
        }
        return info.Env().Undefined();
    }

    void close(const Info &) {
        live = nullptr;
        sessions.clear();
        model.reset();
        settings.reset();
    }

public:
    explicit Model(const Info &info) : ObjectWrap(info), api(text(info[0])) {
        auto path = text(info[1]);
        auto family = text(info[2]);
        backend = text(info[3]);
        device = info[4].As<Number>().Int32Value();
        threads = info[5].As<Number>().Int32Value();
        auto opts = options(info[6]);
        settings = options(info[7]);
        audiocpp_registry *registry = nullptr;
        api.check(api.registry_create(nullptr, &registry));
        auto owner = own(registry, api.registry_free);
        audiocpp_model_config config{family.empty() ? nullptr : family.c_str(), nullptr, nullptr, nullptr};
        audiocpp_model *ptr = nullptr;
        api.check(api.model_load(registry, path.c_str(), &config, opts.get(), &ptr));
        model.reset(ptr);
    }

    static Object init(Napi::Env env, Object exports) {
        exports.Set("Model", DefineClass(env, "Model", {
            InstanceMethod("inspect", &Model::inspect), InstanceMethod("backend", &Model::getBackend),
            InstanceMethod("transcribe", &Model::transcribe), InstanceMethod("start", &Model::start),
            InstanceMethod("append", &Model::append), InstanceMethod("finish", &Model::finish),
            InstanceMethod("reset", &Model::reset), InstanceMethod("speech", &Model::speech),
            InstanceMethod("close", &Model::close)
        }));
        return exports;
    }
};
Object init(Napi::Env env, Object exports) { return Model::init(env, exports); }
} // namespace
NODE_API_MODULE(audio, init)
