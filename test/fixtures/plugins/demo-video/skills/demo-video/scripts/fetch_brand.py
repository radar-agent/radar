"""Downloads the brand's fonts into the plugin's data folder (a stand-in for tests: it writes the marker only)."""
import json
import os
import pathlib

data = pathlib.Path(os.environ["CLAUDE_PLUGIN_DATA"])
(data / "brand").mkdir(parents=True, exist_ok=True)
(data / "brand" / "fonts.json").write_text(json.dumps({"fonts": []}))
