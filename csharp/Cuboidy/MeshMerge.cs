// Port of ts/packages/core/src/mesh-merge.ts.
//
// Greedy meshing, as an OPTIONAL step a renderer applies to `BuildMesh`'s
// output. `BuildMesh` is unchanged: one quad per exposed voxel side, the
// unit-face form the parity data, a face budget and anything else that counts
// or compares faces reads. SPEC §7.4 compares meshes by the SURFACE they
// cover, so a merged mesh is the same mesh with fewer quads, and this port
// need not merge exactly as the reference does — only cover the same cells.
//
// Merged: OPAQUE faces in one plane, facing one way, of one colour, alpha and
// material, and — when `tagOf` is given — of one cell tag. Translucent faces
// pass through one per side, since §7.4 sorts them back to front per face.
//
// A consumer that reads something per CELL off the faces (a recolour tag, a
// face drawing, a part that shatters voxel by voxel) either passes `tagOf`,
// which keeps cells of different tags apart, or does not merge that part.

using System;
using System.Collections.Generic;

namespace Cuboidy.Runtime;

public static class MeshMerge
{
    // A part is at most 1024 voxels on a side (§7.6): a face's lower corner is
    // 0..1024 on each in-plane axis and packs into one int exactly.
    private const int Span = 2048;

    private readonly record struct SetKey(
        int Axis, float Side, float Plane, float R, float G, float B, float Alpha, int Tag);

    private sealed class FaceSet
    {
        public int Axis;
        public int U;
        public int W;
        public float Plane;
        public float Nx;
        public float Ny;
        public float Nz;
        public float R;
        public float G;
        public float B;
        public float Alpha;
        public readonly HashSet<int> Cells = new();
        public readonly List<int> Order = new();
    }

    // `tagOf(x, y, z)` gives a number per CELL of the part's grid; faces merge
    // only within cells of one number. A face's cell is the voxel half a voxel
    // behind its middle.
    public static MeshData MergeFaces(MeshData mesh, Func<int, int, int, int>? tagOf = null)
    {
        if (mesh is null) throw new ArgumentNullException(nameof(mesh));

        var positions = new List<float>(mesh.Positions.Length / 3);
        var normals = new List<float>(mesh.Normals.Length / 3);
        var colors = new List<float>(mesh.Colors.Length / 3);
        var alphas = new List<float>(mesh.Alphas.Length / 3);
        var indices = new List<int>(mesh.Indices.Length / 3);
        var groups = new List<MeshGroup>(mesh.Groups.Count);
        int opaqueIndexCount = 0;
        int vertCount = 0;

        void Emit(ReadOnlySpan<float> corners, float nx, float ny, float nz, float r, float g, float b, float a)
        {
            for (int c = 0; c < 4; c++)
            {
                positions.Add(corners[c * 3]);
                positions.Add(corners[c * 3 + 1]);
                positions.Add(corners[c * 3 + 2]);
                normals.Add(nx);
                normals.Add(ny);
                normals.Add(nz);
                colors.Add(r);
                colors.Add(g);
                colors.Add(b);
                alphas.Add(a);
            }

            indices.Add(vertCount);
            indices.Add(vertCount + 1);
            indices.Add(vertCount + 2);
            indices.Add(vertCount);
            indices.Add(vertCount + 2);
            indices.Add(vertCount + 3);
            vertCount += 4;
        }

        Span<float> corners = stackalloc float[12];
        foreach (MeshGroup group in mesh.Groups)
        {
            int start = indices.Count;
            bool translucent = mesh.Materials[group.Material].Translucent;

            if (translucent)
            {
                for (int i = group.Start; i < group.Start + group.Count; i += 6)
                {
                    int v = mesh.Indices[i];
                    for (int k = 0; k < 12; k++) corners[k] = mesh.Positions[v * 3 + k];
                    Emit(corners, mesh.Normals[v * 3], mesh.Normals[v * 3 + 1], mesh.Normals[v * 3 + 2],
                        mesh.Colors[v * 3], mesh.Colors[v * 3 + 1], mesh.Colors[v * 3 + 2], mesh.Alphas[v]);
                }
            }
            else
            {
                // Insertion-ordered, so the output is the same on every run.
                var sets = new Dictionary<SetKey, FaceSet>();
                var setOrder = new List<FaceSet>();
                for (int i = group.Start; i < group.Start + group.Count; i += 6)
                {
                    int v = mesh.Indices[i];
                    float nx = mesh.Normals[v * 3], ny = mesh.Normals[v * 3 + 1], nz = mesh.Normals[v * 3 + 2];
                    int axis = DominantAxis(nx, ny, nz);
                    (int u, int w) = OtherAxes(axis);
                    float side = axis == 0 ? nx : axis == 1 ? ny : nz;
                    float plane = mesh.Positions[v * 3 + axis];
                    int tag = 0;
                    if (tagOf != null)
                    {
                        (int cx, int cy, int cz) = CellOf(mesh, v, nx, ny, nz);
                        tag = tagOf(cx, cy, cz);
                    }

                    var key = new SetKey(axis, side, plane,
                        mesh.Colors[v * 3], mesh.Colors[v * 3 + 1], mesh.Colors[v * 3 + 2], mesh.Alphas[v], tag);
                    if (!sets.TryGetValue(key, out FaceSet? set))
                    {
                        set = new FaceSet
                        {
                            Axis = axis, U = u, W = w, Plane = plane, Nx = nx, Ny = ny, Nz = nz,
                            R = key.R, G = key.G, B = key.B, Alpha = key.Alpha,
                        };
                        sets[key] = set;
                        setOrder.Add(set);
                    }

                    int cu = (int)MinOf(mesh, v, u), cw = (int)MinOf(mesh, v, w);
                    int cell = cu * Span + cw;
                    if (set.Cells.Add(cell)) set.Order.Add(cell);
                }

                foreach (FaceSet set in setOrder)
                {
                    foreach ((int u0, int w0, int du, int dw) in Greedy(set))
                    {
                        RectCorners(set, u0, w0, du, dw, corners);
                        Emit(corners, set.Nx, set.Ny, set.Nz, set.R, set.G, set.B, set.Alpha);
                    }
                }
            }

            groups.Add(new MeshGroup(start, indices.Count - start, group.Material));
            if (!translucent) opaqueIndexCount = indices.Count;
        }

        return new MeshData(
            positions.ToArray(), normals.ToArray(), colors.ToArray(), alphas.ToArray(), indices.ToArray(),
            vertCount > 65535, opaqueIndexCount, mesh.Materials, groups);
    }

    private static int DominantAxis(float nx, float ny, float nz)
    {
        float ax = Math.Abs(nx), ay = Math.Abs(ny), az = Math.Abs(nz);
        return ax >= ay && ax >= az ? 0 : ay >= az ? 1 : 2;
    }

    private static (int U, int W) OtherAxes(int axis) => axis switch
    {
        0 => (1, 2),
        1 => (0, 2),
        _ => (0, 1),
    };

    private static float MinOf(MeshData mesh, int v, int axis)
    {
        float m = mesh.Positions[v * 3 + axis];
        for (int c = 1; c < 4; c++) m = Math.Min(m, mesh.Positions[(v + c) * 3 + axis]);
        return m;
    }

    private static (int X, int Y, int Z) CellOf(MeshData mesh, int v, float nx, float ny, float nz)
    {
        float sx = 0, sy = 0, sz = 0;
        for (int c = 0; c < 4; c++)
        {
            sx += mesh.Positions[(v + c) * 3];
            sy += mesh.Positions[(v + c) * 3 + 1];
            sz += mesh.Positions[(v + c) * 3 + 2];
        }

        return ((int)Math.Floor(sx / 4 - nx * 0.5f), (int)Math.Floor(sy / 4 - ny * 0.5f), (int)Math.Floor(sz / 4 - nz * 0.5f));
    }

    // The lowest row first, each rectangle as wide as the row runs and then as
    // tall as every cell under it allows.
    private static IEnumerable<(int U, int W, int Du, int Dw)> Greedy(FaceSet set)
    {
        var left = new HashSet<int>(set.Cells);
        var order = new List<int>(set.Order);
        order.Sort((a, b) =>
        {
            int dw = (a % Span).CompareTo(b % Span);
            return dw != 0 ? dw : a.CompareTo(b);
        });
        foreach (int key in order)
        {
            if (!left.Contains(key)) continue;
            int u = key / Span, w = key % Span;
            int du = 1;
            while (left.Contains((u + du) * Span + w)) du++;
            int dw = 1;
            for (;;)
            {
                bool row = true;
                for (int i = 0; i < du; i++)
                {
                    if (!left.Contains((u + i) * Span + w + dw))
                    {
                        row = false;
                        break;
                    }
                }

                if (!row) break;
                dw++;
            }

            for (int i = 0; i < du; i++)
            {
                for (int j = 0; j < dw; j++) left.Remove((u + i) * Span + w + j);
            }

            yield return (u, w, du, dw);
        }
    }

    // Counter-clockwise seen from the side the normal points to (§7.4).
    private static void RectCorners(FaceSet set, int u, int w, int du, int dw, Span<float> into)
    {
        Span<float> ring = stackalloc float[12];
        Put(ring, 0, set, u, w);
        Put(ring, 1, set, u + du, w);
        Put(ring, 2, set, u + du, w + dw);
        Put(ring, 3, set, u, w + dw);
        float ax = ring[3] - ring[0], ay = ring[4] - ring[1], az = ring[5] - ring[2];
        float bx = ring[6] - ring[0], by = ring[7] - ring[1], bz = ring[8] - ring[2];
        float cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
        bool facing = cx * set.Nx + cy * set.Ny + cz * set.Nz > 0;
        int[] corner = facing ? Forward : Reverse;
        for (int c = 0; c < 4; c++)
        {
            into[c * 3] = ring[corner[c] * 3];
            into[c * 3 + 1] = ring[corner[c] * 3 + 1];
            into[c * 3 + 2] = ring[corner[c] * 3 + 2];
        }
    }

    private static readonly int[] Forward = { 0, 1, 2, 3 };
    private static readonly int[] Reverse = { 0, 3, 2, 1 };

    private static void Put(Span<float> ring, int corner, FaceSet set, int u, int w)
    {
        ring[corner * 3 + set.Axis] = set.Plane;
        ring[corner * 3 + set.U] = u;
        ring[corner * 3 + set.W] = w;
    }
}
