using System.Collections.Generic;
using System.IO;
using System.Linq;
using Cuboidy.Runtime;
using NUnit.Framework;

namespace Cuboidy.Tests;

// SPEC §8: a load reads inside the package folder unless its caller says
// otherwise. The fixture's model reaches `../shared/` through all five
// reference kinds -- the geometry list, a part's `geometry.path`, a clip, the
// manifest's palette and a geometry file's palette (from `parts/`).
[TestFixture]
public class ReferenceScopeTests
{
    private static readonly string Model =
        Path.Combine(TestPaths.FixturesDir, "references", "outside-package", "model");

    private static (List<string> Asked, ResolvedProject Project) Load(ReferenceScope scope)
    {
        var asked = new List<string>();
        Result<CuboidyPackage> r = PackageLoader.Load(Model, path =>
        {
            asked.Add(path);
            string file = Path.Combine(Model, path.Replace('/', Path.DirectorySeparatorChar));
            return File.Exists(file) ? File.ReadAllText(file) : null;
        }, scope);
        Assert.That(r.Ok, Is.True, r.Ok ? "" : r.Message);
        return (asked, r.Value.Project);
    }

    [Test]
    public void KeepsAPathInsideThePackageHoweverItIsSpelled()
    {
        Assert.That(PackageLoader.ReferenceAllowed("anims/walk.json"), Is.True);
        Assert.That(PackageLoader.ReferenceAllowed("a/../b.json"), Is.True);
        Assert.That(PackageLoader.ReferenceAllowed("../shared/walk.json"), Is.False);
        Assert.That(PackageLoader.ReferenceAllowed("a/../../x.json"), Is.False);
        Assert.That(PackageLoader.ReferenceAllowed("../x.json", ReferenceScope.Any), Is.True);
        Assert.That(PackageLoader.ReferenceAllowed("cuboidy.json", ReferenceScope.None), Is.False);
    }

    [Test]
    public void ByDefaultNeverAsksForAFileOutsideThePackage_AndSaysWhy()
    {
        (List<string> asked, ResolvedProject project) = Load(ReferenceScope.Package);
        Assert.That(asked, Is.EqualTo(new[] { "cuboidy.json", "parts/body.json" }));
        Assert.That(project.Diagnostics.Select(d => d.File),
            Is.EqualTo(new[] { "../shared/secret.json", "../shared/palette.json", "../shared/walk.json" }));
        foreach (ProjectDiagnostic d in project.Diagnostics)
        {
            Assert.That(d.Diag.Code, Is.EqualTo(CuboidyErrorCode.Missing));
            Assert.That(d.Diag.Message, Does.StartWith($"not read: {d.File} — it is outside the package folder"));
        }

        Assert.That(project.Diagnostics[2].Diag.Message, Does.EndWith("(animation 'walk')"));
        // And the default is the same through the disk loader.
        Assert.That(CuboidyModel.Load(Model).Value.Project.Diagnostics.Count, Is.EqualTo(3));
    }

    [Test]
    public void WithAny_FollowsDotDotAndLoadsEveryReference()
    {
        (List<string> asked, ResolvedProject project) = Load(ReferenceScope.Any);
        Assert.That(asked, Does.Contain("../shared/walk.json"));
        Assert.That(project.Diagnostics, Is.Empty);
        Assert.That(project.Parts["body"].Palette[0].Color, Is.EqualTo(new Color(0, 0xFF, 0, 0xFF)));
        Assert.That(project.Parts["cap"].Palette[0].Color, Is.EqualTo(new Color(0xFF, 0, 0, 0xFF)));
        Assert.That(project.ExternalAnims.ContainsKey("walk"), Is.True);
    }

    [Test]
    public void WithNone_ReadsTheManifestAndNothingElse()
    {
        (List<string> asked, ResolvedProject project) = Load(ReferenceScope.None);
        Assert.That(asked, Is.EqualTo(new[] { "cuboidy.json" }));
        ProjectDiagnostic inside = project.Diagnostics.Single(d => d.File == "parts/body.json");
        Assert.That(inside.Diag.Message,
            Does.StartWith("not read: parts/body.json — this load allows no files but the manifest"));
    }
}
