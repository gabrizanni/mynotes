"""MyNotes: application code independent of each user's private workspace."""

from .workspace import WORKSPACE_SCHEMA_VERSION, Workspace

__all__ = ["WORKSPACE_SCHEMA_VERSION", "Workspace"]

__version__ = "0.5.1"
