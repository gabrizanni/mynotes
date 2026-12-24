"""One recording of the course "Rhetoric" in the collection of the default workspace, as a student would find it there. Prints the code of the course."""
import shutil
import sys
from pathlib import Path

from mynotes import transcription_queue as queue
from mynotes.capture_courses import add_course
from mynotes.recording_library import set_folder
from mynotes.workspace import Workspace

audio, collection = Path(sys.argv[1]), Path(sys.argv[2])
workspace = Workspace.from_value(None)
workspace.initialize()
code = add_course(workspace, "Rhetoric")["course"]["code"]
settings = workspace.configuration_store().load()
settings["ingestion"]["stable_seconds"] = 0
next(item for item in settings["courses"] if item["code"] == code)["transcription"]["language"] = "en"
workspace.configuration_store().save(settings)
collection.mkdir(parents=True, exist_ok=True)
set_folder(workspace, collection)
shutil.copy2(audio, collection / f"{code}-L01{audio.suffix}")
if not [item for item in queue.library(workspace) if Path(item["path"]).parent == collection]:
    raise SystemExit("the library does not find the recording")
print(code)
