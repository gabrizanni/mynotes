using System.Buffers.Binary;
using NAudio.Wave;

namespace MyNotes.Capture;

/// <summary>
/// Writes what the microphone gives as one channel of 16-bit PCM, at its own rate.
/// Of two channels an average halves a voice that is on one only, and silences one that they carry upside down to each
/// other, as some arrays do. So every channel is added, because a voice may be on any; one that would take away from the
/// others is turned over; and the sum is made as loud as the loudest channel.
/// </summary>
internal sealed class MonoMixer
{
    private readonly WaveFormat source;
    // What each channel shares with each other one, mostly in the last second. Loud sounds weigh more: a pause changes nothing.
    private readonly double[,] shared;
    private readonly int[] signs;
    private readonly float[] samples;
    private float[]? gains;
    private byte[] output = [];

    internal WaveFormat Format { get; }

    private MonoMixer(WaveFormat source)
    {
        this.source = source;
        Format = new WaveFormat(source.SampleRate, 16, 1);
        shared = new double[source.Channels, source.Channels];
        samples = new float[source.SampleRate / 20 * source.Channels];
        signs = Enumerable.Repeat(1, source.Channels).ToArray();
    }

    /// <summary>Null for a format it does not know, to be staged as it is.</summary>
    internal static MonoMixer? For(WaveFormat format)
    {
        format = (format as WaveFormatExtensible)?.ToStandardWaveFormat() ?? format;
        return (format.Encoding, format.BitsPerSample) is (WaveFormatEncoding.IeeeFloat, 32) or (WaveFormatEncoding.Pcm, 16 or 24 or 32)
            && format.Channels > 0 && format.BlockAlign == format.Channels * format.BitsPerSample / 8 ? new MonoMixer(format) : null;
    }

    /// <summary>The same buffer is used again by the next call: a microphone does not wait for the garbage collector.</summary>
    internal ReadOnlySpan<byte> Convert(ReadOnlySpan<byte> recorded)
    {
        var frames = recorded.Length / source.BlockAlign;
        if (output.Length < frames * 2)
            output = new byte[frames * 2];
        var mixed = output.AsSpan(0, frames * 2);
        // A twentieth of a second at a time, however much of it Windows gives at once.
        var part = samples.Length / source.Channels;
        for (var start = 0; start < frames; start += part)
        {
            var count = Math.Min(part, frames - start);
            Mix(recorded.Slice(start * source.BlockAlign, count * source.BlockAlign), mixed.Slice(start * 2, count * 2));
        }
        return mixed;
    }

    private void Mix(ReadOnlySpan<byte> recorded, Span<byte> mixed)
    {
        var channels = source.Channels;
        var frames = mixed.Length / 2;
        for (var index = 0; index < frames * channels; index++)
            samples[index] = Sample(recorded[(index * source.BitsPerSample / 8)..]);
        Compare(frames);
        if (Gains() is not { } next)
        {
            mixed.Clear(); // Not a sound so far.
            return;
        }
        // From the previous gains to these little by little: a jump would be heard.
        var previous = gains ?? next;
        gains = next;
        for (var frame = 0; frame < frames; frame++)
        {
            var part = (frame + 1f) / frames;
            var sum = 0f;
            for (var channel = 0; channel < channels; channel++)
                sum += samples[frame * channels + channel] * (previous[channel] + (next[channel] - previous[channel]) * part);
            BinaryPrimitives.WriteInt16LittleEndian(mixed[(frame * 2)..], (short)Math.Clamp(MathF.Round(sum * 32768), short.MinValue, short.MaxValue));
        }
    }

    private float Sample(ReadOnlySpan<byte> bytes)
    {
        if (source.Encoding == WaveFormatEncoding.IeeeFloat)
        {
            var value = BinaryPrimitives.ReadSingleLittleEndian(bytes);
            return float.IsNaN(value) ? 0 : Math.Clamp(value, -1, 1); // One that is no number would stay in the comparison forever.
        }
        return source.BitsPerSample switch
        {
            16 => BinaryPrimitives.ReadInt16LittleEndian(bytes) / 32768f,
            24 => (bytes[0] << 8 | bytes[1] << 16 | bytes[2] << 24) / 2147483648f,
            _ => BinaryPrimitives.ReadInt32LittleEndian(bytes) / 2147483648f
        };
    }

    private void Compare(int frames)
    {
        var channels = source.Channels;
        var kept = Math.Exp(-(double)frames / source.SampleRate);
        for (var one = 0; one < channels; one++)
            for (var other = one; other < channels; other++)
            {
                var sum = 0d;
                for (var index = 0; index < frames * channels; index += channels)
                    sum += samples[index + one] * samples[index + other];
                shared[one, other] = shared[other, one] = shared[one, other] * kept + sum;
            }
    }

    /// <summary>The gain of each channel, negative if it is turned over; null before the first sound.</summary>
    private float[]? Gains()
    {
        var channels = source.Channels;
        var loudest = 0;
        for (var channel = 1; channel < channels; channel++)
            if (shared[channel, channel] > shared[loudest, loudest])
                loudest = channel;
        var energy = shared[loudest, loudest];
        if (energy == 0)
            return null;
        // The sum starts from the loudest channel, and each other one may only add to it.
        var added = new List<int>(channels) { loudest };
        for (var channel = 0; channel < channels; channel++)
        {
            if (channel == loudest)
                continue;
            var common = 0d;
            foreach (var other in added)
                common += 2 * signs[channel] * signs[other] * shared[channel, other];
            if (common + shared[channel, channel] < 0)
            {
                signs[channel] = -signs[channel];
                common = -common;
            }
            energy += common + shared[channel, channel];
            added.Add(channel);
        }
        var level = Math.Sqrt(shared[loudest, loudest] / energy);
        return Array.ConvertAll(signs, sign => (float)(sign * level));
    }
}
