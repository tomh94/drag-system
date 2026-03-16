import asyncio
import logging

from fastapi import WebSocket
from fastapi.websockets import WebSocketDisconnect

from sensors.manager import SensorManager

log = logging.getLogger(__name__)


class WebSocketManager:
    def __init__(self, sensor_manager: SensorManager) -> None:
        self._sensor_manager = sensor_manager

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        q = self._sensor_manager.subscribe()
        try:
            await self._pump(ws, q)
        finally:
            self._sensor_manager.unsubscribe(q)

    async def _pump(self, ws: WebSocket, q: asyncio.Queue) -> None:
        log.info("WS pump spuštěn")
        count = 0
        while True:
            reading = await q.get()
            count += 1
            if count == 1:
                log.info("WS pump: první čtení dorazilo (%d mm)", reading.distance_mm)
            try:
                await ws.send_json(reading.to_dict())
            except (WebSocketDisconnect, RuntimeError) as e:
                log.info("WS pump ukončen: %s", e)
                break
