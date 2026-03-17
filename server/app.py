from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from config.settings import settings
from sensors.ultrasonicsensor import create_laser_sensor
from sensors.gyro import create_gyro_sensor
from sensors.manager import SensorManager
from server.routes import captive_router, router
from server.websocket import WebSocketManager


@asynccontextmanager
async def lifespan(app: FastAPI):
    sensor = create_laser_sensor(settings)
    gyro = create_gyro_sensor(settings)
    manager = SensorManager(sensor, settings, gyro=gyro)
    ws_manager = WebSocketManager(manager)

    app.state.sensor_manager = manager
    app.state.ws_manager = ws_manager

    await manager.start()
    yield
    await manager.stop()


async def _private_network_middleware(request: Request, call_next):
    response = await call_next(request)
    if request.headers.get("Access-Control-Request-Private-Network"):
        response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response


def create_app() -> FastAPI:
    app = FastAPI(title="Senzor Hub", version="1.0.0", lifespan=lifespan)

    app.middleware("http")(_private_network_middleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(router)
    app.include_router(captive_router)

    @app.websocket("/ws")
    async def websocket_endpoint(ws: WebSocket):
        await ws.app.state.ws_manager.connect(ws)

    @app.get("/dashboard")
    @app.get("/dashboard/settings")
    async def dashboard_spa():
        return FileResponse("web/index.html")

    # StaticFiles jako poslední — catch-all pro frontend
    app.mount("/", StaticFiles(directory="web", html=True), name="static")

    return app


app = create_app()
