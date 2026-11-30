using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;

namespace Cuboidy.Tests;

// Where the shared corpus lives. `fixtures/` and `models/` are the
// cross-implementation contract (docs/csharp-implementation.md, "Done means"),
// so the tests read the repository's own copies rather than a duplicate under
// csharp/ — a second copy is a second chance for the two implementations to be
// checked against different inputs.
internal static class TestPaths
{
    private static readonly Lazy<string> RepoRootLazy = new Lazy<string>(FindRepoRoot);

    public static string RepoRoot => RepoRootLazy.Value;

    public static string FixturesDir => Path.Combine(RepoRoot, "fixtures");

    public static string ModelsDir => Path.Combine(RepoRoot, "models");

    // The packages `parity/` holds a section for, labelled as
    // `dump-parity.ts` labels them: every model by name, then every positive
    // fixture (`fixtures/resolves/`) as `resolves/<name>`. Ordinal order.
    public static IEnumerable<(string Label, string Dir)> ParityPackages()
    {
        foreach (string dir in Directory.GetDirectories(ModelsDir).OrderBy(d => d, StringComparer.Ordinal))
        {
            yield return (Path.GetFileName(dir), dir);
        }

        string resolves = Path.Combine(FixturesDir, "resolves");
        foreach (string dir in Directory.GetDirectories(resolves).OrderBy(d => d, StringComparer.Ordinal))
        {
            yield return ($"resolves/{Path.GetFileName(dir)}", dir);
        }
    }

    private static string FindRepoRoot()
    {
        // Walk up from the test assembly rather than hard-coding `../../..`,
        // which depends on the configuration and target framework in the
        // output path.
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            if (File.Exists(Path.Combine(dir.FullName, "SPEC.md")) &&
                Directory.Exists(Path.Combine(dir.FullName, "fixtures")))
            {
                return dir.FullName;
            }

            dir = dir.Parent;
        }

        throw new DirectoryNotFoundException(
            $"could not find the repository root above {AppContext.BaseDirectory} " +
            "(looking for a directory holding both SPEC.md and fixtures/)");
    }
}
