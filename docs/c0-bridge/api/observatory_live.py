"""Opt-in, same-origin Observatory client for the existing Mini API."""

import os
from pathlib import Path

from fastapi import FastAPI
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles

DIST = Path(__file__).resolve().parents[1] / "web" / "observatory" / "dist"
CONTROL_MODE = '<meta name="observatory-mode" content="control">'
HEADERS = {
    "Cache-Control": "no-store",
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self'; "
        "img-src 'self' data:; connect-src 'self'; object-src 'none'; "
        "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    ),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
}


def install_observatory(app: FastAPI) -> None:
    """Mount only built assets. Never start the lab or change existing API permissions."""
    if os.getenv("MINI_OBSERVATORY_ENABLED") != "1":
        return

    index = DIST / "index.html"
    assets = DIST / "assets"
    try:
        template = index.read_text(encoding="utf-8")
    except (OSError, UnicodeError):
        template = ""
    ready = "</head>" in template and assets.is_dir()
    template = template.replace("Observatory · 调度实验室", "Observatory · 控制面")
    icon = DIST / "mark.svg"
    if ready and icon.is_file():

        @app.get("/observatory/mark.svg", include_in_schema=False)
        async def observatory_icon() -> FileResponse:
            return FileResponse(icon, media_type="image/svg+xml", headers=HEADERS)

    @app.get("/observatory/", include_in_schema=False)
    async def observatory_index() -> HTMLResponse:
        if not ready:
            return HTMLResponse(
                "Observatory build missing. Build web/observatory and restart the API.",
                status_code=503,
                headers=HEADERS,
            )
        return HTMLResponse(
            template.replace("</head>", CONTROL_MODE + "</head>", 1), headers=HEADERS
        )

    if ready:
        app.mount(
            "/observatory/assets",
            StaticFiles(directory=assets),
            name="observatory-assets",
        )
