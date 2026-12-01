using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using NUnit.Framework;

namespace Cuboidy.Tests;

// SPEC §6.16: a consumer's own data on the manifest, a part or an animation.
// The reader keeps it as JSON and nothing else reads it. The shared fixtures
// (manifest/invalid-value/extensions-*, manifest/unknown/extensions-on-*,
// geometry/unknown/extensions-field, resolves/extensions) carry the codes;
// this file checks what the fixtures cannot: the values, and that a model
// with extensions is the same model without them.
[TestFixture]
public class ExtensionsTests
{
    private static string FixtureDir => Path.Combine(TestPaths.FixturesDir, "resolves", "extensions");

    private static Result<Manifest> Parse(string json) => ManifestReader.ParseManifestText(json);

    private static string Model(string extra) =>
        "{ \"name\": \"m\", \"parts\": [{ \"name\": \"a\" }]" + extra + " }";

    private static string Nest(int levels)
    {
        string v = "1";
        for (int i = 0; i < levels; i++) v = "[" + v + "]";
        return v;
    }

    [Test]
    public void TheFixtureReadsBackAtAllThreePlaces()
    {
        CuboidyPackage pkg = PackageLoader.LoadDirectory(FixtureDir).Value;
        Manifest m = pkg.Manifest;

        Assert.That(m.Extensions!.Keys, Is.EqualTo(new[] { "acme", "zeta" }));
        JsonElement acme = m.Extensions["acme"];
        Assert.That(acme.GetProperty("label").GetString(), Is.EqualTo("\u5b9d\u7bb1 \U0001F381"));
        Assert.That(acme.GetProperty("nested").GetProperty("a").GetProperty("b")[1].GetProperty("c").GetString(),
            Is.EqualTo("deep"));
        Assert.That(m.Extensions["zeta"].GetInt32(), Is.EqualTo(0));

        Assert.That(m.Parts[0].Extensions!["acme"].GetProperty("tags").GetArrayLength(), Is.EqualTo(4));
        Assert.That(m.Parts[1].Extensions, Is.Null);

        Assert.That(m.Animations["open"].Inline!.Extensions!["acme"].GetProperty("sound").GetString(),
            Is.EqualTo("creak"));
        // The clip in its own file is the same object, extensions included.
        Assert.That(pkg.Project.ExternalAnims["spin"].Anim.Extensions!["acme"].GetProperty("loopSound").GetString(),
            Is.EqualTo("whirr"));
    }

    [Test]
    public void AnyJsonIsAValueAndEmptyIsAllowed()
    {
        foreach (string value in new[] { "null", "0", "-1.5", "true", "\"t\"", "[]", "{}", "[1, \"a\", { \"b\": null }]" })
        {
            Assert.That(Parse(Model($", \"extensions\": {{ \"acme\": {value} }}")).Ok, Is.True, value);
        }

        Assert.That(Parse(Model(", \"extensions\": {}")).Ok, Is.True);
    }

    [Test]
    public void TheBoundsAreTheReferencesBounds()
    {
        Assert.That(Parse(Model($", \"extensions\": {{ \"acme\": {Nest(16)} }}")).Ok, Is.True);
        Result<Manifest> deep = Parse(Model($", \"extensions\": {{ \"acme\": {Nest(17)} }}"));
        Assert.That(deep.Code, Is.EqualTo(CuboidyErrorCode.InvalidValue), deep.Message);

        foreach (string bad in new[] { "5", "\"acme\"", "[\"acme\"]", "null", "{ \"my game\": 1 }", "{ \"9lives\": 1 }" })
        {
            Result<Manifest> r = Parse(Model($", \"extensions\": {bad}"));
            Assert.That(r.Code, Is.EqualTo(CuboidyErrorCode.InvalidValue), bad);
        }

        // Half of a surrogate pair, in a value and in a key.
        Assert.That(Parse(Model(", \"extensions\": { \"acme\": { \"s\": \"a \\ud83d\" } }")).Code,
            Is.EqualTo(CuboidyErrorCode.InvalidValue));
        Assert.That(Parse(Model(", \"extensions\": { \"acme\": { \"\\udc00\": 1 } }")).Code,
            Is.EqualTo(CuboidyErrorCode.InvalidValue));
        // A whole pair is a character like any other.
        Assert.That(Parse(Model(", \"extensions\": { \"acme\": \"\\ud83c\\udf81\" }")).Ok, Is.True);
    }

    [Test]
    public void OnlyThreePlacesCarryThem()
    {
        string socket = "{ \"name\": \"m\", \"parts\": [{ \"name\": \"a\" }], " +
                        "\"sockets\": { \"w\": { \"part\": \"a\", \"socket\": \"s\", \"extensions\": {} } } }";
        Assert.That(Parse(socket).Code, Is.EqualTo(CuboidyErrorCode.Unknown));
        string track = "{ \"name\": \"m\", \"parts\": [{ \"name\": \"a\" }], \"animations\": { \"idle\": " +
                       "{ \"duration\": 1.0, \"loop\": true, \"parts\": { \"a\": { \"0.0\": { \"extensions\": {} } } } } } }";
        Assert.That(Parse(track).Code, Is.EqualTo(CuboidyErrorCode.Unknown));
    }

    [Test]
    public void TheFixturePosesAndMeshesAsTheSamePackageWithoutThem()
    {
        string bare = StrippedCopy();
        try
        {
            CuboidyPackage with = PackageLoader.LoadDirectory(FixtureDir).Value;
            CuboidyPackage without = PackageLoader.LoadDirectory(bare).Value;
            Assert.That(with.Project.Resolved && without.Project.Resolved, Is.True);

            foreach ((string? clip, double t) in new (string?, double)[]
                     {
                         (null, 0), ("open", 0.25), ("open", 0.5), ("spin", 0.7),
                     })
            {
                Assert.That(ParityFormat.TransformsAndSockets(with, clip, t),
                    Is.EqualTo(ParityFormat.TransformsAndSockets(without, clip, t)), $"{clip} {t}");
                Assert.That(ParityFormat.MeshLines(with, clip, t, withFaces: true),
                    Is.EqualTo(ParityFormat.MeshLines(without, clip, t, withFaces: true)), $"{clip} {t}");
            }
        }
        finally
        {
            Directory.Delete(bare, recursive: true);
        }
    }

    // The fixture, with every `extensions` removed from the three places it
    // may be, in a fresh directory.
    private static string StrippedCopy()
    {
        string target = Path.Combine(Path.GetTempPath(), "cuboidy-ext-" + Guid.NewGuid().ToString("N"));
        foreach (string file in Directory.GetFiles(FixtureDir, "*.json", SearchOption.AllDirectories))
        {
            JsonObject json = JsonNode.Parse(File.ReadAllText(file))!.AsObject();
            json.Remove("extensions");
            if (json["parts"] is JsonArray parts)
            {
                foreach (JsonNode? p in parts) p!.AsObject().Remove("extensions");
            }

            if (json["animations"] is JsonObject animations)
            {
                foreach (KeyValuePair<string, JsonNode?> a in animations)
                {
                    if (a.Value is JsonObject clip) clip.Remove("extensions");
                }
            }

            string to = Path.Combine(target, Path.GetRelativePath(FixtureDir, file));
            Directory.CreateDirectory(Path.GetDirectoryName(to)!);
            File.WriteAllText(to, json.ToJsonString());
        }

        return target;
    }
}
