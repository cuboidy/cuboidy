// The addon's tests, run inside the engine because what they check is the
// engine's side: `FileAccess`, `ArrayMesh`, nodes.
//
//   dotnet build godot/CuboidyGodot.csproj
//   <Godot .NET console> --headless --path godot res://tests/AddonTests.tscn
//
// One line per check, then a summary; the process exits 1 if any failed. The
// shared corpus is read where it lies, by absolute path — `FileAccess` takes
// one as readily as `res://`.

using System;
using System.Collections.Generic;
using System.Linq;
using Godot;
using Cub = Cuboidy;
using CubRt = Cuboidy.Runtime;

namespace CuboidyGodot.Tests;

public partial class AddonTests : Node
{
    private int _failed;
    private int _passed;

    // `godot/` sits in the repository root, beside `fixtures/`.
    private static string Repo => ProjectSettings.GlobalizePath("res://").TrimEnd('/') + "/..";

    private static string Fixture(string name) => $"{Repo}/fixtures/resolves/{name}".SimplifyPath();

    public override void _Ready()
    {
        Run("the manifest-palette fixture loads and resolves", ManifestPaletteLoads);
        Run("the inline part takes the manifest's palette, the other its own", PalettesAreTheFixtures);
        Run("the extensions fixture loads, its extensions kept", ExtensionsLoad);
        Run("a model of one file under a name of its own loads", OneFileUnderItsOwnName);
        Run("a missing one-file model names the file it was given", MissingOneFileNamesItself);
        Run("a missing package directory is `missing`", MissingDirectory);
        Run("the node builds every part and publishes nothing it lacks", NodeBuildsParts);
        Run("OnlyPart builds the one part", OnlyPartBuildsOne);
        Run("a staged mesh builds with the arrays it was given", StagedBuilds);
        Run("the cache prepares on a worker and finishes on the main thread", CachePrepares);
        Run("a merged stage has fewer vertices, and every cell keeps its own tag", MergedStageKeepsTags);
        Run("the cache merges only the parts MergeFaces names", CacheMergesByPart);
        Run("a part hidden at rest is hidden until a clip shows it", RestVisibility);
        Run("a keyframe scale of 0 poses without failing", ScaleZero);
        Run("a negative keyframe scale mirrors the part's node", Mirror);
        Run("references stay inside the package unless the caller widens them", ReferenceScope);
        Run("the cache reads a package with the scope References gives it", CacheReferences);
        Run("a package whose reading throws is reported once, not on every draw", CacheFaulted);

        GD.Print($"addon tests: {_passed} passed, {_failed} failed");
        GetTree().Quit(_failed == 0 ? 0 : 1);
    }

    private void Run(string name, Action test)
    {
        try
        {
            test();
            _passed++;
            GD.Print($"  ok    {name}");
        }
        catch (Exception e)
        {
            _failed++;
            GD.PrintErr($"  FAIL  {name}: {e.Message}");
        }
    }

    private static void Expect(bool condition, string what)
    {
        if (!condition) throw new Exception(what);
    }

    private static Cub.CuboidyPackage Load(string path)
    {
        Cub.Result<Cub.CuboidyPackage> r = CuboidyPackageReader.LoadDirectory(path);
        Expect(r.Ok, $"{path}: {r.Code}: {r.Message}");
        return r.Value;
    }

    // ----- reading ---------------------------------------------------------

    private static void ManifestPaletteLoads()
    {
        Cub.CuboidyPackage pkg = Load(Fixture("manifest-palette"));
        Expect(pkg.Project.Diagnostics.Count == 0,
            string.Join("; ", pkg.Project.Diagnostics.Select(d => $"{d.File}: {d.Diag.Message}")));
        Expect(pkg.Project.Resolved, "not resolved");
    }

    private static void PalettesAreTheFixtures()
    {
        Cub.ResolvedProject p = Load(Fixture("manifest-palette")).Project;
        Expect(p.Parts["body"].Palette.Count == 2, $"body has {p.Parts["body"].Palette.Count} colours");
        Expect(p.Parts["body"].Palette[1].Material.Metallic == 1, "body's second colour is not metal");
        Cub.Color cap = p.Parts["cap"].Palette[0].Color;
        Expect(cap == new Cub.Color(0x2e, 0x86, 0xde, 0xff), $"cap is {cap}");
    }

    private static void ExtensionsLoad()
    {
        Cub.CuboidyPackage pkg = Load(Fixture("extensions"));
        Expect(pkg.Project.Resolved, "not resolved");
        Expect(pkg.Manifest.Extensions?.ContainsKey("acme") == true, "the model's extensions are gone");
        Expect(pkg.Project.ExternalAnims["spin"].Anim.Extensions?.ContainsKey("acme") == true,
            "the external clip's extensions are gone");
    }

    private static string WriteUserFile(string name, string text)
    {
        string path = $"user://addon-tests/{name}";
        DirAccess.MakeDirRecursiveAbsolute("user://addon-tests");
        using FileAccess file = FileAccess.Open(path, FileAccess.ModeFlags.Write)
                                ?? throw new Exception($"cannot write {path}");
        file.StoreString(text);
        return path;
    }

    private static void OneFileUnderItsOwnName()
    {
        string path = WriteUserFile("3f9a.json",
            """{"name":"m","palette":"colors.json","parts":[{"name":"head","geometry":{"size":[1,1,1],"voxels":[["0"]]}}]}""");
        WriteUserFile("colors.json", """{"colors":["#00FF00"]}""");
        Cub.CuboidyPackage pkg = Load(path);
        Expect(pkg.Project.Resolved, "not resolved");
        // The file beside it is found against the folder it sits in (§8).
        Expect(pkg.Project.Parts["head"].Palette[0].Color == new Cub.Color(0, 0xff, 0, 0xff), "wrong colour");
    }

    private static void MissingOneFileNamesItself()
    {
        Cub.Result<Cub.CuboidyPackage> r = CuboidyPackageReader.LoadDirectory("user://addon-tests/gone.json");
        Expect(!r.Ok && r.Code == Cub.CuboidyErrorCode.Missing, $"{r.Code}");
        Expect(r.Message.Contains("gone.json") && !r.Message.Contains("cuboidy.json"), r.Message);
    }

    private static void MissingDirectory()
    {
        Cub.Result<Cub.CuboidyPackage> r = CuboidyPackageReader.LoadDirectory("res://no-such-model");
        Expect(!r.Ok && r.Code == Cub.CuboidyErrorCode.Missing, $"{r.Code}: {r.Message}");
    }

    // ----- drawing ---------------------------------------------------------

    private CuboidyModelInstance3D Instance(string modelPath, string onlyPart = "")
    {
        var node = new CuboidyModelInstance3D { OnlyPart = onlyPart, ModelPath = modelPath };
        AddChild(node);
        return node;
    }

    private void NodeBuildsParts()
    {
        CuboidyModelInstance3D node = Instance(Fixture("manifest-palette"));
        try
        {
            Expect(node.Model != null, "no model");
            Expect(node.Parts.Keys.OrderBy(k => k, StringComparer.Ordinal).SequenceEqual(new[] { "body", "cap" }),
                string.Join(",", node.Parts.Keys));
            Expect(node.Parts["body"].Mesh is ArrayMesh { } mesh && mesh.GetSurfaceCount() == 2,
                "body is not two surfaces (two finishes)");
            Expect(node.SocketNames.Count == 0 && node.Socket("weapon") == null, "a socket it does not publish");
            Expect(node.PartFrame("cap") != null && node.PartFrame("nothing") == null, "part frames");
        }
        finally
        {
            node.QueueFree();
        }
    }

    private void OnlyPartBuildsOne()
    {
        CuboidyModelInstance3D node = Instance(Fixture("manifest-palette"), "cap");
        try
        {
            Expect(node.Parts.Keys.SequenceEqual(new[] { "cap" }), string.Join(",", node.Parts.Keys));
        }
        finally
        {
            node.QueueFree();
        }
    }

    private static void StagedBuilds()
    {
        CubRt.CuboidyModel model = CuboidyPackageReader.LoadModel(Fixture("manifest-palette")).Value;
        CuboidyMeshBuilder.Staged staged = CuboidyMeshBuilder.Stage(model.BuildMesh("body"));
        // A consumer can make a Staged of its own from the public arrays.
        var copy = new CuboidyMeshBuilder.Staged(
            staged.Positions, staged.Normals, staged.Colors, staged.Tags, staged.Surfaces);
        ArrayMesh mesh = CuboidyMeshBuilder.Build(copy);
        Expect(mesh.GetSurfaceCount() == staged.Surfaces.Length, "surface count");
        Expect(staged.Positions.Length == 14 * 4, $"{staged.Positions.Length} vertices, body has 14 faces");
        Expect(!CuboidyMeshBuilder.IsBlended(mesh, 0), "an opaque surface reads as blended");
    }

    private static void MergedStageKeepsTags()
    {
        CubRt.CuboidyModel model = CuboidyPackageReader.LoadModel($"{Repo}/models/knight".SimplifyPath()).Value;
        CubRt.MeshData data = model.BuildMesh("torso");
        // A tag that changes every other column and row: merging must stop at it.
        static int Tag(int x, int y, int z) => (x / 2 + y / 3) % 3;
        CuboidyMeshBuilder.Staged plain = CuboidyMeshBuilder.Stage(data, Tag);
        CuboidyMeshBuilder.Staged merged = CuboidyMeshBuilder.Stage(data, Tag, merge: true);
        Expect(merged.Positions.Length < plain.Positions.Length,
            $"{plain.Positions.Length} -> {merged.Positions.Length} vertices");
        // Every cell a merged face covers has the tag that face carries.
        for (int v = 0; v + 3 < merged.Positions.Length; v += 4)
        {
            Vector3 lo = merged.Positions[v], hi = merged.Positions[v];
            for (int c = 1; c < 4; c++)
            {
                lo = new Vector3(Mathf.Min(lo.X, merged.Positions[v + c].X), Mathf.Min(lo.Y, merged.Positions[v + c].Y), Mathf.Min(lo.Z, merged.Positions[v + c].Z));
                hi = new Vector3(Mathf.Max(hi.X, merged.Positions[v + c].X), Mathf.Max(hi.Y, merged.Positions[v + c].Y), Mathf.Max(hi.Z, merged.Positions[v + c].Z));
            }

            Vector3 back = -merged.Normals[v] * 0.5f;
            int carried = (int)merged.Tags![v].X;
            for (float x = lo.X; x < Mathf.Max(hi.X, lo.X + 1); x++)
            for (float y = lo.Y; y < Mathf.Max(hi.Y, lo.Y + 1); y++)
            for (float z = lo.Z; z < Mathf.Max(hi.Z, lo.Z + 1); z++)
            {
                Vector3 cell = new Vector3(x, y, z) + new Vector3(0.5f, 0.5f, 0.5f) * (Vector3.One - merged.Normals[v].Abs()) + back;
                int t = Tag(Mathf.FloorToInt(cell.X), Mathf.FloorToInt(cell.Y), Mathf.FloorToInt(cell.Z));
                Expect(t == carried, $"face at {lo}..{hi} carries {carried}, a cell under it is {t}");
            }
        }
    }

    private static void CacheMergesByPart()
    {
        // Both parts have runs of one colour, so both could merge.
        string path = Fixture("extensions");
        CubRt.CuboidyModel model = CuboidyPackageReader.LoadModel(path).Value;
        int Vertices(string part) => CuboidyMeshBuilder.Stage(model.BuildMesh(part)).Positions.Length;
        try
        {
            CuboidyModelCache.Forget(path);
            CuboidyModelCache.MergeFaces = (_, _, part) => part == "base";
            CuboidyModelCache.Entry entry = CuboidyModelCache.Get(path) ?? throw new Exception("not loaded");
            int Built(string part)
            {
                ArrayMesh mesh = entry.Meshes[part];
                int n = 0;
                for (int s = 0; s < mesh.GetSurfaceCount(); s++)
                    n = Math.Max(n, ((Vector3[])mesh.SurfaceGetArrays(s)[(int)Mesh.ArrayType.Vertex]).Length);
                return n;
            }

            Expect(Built("base") < Vertices("base"), $"base {Vertices("base")} -> {Built("base")}");
            Expect(Built("lid") == Vertices("lid"), "lid was merged");
        }
        finally
        {
            CuboidyModelCache.MergeFaces = null;
            CuboidyModelCache.Forget(path);
        }
    }

    private void RestVisibility()
    {
        CuboidyModelInstance3D node = Instance(Fixture("rest-visibility"));
        try
        {
            Expect(!node.Parts["eye_closed"].Visible && node.Parts["eye_open"].Visible, "rest");
            node.Playing = false;
            node.Clip = "nod";
            node.Time = 0.5;
            Expect(!node.Parts["eye_closed"].Visible, "nod, which never keys it");
            node.Clip = "blink";
            node.Time = 0.5;
            Expect(!node.Parts["eye_closed"].Visible, "blink before its key");
            node.Time = 1.85;
            Expect(node.Parts["eye_closed"].Visible && !node.Parts["eye_open"].Visible, "blink at 1.85");
        }
        finally
        {
            node.QueueFree();
        }
    }

    // SPEC §8, through FileAccess: the fixture's model names `../shared/`
    // five ways, and the reader opens none of it unless asked to.
    private static void ReferenceScope()
    {
        string model = $"{Repo}/fixtures/references/outside-package/model".SimplifyPath();

        Cub.Result<Cub.CuboidyPackage> inside = CuboidyPackageReader.LoadDirectory(model);
        Expect(inside.Ok, "default load");
        Expect(inside.Value.Project.Diagnostics.Count == 3, $"default: {inside.Value.Project.Diagnostics.Count} diagnostics");
        foreach (Cub.ProjectDiagnostic d in inside.Value.Project.Diagnostics)
        {
            Expect(d.Diag.Message.StartsWith($"not read: {d.File} — it is outside the package folder", StringComparison.Ordinal),
                d.Diag.Message);
        }

        Expect(!inside.Value.Files.Keys.Any(k => k.StartsWith("..", StringComparison.Ordinal)), "default read outside");

        Cub.Result<Cub.CuboidyPackage> any = CuboidyPackageReader.LoadDirectory(model, Cub.ReferenceScope.Any);
        Expect(any.Ok && any.Value.Project.Resolved, "any: not resolved");

        // A one-file model under a name of its own, as a player's import is
        // filed: with `None` it can name nothing beside it.
        Cub.Result<Cub.CuboidyPackage> alone =
            CuboidyPackageReader.LoadDirectory($"{model}/cuboidy.json", Cub.ReferenceScope.None);
        Expect(alone.Ok && alone.Value.Files.Count == 0, "none: read a file beside the manifest");
    }

    private void ScaleZero()
    {
        CuboidyModelInstance3D node = Instance(Fixture("rest-visibility"));
        try
        {
            node.Playing = false;
            node.Clip = "pop";
            node.Time = 0;
            Expect(node.Parts["flower"].Transform.Basis.Scale.Length() < 1e-6f, "flower not collapsed");
            node.Time = 0.75;
            Expect(node.Parts["flower"].Transform.Basis.Scale.Length() > 0.5f, "flower not grown back");
        }
        finally
        {
            node.QueueFree();
        }
    }

    // §6.5: a negative factor reaches the part's node as a negative
    // determinant, which is what turns Godot's own face culling round, so a
    // mirrored part draws its outward faces with nothing done by the addon.
    private void Mirror()
    {
        CuboidyModelInstance3D node = Instance(Fixture("mirror"));
        try
        {
            node.Playing = false;
            node.Clip = "flip";
            node.Time = 0;
            Expect(node.Parts["cloth"].Transform.Basis.Determinant() > 0, "unmirrored at 0");
            node.Time = 0.5;
            Expect(node.Parts["cloth"].Transform.Basis.Determinant() < 0, "mirrored at 0.5");
            node.Clip = "turn";
            node.Time = 0;
            // Two axes negated: a half turn, not a mirror.
            Expect(node.Parts["cloth"].Transform.Basis.Determinant() > 0, "turn keeps handedness");
        }
        finally
        {
            node.QueueFree();
        }
    }

    private static void CacheReferences()
    {
        string model = $"{Repo}/fixtures/references/outside-package/model".SimplifyPath();
        CuboidyModelCache.Forget(model);
        try
        {
            CuboidyModelCache.References = path => path == model ? Cub.ReferenceScope.None : Cub.ReferenceScope.Package;
            CuboidyModelCache.Entry entry = CuboidyModelCache.Get(model) ?? throw new Exception("not loaded");
            Expect(entry.Model.Project.Diagnostics.Any(d => d.File == "parts/body.json"
                    && d.Diag.Message.Contains("allows no files but the manifest", StringComparison.Ordinal)),
                "None not applied: parts/body.json was read");
        }
        finally
        {
            CuboidyModelCache.References = null;
            CuboidyModelCache.Forget(model);
        }
    }

    // A CellTags that throws stands for any consumer code that fails on one
    // package. Before, the faulted read stayed in `Pending` (or was redone by
    // `Get`), and every later draw threw it again.
    private static void CacheFaulted()
    {
        string path = Fixture("extensions");
        int calls = 0;
        CuboidyModelCache.Forget(path);
        try
        {
            CuboidyModelCache.CellTags = (_, _, _) =>
            {
                calls++;
                throw new InvalidOperationException("tags failed");
            };

            // Ahead, on a worker.
            CuboidyModelCache.Ticket ticket = CuboidyModelCache.Prepare(path) ?? throw new Exception("nothing to prepare");
            Expect(CuboidyModelCache.Finish(ticket, double.PositiveInfinity), "not finished");
            Expect(ticket.Done && ticket.Threw && !ticket.Loaded, $"done {ticket.Done}, threw {ticket.Threw}, loaded {ticket.Loaded}");
            Expect(CuboidyModelCache.Get(path) == null && CuboidyModelCache.Get(path) == null, "drew a package that threw");
            Expect(CuboidyModelCache.Prepare(path) == null, "prepared again");
            Expect(calls == 1, $"read {calls} times");

            // On the drawing frame.
            CuboidyModelCache.Forget(path);
            Expect(CuboidyModelCache.Get(path) == null && CuboidyModelCache.Get(path) == null, "drew a package that threw");
            Expect(calls == 2, $"read {calls} times");

            // Forget lets it be tried again, and it loads once nothing throws.
            CuboidyModelCache.CellTags = null;
            CuboidyModelCache.Forget(path);
            Expect(CuboidyModelCache.Get(path) != null, "not loaded after Forget");
        }
        finally
        {
            CuboidyModelCache.CellTags = null;
            CuboidyModelCache.Forget(path);
        }
    }

    private static void CachePrepares()
    {
        string path = Fixture("extensions");
        CuboidyModelCache.Forget(path);
        CuboidyModelCache.Ticket? ticket = CuboidyModelCache.Prepare(path);
        Expect(ticket != null, "nothing to prepare");
        Expect(CuboidyModelCache.Finish(ticket!, double.PositiveInfinity), "not finished");
        Expect(ticket!.Loaded && ticket.Parts == 2, $"loaded {ticket.Loaded}, {ticket.Parts} parts");
        CuboidyModelCache.Entry? entry = CuboidyModelCache.Get(path);
        Expect(entry != null && ReferenceEquals(entry, CuboidyModelCache.Get(path)), "not cached");
        CuboidyModelCache.Forget(path);
    }
}
