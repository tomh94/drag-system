import asyncio
import logging
import math
import random
import time
from typing import Protocol, runtime_checkable

from config.settings import Settings

log = logging.getLogger(__name__)


@runtime_checkable
class DistanceSensorProtocol(Protocol):
    async def start(self) -> None: ...
    async def read_distance_mm(self) -> int: ...
    async def stop(self) -> None: ...

    @property
    def is_ok(self) -> bool: ...


# Zpětná kompatibilita — manager a ostatní kód importují LaserSensorProtocol
LaserSensorProtocol = DistanceSensorProtocol


class RealUltrasonicSensor:
    """HC-SR04 driver přes gpiozero.DistanceSensor."""

    def __init__(self, trig: int, echo: int) -> None:
        self._trig = trig
        self._echo = echo
        self._sensor = None
        self._ok = False
        self._last_distance: int = 0

    async def start(self) -> None:
        await asyncio.to_thread(self._init_blocking)

    def _init_blocking(self) -> None:
        try:
            from gpiozero import DistanceSensor
            self._sensor = DistanceSensor(echo=self._echo, trigger=self._trig, max_distance=4.0)
            self._ok = True
            log.info("HC-SR04 inicializován přes gpiozero (TRIG=%d, ECHO=%d)", self._trig, self._echo)
        except Exception as e:
            self._ok = False
            log.warning("HC-SR04 nelze inicializovat: %s", e)

    async def read_distance_mm(self) -> int:
        return await asyncio.to_thread(self._read_blocking)

    def _read_blocking(self) -> int:
        if not self._ok or self._sensor is None:
            return self._last_distance
        try:
            dist_mm = int(self._sensor.distance * 1000)
            if dist_mm < 20 or dist_mm >= 4000:
                return self._last_distance
            self._last_distance = dist_mm
            return dist_mm
        except Exception as e:
            log.warning("Chyba čtení HC-SR04: %s", e)
            self._ok = False
            return self._last_distance

    async def stop(self) -> None:
        def _stop():
            if self._sensor:
                try:
                    self._sensor.close()
                except Exception:
                    pass
        await asyncio.to_thread(_stop)
        self._ok = False

    @property
    def is_ok(self) -> bool:
        return self._ok


class MockLaserSensor:
    """Simulovaný senzor pro vývoj na Macu (MOCK_SENSOR=1)."""

    def __init__(self) -> None:
        self._start_time = time.monotonic()
        self._ok = True

    async def start(self) -> None:
        await asyncio.sleep(0.05)

    async def read_distance_mm(self) -> int:
        t = time.monotonic() - self._start_time
        base = 150 + 80 * math.sin(2 * math.pi * t / 20)
        return max(20, int(base + random.gauss(0, 2)))

    async def stop(self) -> None:
        self._ok = False

    @property
    def is_ok(self) -> bool:
        return self._ok


def create_laser_sensor(s: Settings) -> DistanceSensorProtocol:
    if s.mock_sensor:
        return MockLaserSensor()
    return RealUltrasonicSensor(s.trig_pin, s.echo_pin)
