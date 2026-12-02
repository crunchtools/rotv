"""Configuration for image-server from environment variables."""

from __future__ import annotations

import os
from pathlib import Path

_config: Config | None = None

DEFAULT_EMBEDDING_MODEL = "BAAI/bge-small-en-v1.5"
DEFAULT_THUMBNAIL_SIZE = 250
DEFAULT_VISION_TIMEOUT = 120

THUMBNAIL_SIZES = {
    "small": 100,
    "medium": 600,
    "large": 1200,
}

DEFAULT_VISION_PROMPT = (
    "Describe this image concisely for search indexing. Include: what you see, "
    "any identifiable location, season or time of day, and any readable text or signs. "
    "Focus on the main subject and setting."
)

BIND_ALL = "0.0.0.0"

VISION_MODEL_DEFAULTS = {
    "gemini": "gemini-2.5-flash",
}


class Config:
    """Image server configuration from environment variables."""

    def __init__(self) -> None:
        self.pg_host: str = os.environ.get("PGHOST", "localhost")
        self.pg_port: int = int(os.environ.get("PGPORT", "5432"))
        self.pg_database: str = os.environ.get("PGDATABASE", "imageserver")
        self.pg_user: str = os.environ.get("PGUSER", "imageserver")
        self.pg_password: str = os.environ.get("PGPASSWORD", "")

        self.vision_backend: str = os.environ.get("VISION_BACKEND", "none").lower()
        self.vision_model: str = os.environ.get(
            "VISION_MODEL", VISION_MODEL_DEFAULTS.get(self.vision_backend, "")
        )
        self.vision_prompt: str = os.environ.get("VISION_PROMPT", DEFAULT_VISION_PROMPT)
        self.vision_timeout: int = int(
            os.environ.get("VISION_TIMEOUT", str(DEFAULT_VISION_TIMEOUT))
        )

        self.embedding_model: str = os.environ.get("EMBEDDING_MODEL", DEFAULT_EMBEDDING_MODEL)
        self.embedding_cache_dir: str | None = os.environ.get("EMBEDDING_CACHE_DIR")

        self.media_path: str = os.environ.get("MEDIA_PATH", "/data/media")
        self.thumbnail_size: int = int(
            os.environ.get("THUMBNAIL_SIZE", str(DEFAULT_THUMBNAIL_SIZE))
        )

        self.host: str = os.environ.get("HOST", BIND_ALL)
        self.port: int = int(os.environ.get("PORT", "8000"))

    @property
    def dsn(self) -> str:
        """PostgreSQL connection string."""
        dsn = (
            f"host={self.pg_host} port={self.pg_port} dbname={self.pg_database} user={self.pg_user}"
        )
        # The bundled Postgres takes passwords only; imageserver-db-init hands the app its own.
        if self.pg_password:
            dsn += f" password={self.pg_password}"
        return dsn

    def ensure_media_dirs(self) -> None:
        """Create media directories if they don't exist."""
        base = Path(self.media_path)
        for subdir in ("originals", "thumbnails", "videos", "theme-videos"):
            (base / subdir).mkdir(parents=True, exist_ok=True)
        for size_name in THUMBNAIL_SIZES:
            (base / "thumbnails" / size_name).mkdir(parents=True, exist_ok=True)


def get_config() -> Config:
    """Get or create the singleton configuration."""
    global _config
    if _config is None:
        _config = Config()
    return _config


def reset_config() -> None:
    """Reset the cached config (for testing)."""
    global _config
    _config = None
