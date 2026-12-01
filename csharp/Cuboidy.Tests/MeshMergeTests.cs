using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using Cuboidy.Runtime;
using NUnit.Framework;

namespace Cuboidy.Tests;

// MergeFaces is a renderer's step: fewer quads, the SAME surface (SPEC §7.4).
// The test that carries it cuts every merged quad back into unit faces and
// asks for exactly what BuildMesh emitted, over every package parity reads.
[TestFixture]
public class MeshMergeTests
{
    private static List<string> UnitFaces(MeshData mesh)
    {
        var out_ = new List<string>();
        foreach (MeshGroup g in mesh.Groups)
        {
            for (int i = g.Start; i < g.Start + g.Count; i += 6)
            {
                int v = mesh.Indices[i];
                float[] n = { mesh.Normals[v * 3], mesh.Normals[v * 3 + 1], mesh.Normals[v * 3 + 2] };
                int axis = Array.FindIndex(n, x => x != 0);
                int[] other = Enumerable.Range(0, 3).Where(a => a != axis).ToArray();
                float Lo(int a) => Enumerable.Range(0, 4).Min(c => mesh.Positions[(v + c) * 3 + a]);
                float Hi(int a) => Enumerable.Range(0, 4).Max(c => mesh.Positions[(v + c) * 3 + a]);
                string colour = string.Join(",", Enumerable.Range(0, 3)
                    .Select(a => mesh.Colors[v * 3 + a].ToString("F6", CultureInfo.InvariantCulture)));
                for (int u = (int)Lo(other[0]); u < (int)Hi(other[0]); u++)
                {
                    for (int w = (int)Lo(other[1]); w < (int)Hi(other[1]); w++)
                    {
                        out_.Add(FormattableString.Invariant(
                            $"{n[0]},{n[1]},{n[2]}@{mesh.Positions[v * 3 + axis]}:{u},{w} {colour} a{mesh.Alphas[v]} m{g.Material}"));
                    }
                }
            }
        }

        out_.Sort(StringComparer.Ordinal);
        return out_;
    }

    private static bool WindingHolds(MeshData mesh)
    {
        for (int q = 0; q < mesh.Indices.Length; q += 6)
        {
            int v = mesh.Indices[q];
            float P(int c, int a) => mesh.Positions[(v + c) * 3 + a];
            float e1x = P(1, 0) - P(0, 0), e1y = P(1, 1) - P(0, 1), e1z = P(1, 2) - P(0, 2);
            float e2x = P(2, 0) - P(0, 0), e2y = P(2, 1) - P(0, 1), e2z = P(2, 2) - P(0, 2);
            float cx = e1y * e2z - e1z * e2y, cy = e1z * e2x - e1x * e2z, cz = e1x * e2y - e1y * e2x;
            if (cx * mesh.Normals[v * 3] + cy * mesh.Normals[v * 3 + 1] + cz * mesh.Normals[v * 3 + 2] <= 0)
            {
                return false;
            }
        }

        return true;
    }

    [Test]
    public void TheMergedMeshCoversExactlyTheFacesBuildMeshEmitted()
    {
        int before = 0, after = 0;
        foreach ((string label, string dir) in TestPaths.ParityPackages())
        {
            CuboidyPackage pkg = PackageLoader.LoadDirectory(dir).Value;
            foreach (KeyValuePair<string, ResolvedPart> part in pkg.Project.Parts)
            {
                MeshData mesh = Mesh.BuildMesh(part.Value.Part, part.Value.Palette);
                MeshData merged = MeshMerge.MergeFaces(mesh);
                Assert.That(UnitFaces(merged), Is.EqualTo(UnitFaces(mesh)), $"{label} {part.Key}");
                Assert.That(WindingHolds(merged), Is.True, $"{label} {part.Key} winding");
                Assert.That(merged.Materials, Is.SameAs(mesh.Materials));
                Assert.That(merged.Groups.Select(g => g.Material), Is.EqualTo(mesh.Groups.Select(g => g.Material)));
                int opaque = merged.Groups.Where(g => !merged.Materials[g.Material].Translucent).Sum(g => g.Count);
                Assert.That(merged.OpaqueIndexCount, Is.EqualTo(opaque));
                before += mesh.Indices.Length / 6;
                after += merged.Indices.Length / 6;
            }
        }

        Assert.That(after, Is.LessThan(before * 0.3), $"{before} -> {after}");
    }

    private static readonly PaletteEntry[] Palette =
    {
        new(new Color(255, 0, 0, 255), PaletteCodec.Matte),
        new(new Color(0, 0, 255, 255), PaletteCodec.Matte),
        new(new Color(0, 255, 0, 128), PaletteCodec.Matte),
    };

    private static Part Row(params int[] cells) => new(
        "row", new Size(cells.Length, 1, 1), new Pivot(new Vec3(0, 0, 0), null), Array.Empty<Socket>(),
        new[] { new[] { cells } });

    private static int Quads(MeshData m) => m.Indices.Length / 6;

    [Test]
    public void ColoursAndTagsAreKeptApartAndTranslucentFacesAreLeftAlone()
    {
        Assert.That(Quads(MeshMerge.MergeFaces(Mesh.BuildMesh(Row(0, 0, 0, 0), Palette))), Is.EqualTo(6));
        Assert.That(Quads(MeshMerge.MergeFaces(Mesh.BuildMesh(Row(0, 0, 1, 1), Palette))), Is.EqualTo(10));

        var asked = new SortedSet<string>(StringComparer.Ordinal);
        MeshData tagged = MeshMerge.MergeFaces(Mesh.BuildMesh(Row(0, 0, 0, 0), Palette), (x, y, z) =>
        {
            asked.Add($"{x},{y},{z}");
            return x < 2 ? 1 : 2;
        });
        Assert.That(Quads(tagged), Is.EqualTo(10));
        Assert.That(asked, Is.EqualTo(new[] { "0,0,0", "1,0,0", "2,0,0", "3,0,0" }));

        MeshData glass = Mesh.BuildMesh(Row(2, 2, 2, 2), Palette);
        Assert.That(Quads(MeshMerge.MergeFaces(glass)), Is.EqualTo(Quads(glass)));
    }
}
