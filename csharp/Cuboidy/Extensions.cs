// Port of ts/packages/core/src/extensions.ts.
//
// SPEC §6.16: a consumer's own data, under a namespace of its own choosing —
// on the manifest, a manifest part and an animation, and nowhere else. This
// library reads it and hands it back; nothing drawn, posed or sampled here
// looks at it.
//
// Each namespace's value is a CLONED JsonElement: `ParseManifestText` disposes
// its JsonDocument once the manifest is read, and a clone owns its own copy of
// the bytes, so the value outlives that document.

using System;
using System.Text.Json;

namespace Cuboidy;

internal static class ExtensionsSchema
{
    // A namespace's value nests at most this many arrays and objects, its own
    // value counting as the first. The deepest place an extension sits is level
    // 4 of a manifest, so a valid document stays well inside
    // `JsonDocumentOptions.MaxDepth`'s default of 64 — past which this reader
    // would fail to parse what the reference reports as `invalid-value`.
    public const int DepthMax = 16;

    public static OrderedMap<JsonElement> Read(JsonElement e, DocPath at) =>
        AnimationSchema.ReadIdentifierMap(e, at, ReadNamespace);

    private static JsonElement ReadNamespace(JsonElement e, DocPath at)
    {
        if (Nesting(e, DepthMax + 1) > DepthMax)
        {
            throw JsonRead.Fail(
                CuboidyErrorCode.InvalidValue,
                $"an extension nests deeper than {DepthMax} arrays and objects",
                at);
        }

        CheckText(e, at);
        return e.Clone();
    }

    // 0 for a scalar, 1 for `[]`, `{}` or a container of scalars; stops counting
    // past `cap`.
    private static int Nesting(JsonElement e, int cap)
    {
        if (e.ValueKind != JsonValueKind.Array && e.ValueKind != JsonValueKind.Object) return 0;
        if (cap == 0) return 1;
        int deepest = 0;
        if (e.ValueKind == JsonValueKind.Array)
        {
            foreach (JsonElement child in e.EnumerateArray())
            {
                deepest = Math.Max(deepest, Nesting(child, cap - 1));
                if (deepest >= cap) break;
            }
        }
        else
        {
            foreach (JsonProperty property in e.EnumerateObject())
            {
                deepest = Math.Max(deepest, Nesting(property.Value, cap - 1));
                if (deepest >= cap) break;
            }
        }

        return 1 + deepest;
    }

    // Half of a surrogate pair, in a string or a key. System.Text.Json refuses
    // to hand one back as a string (hazard T5), which is how it is found here:
    // the same InvalidOperationException §6.15's description reader catches.
    private static void CheckText(JsonElement e, DocPath at)
    {
        switch (e.ValueKind)
        {
            case JsonValueKind.String:
                try
                {
                    _ = e.GetString();
                }
                catch (InvalidOperationException)
                {
                    throw HalfSurrogate(at);
                }

                break;
            case JsonValueKind.Array:
                int i = 0;
                foreach (JsonElement child in e.EnumerateArray()) CheckText(child, at.Add(i++));
                break;
            case JsonValueKind.Object:
                foreach (JsonProperty property in e.EnumerateObject())
                {
                    string name;
                    try
                    {
                        name = property.Name;
                    }
                    catch (InvalidOperationException)
                    {
                        throw HalfSurrogate(at);
                    }

                    CheckText(property.Value, at.Add(name));
                }

                break;
        }
    }

    private static ReaderException HalfSurrogate(DocPath at) =>
        JsonRead.Fail(
            CuboidyErrorCode.InvalidValue,
            "an extension holds half of a surrogate pair, which is not text",
            at);
}
