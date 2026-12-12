"""Build a local Graphify map from the committed Premier source."""
import argparse
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import sys
import tarfile
import tempfile
import venv

VERSION = "0.9.125"
SOURCE_DIRS = {
    "src", "server", "supabase", "tests", "scripts", "branch-hub",
    "electron", "print-agent-v8", "print-agent-lite", "local-print-agent",
}
CODE_SUFFIXES = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".sql", ".cs", ".py"}
PRIVATE_COMPONENTS = {"data", "fixture", "fixtures", "dump", "dumps", "backup", "backups",
                      "secret", "secrets", "credential", "credentials"}
DATA_SQL = re.compile(r"demo|fixture|seed|handoff|purge|correction|backfill|legacy_data|sample", re.I)
SECRET_OR_DUMP = re.compile(
    rb"(?im)-----BEGIN [A-Z ]*PRIVATE KEY-----|"
    rb"(?:sb_secret_|sb_publishable_|sk_live_|sk-proj-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,}|"
    rb"https?://[^\s:/]+:[^\s/@]+@|^COPY\s+\S+[^\n]+FROM\s+stdin\s*;"
)
OFFLINE_GUARD = """import sys

def block_network(event, args):
    if event.startswith(('socket.connect', 'socket.getaddrinfo', 'socket.gethost', 'socket.sendto')):
        raise PermissionError('Graphify extraction is offline')

sys.addaudithook(block_network)
"""


def source_path(member):
    path = PurePosixPath(member.name)
    if (not member.isfile() or not path.parts or path.is_absolute()
            or path.parts[0] not in SOURCE_DIRS or path.suffix.lower() not in CODE_SUFFIXES
            or any(part.startswith(".") or part.lower() in PRIVATE_COMPONENTS
                   or chr(92) in part or ":" in part for part in path.parts)):
        return None
    if path.suffix.lower() == ".sql" and (
        path.parts[:2] != ("supabase", "migrations") or DATA_SQL.search(path.name)
    ):
        return None
    if path.parts[0] == "supabase" and path.parts[1:2] not in {("migrations",), ("functions",)}:
        return None
    return path


def stage_source(repo, revision, target):
    with subprocess.Popen(
        ["git", "-C", str(repo), "archive", revision], stdout=subprocess.PIPE
    ) as git:
        with tarfile.open(fileobj=git.stdout, mode="r|") as archive:
            counts = {"staged": 0, "excluded_by_content": 0}
            for member in archive:
                path = source_path(member)
                if path is None:
                    continue
                with archive.extractfile(member) as entry:
                    source = entry.read()
                if SECRET_OR_DUMP.search(source):
                    counts["excluded_by_content"] += 1
                    continue
                destination = target.joinpath(*path.parts)
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(source)
                counts["staged"] += 1
        if git.wait() != 0 or not counts["staged"]:
            raise RuntimeError("Could not stage committed Premier source")
    return counts


def render_browser_view(output, revision):
    graph = json.loads((output / "graph.json").read_text(encoding="utf-8"))
    nodes = [[node["id"], node["label"], node.get("source_file"), node.get("source_location")]
             for node in graph["nodes"]]
    ids = {node[0]: index for index, node in enumerate(nodes)}
    edges = [[ids[link["source"]], ids[link["target"]], link["relation"], link.get("confidence"),
              link.get("source_file"), link.get("source_location")]
             for link in graph["links"] if link["source"] in ids and link["target"] in ids]
    payload = json.dumps({"revision": revision, "nodes": nodes, "edges": edges},
                         ensure_ascii=True, separators=(",", ":"))
    # JSON inside a script element must not be able to close that element.
    payload = payload.replace("<", chr(92) + "u003c")
    template = Path(__file__).with_name("graphify_view.html").read_text(encoding="utf-8")
    (output / "graph.html").write_text(template.replace("GRAPHIFY_PAYLOAD", payload, 1), encoding="utf-8")


def run():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-parent", type=Path, default=Path(tempfile.gettempdir()))
    args = parser.parse_args()
    if not (3, 11, 5) <= sys.version_info[:3] < (3, 15):
        parser.error("Graphify requires Python 3.11.5 through 3.14")
    repo = Path(subprocess.check_output(
        ["git", "rev-parse", "--show-toplevel"], text=True
    ).strip()).resolve()
    output_parent = args.output_parent.resolve()
    existing_parent = next(p for p in (output_parent, *output_parent.parents) if p.is_dir())
    inside_checkout = subprocess.run(
        ["git", "-C", str(existing_parent), "rev-parse", "--show-toplevel"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False,
    ).returncode == 0
    if output_parent.is_relative_to(repo) or inside_checkout:
        parser.error("--output-parent must be outside the repository")
    revision = subprocess.check_output(
        ["git", "-C", str(repo), "rev-parse", "--verify", "HEAD"], text=True
    ).strip()
    output_parent.mkdir(parents=True, exist_ok=True)
    output = Path(tempfile.mkdtemp(prefix=f"premier-graphify-{revision[:12]}-", dir=output_parent))
    print(f"Analyzing {revision}\nOutput: {output}", flush=True)
    with tempfile.TemporaryDirectory(prefix="premier-graphify-input-", dir=output_parent) as staging:
        workspace = Path(staging)
        code = workspace / "code"
        code.mkdir()
        counts = stage_source(repo, revision, code)
        home = workspace / "home"
        home.mkdir()
        (home / "sitecustomize.py").write_text(OFFLINE_GUARD, encoding="utf-8")
        env = {key: os.environ[key] for key in ("PATH", "SYSTEMROOT", "WINDIR", "COMSPEC") if key in os.environ}
        env.update(HOME=str(home), USERPROFILE=str(home), TMPDIR=staging, TEMP=staging, TMP=staging,
                   PYTHONUTF8="1")
        env_dir = workspace / "venv"
        venv.EnvBuilder(with_pip=True).create(env_dir)
        bin_dir = env_dir / ("Scripts" if os.name == "nt" else "bin")
        python = bin_dir / ("python.exe" if os.name == "nt" else "python")
        package = f"graphifyy[sql]=={VERSION}"
        subprocess.run([str(python), "-m", "pip", "install", "--disable-pip-version-check",
                        package], cwd=workspace, check=True)
        env.update(PYTHONPATH=str(home), GRAPHIFY_BACKEND="none", GRAPHIFY_OUT=str(output))
        executable = bin_dir / ("graphify.exe" if os.name == "nt" else "graphify")
        subprocess.run([str(executable), "extract", ".", "--code-only"], cwd=code, env=env, check=True)
        if not (output / "graph.json").is_file():
            raise RuntimeError("Graphify did not write graph.json")
        render_browser_view(output, revision)
        print(f"Open: {output / 'graph.html'}", flush=True)
        manifest = {"revision": revision, "graphify_version": VERSION, "backend": "none",
                    "code_only": True, **counts}
        (output / "premier-source.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    try:
        run()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"Graphify: {error}", file=sys.stderr)
        sys.exit(1)
