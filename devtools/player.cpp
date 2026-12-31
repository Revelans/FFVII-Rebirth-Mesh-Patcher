// Read one ACL stream from the app over stdin. No filenames, disk cache or encoder.
#include <acl/algorithm/uniformly_sampled/decoder.h>
#include <cstdio>
#include <cmath>
#include <fcntl.h>
#include <io.h>
#include <memory>
#include <malloc.h>

int main() {
    using namespace acl;
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
    uint32_t size;
    if (fread(&size, 4, 1, stdin) != 1 || size < 64 || size > 4 * 1024 * 1024) return 1;
    std::unique_ptr<void, decltype(&_aligned_free)> data(_aligned_malloc(size + 64, 16), _aligned_free);
    if (!data || fread(data.get(), 1, size, stdin) != size) return 1;
    const auto& clip = *static_cast<const CompressedClip*>(data.get());
    if (clip.get_size() != size || clip.is_valid(true).any()) return 2;
    const auto& h = get_clip_header(clip);
    if (h.num_bones < 1 || h.num_bones > 256 || h.num_samples < 2 || h.num_samples > 3600 ||
        !(h.sample_rate >= 1 && h.sample_rate <= 240)) return 3;
    uniformly_sampled::DecompressionContext<uniformly_sampled::DefaultDecompressionSettings> context;
    context.initialize(clip);
    const float rate = h.sample_rate;
    const uint32_t frames = h.num_samples;
    fwrite(&rate, 4, 1, stdout);
    fwrite(&frames, 4, 1, stdout);
    for (uint32_t frame = 0; frame < frames; ++frame) {
        context.seek(frame / rate, SampleRoundingPolicy::Nearest);
        for (uint16_t i = 0; i < h.num_bones; ++i) {
            Quat_32 q;
            Vector4_32 t, scale;
            context.decompress_bone(i, &q, &t, &scale);
            const float row[] = {quat_get_x(q), quat_get_y(q), quat_get_z(q), quat_get_w(q),
                                 vector_get_x(t), vector_get_y(t), vector_get_z(t)};
            if (fwrite(row, sizeof(row), 1, stdout) != 1) return 4;
        }
    }
    return 0;
}
