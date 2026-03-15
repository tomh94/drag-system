from fastapi import APIRouter, Body, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, PlainTextResponse
from pydantic import BaseModel

from sensors.manager import SensorManager

# ── Captive portal — macOS/iOS zůstane připojený na hotspotu bez internetu ──
captive_router = APIRouter()

_APPLE_SUCCESS = "<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>"

@captive_router.get("/hotspot-detect.html", response_class=HTMLResponse)
@captive_router.get("/library/test/success.html", response_class=HTMLResponse)
async def apple_captive(_: Request):
    return HTMLResponse(_APPLE_SUCCESS)

@captive_router.get("/generate_204")  # Android
async def android_captive(_: Request):
    return PlainTextResponse("", status_code=204)

@captive_router.get("/ncsi.txt")  # Windows
async def windows_captive(_: Request):
    return PlainTextResponse("Microsoft NCSI")

router = APIRouter(prefix="/api")


def get_sensor_manager(request: Request) -> SensorManager:
    return request.app.state.sensor_manager


@router.get("/health")
async def health(manager: SensorManager = Depends(get_sensor_manager)):
    latest = manager.latest
    return {"status": "ok", "sensor_ok": latest.sensor_ok if latest else False}


@router.get("/distance")
async def distance(manager: SensorManager = Depends(get_sensor_manager)):
    latest = manager.latest
    if not latest:
        raise HTTPException(status_code=503, detail="Ještě není žádné měření")
    return latest.to_dict()


class CalibrateRequest(BaseModel):
    reference_mm: int | None = None


@router.post("/calibrate")
async def calibrate(
    body: CalibrateRequest = Body(default_factory=CalibrateRequest),
    manager: SensorManager = Depends(get_sensor_manager),
):
    try:
        ref = await manager.set_reference(body.reference_mm)
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    return {"reference_mm": ref, "status": "calibrated"}


@router.get("/calibrate")
async def get_calibrate(manager: SensorManager = Depends(get_sensor_manager)):
    ref = await manager.get_reference()
    return {"reference_mm": ref, "calibrated": ref is not None}
