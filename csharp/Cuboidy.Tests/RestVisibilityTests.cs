using System.Collections.Generic;
using System.IO;
using System.Linq;
using Cuboidy.Runtime;
using NUnit.Framework;

namespace Cuboidy.Tests;

// SPEC §6.2 `visible`: the paths a renderer reads -- `Placements`, `TryPose`
// in both forms -- on the shared fixture. Parity covers the numbers; this
// covers the model's own surface.
[TestFixture]
public class RestVisibilityTests
{
    private static CuboidyModel Blinker() =>
        CuboidyModel.Load(Path.Combine(TestPaths.FixturesDir, "resolves", "rest-visibility")).Value;

    private static bool Shown(IEnumerable<Placement> placements, string part) =>
        placements.Single(p => p.Name == part).Visible;

    [Test]
    public void HiddenAtRestAndInAClipThatNeverKeysIt()
    {
        CuboidyModel m = Blinker();
        Assert.That(m.Manifest.Parts.Single(p => p.Name == "eye_closed").Visible, Is.False);
        Assert.That(m.RestVisible("eye_closed"), Is.False);
        Assert.That(m.RestVisible("eye_open"), Is.True);
        Assert.That(Shown(m.Placements(), "eye_closed"), Is.False);
        Assert.That(Shown(m.Placements(), "eye_open"), Is.True);
        Assert.That(Shown(m.Placements(m.Pose("nod", 0.5)), "eye_closed"), Is.False);
    }

    [Test]
    public void AClipShowsItOnlyWhereItsKeysDo_InBothPosingForms()
    {
        CuboidyModel m = Blinker();
        var into = new Dictionary<string, Pose>();
        var placements = new List<Placement>();
        foreach ((double t, bool closed) in new[] { (0.5, false), (1.85, true), (1.95, false) })
        {
            Assert.That(Shown(m.Placements(m.Pose("blink", t)), "eye_closed"), Is.EqualTo(closed), $"t={t}");
            Assert.That(m.TryPose("blink", t, into), Is.True);
            m.Placements(into, placements);
            Assert.That(Shown(placements, "eye_closed"), Is.EqualTo(closed), $"t={t}, kept form");
            Assert.That(Shown(placements, "eye_open"), Is.EqualTo(!closed), $"t={t}, kept form");
        }
    }

    [Test]
    public void AKeyframeScaleOfZeroIsPosed()
    {
        CuboidyModel m = Blinker();
        Placement flower = m.Placements(m.Pose("pop", 0)).Single(p => p.Name == "flower");
        Assert.That(flower.Scale, Is.EqualTo(new Vec3(0, 0, 0)));
        Assert.That(flower.Visible, Is.True);
    }
}
