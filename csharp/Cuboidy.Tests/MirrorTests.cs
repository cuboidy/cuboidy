using System.IO;
using System.Linq;
using Cuboidy.Runtime;
using NUnit.Framework;

namespace Cuboidy.Tests;

// SPEC §6.5: a negative keyframe `scale` mirrors the part. Parity holds the
// --mesh faces (outward, counter-clockwise); this holds what a renderer reads
// off a `Placement` to draw them that way.
[TestFixture]
public class MirrorTests
{
    [Test]
    public void ANegativeKeyframeScaleMirrorsThePlacement()
    {
        CuboidyModel m = CuboidyModel.Load(Path.Combine(TestPaths.FixturesDir, "resolves", "mirror")).Value;
        Placement Cloth(string clip, double t) => m.Placements(m.Pose(clip, t)).Single(p => p.Name == "cloth");
        Assert.That(Cloth("flip", 0).Mirrored, Is.False);
        Assert.That(Cloth("flip", 0.5).Mirrored, Is.True);
        Assert.That(Cloth("turn", 0).Mirrored, Is.False, "two axes negated is a half turn");
        Assert.That(Cloth("flip", 0.5).NormalToWorld(new Vec3(1, 0, 0)), Is.EqualTo(new Vec3(-1, 0, 0)));
        Assert.That(Cloth("flip", 0.5).NormalToWorld(new Vec3(0, 1, 0)), Is.EqualTo(new Vec3(0, 1, 0)));
    }
}
