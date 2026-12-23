# Graphify for Premier OS

From the root of a Premier checkout, use Python 3.11.5–3.14 with pip/venv and Git.

```sh
python3 scripts/dev/graphify_local.py
```

On Windows run `py -3 scripts/dev/graphify_local.py`. To choose where maps are kept, pass
`--output-parent` with a directory outside the repository. The default is the
system temporary directory. The command prints the new directory and commit.
Open `graph.html` in your browser to search for a symbol or source file and
inspect its incoming and outgoing relationships. For example, search
`sendOrderToKitchen` and select the result under `services/kitchen.ts`. The view
opens directly from disk with the graph data embedded. `graph.json` remains
available for scripted queries, and `premier-source.json` records the source
SHA, Graphify version and file counts.

Each environment can regenerate a map by checking out the same commit and
running the command. The script installs the pinned Graphify and SQL extra in
a disposable virtual environment using the configured Python package index.
Installation needs registry access.
Extraction uses a reduced environment, `GRAPHIFY_BACKEND=none`, and a Python
socket audit hook. The input is selected committed code from HEAD, with file
and content filters for environment files, credentials, data dumps, and
operational or data-populating SQL. Local edits are outside the graph's scope.
Review the selected source before use on a repository with embedded production
data. Keep the generated map in the working environment.

Graphify maps source relationships. Read the RPC wrappers and versioned
Supabase migrations directly when tracing payment, printing or kitchen
behaviour. Generate a separate map per repository. See the
[official Graphify project](https://github.com/Graphify-Labs/graphify).
