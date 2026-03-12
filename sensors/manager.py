import asyncio
import json
import logging
import math
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import NamedTuple

from config.settings import Settings
from sensors.ultrasonicsensor import LaserSensorProtocol
from sensors.gyro import GyroSensorProtocol

log = logging.getLogger(__name__)


class _GyroSnapshot(NamedTuple):
    pitch_deg: float | None
    roll_deg: float | None
    accel_mag: float | None
    ok: bool

_GYRO_EMPTY = _GyroSnapshot(None, None, None, False)


@dataclass
class SensorReading:
    ts: float
    distance_mm: int
    depth_mm: int
    reference_mm: int | None
    calibrated: bool
    sensor_ok: bool
    pitch_deg: float | None = None
    roll_deg: float | None = None
    accel_mag: float | None = None
    gyro_ok: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


class SensorManager:
    def __init__(
        self,
        sensor: LaserSensorProtocol,
        settings: Settings,
        gyro: GyroSensorProtocol | None = None,
    ) -> None:
        self._sensor = sensor
        self._gyro = gyro
        self._settings = settings
        self._reference_mm: int | None = None
        self._latest: SensorReading | None = None
        self._subscribers: list[asyncio.Queue[SensorReading]] = []
        self._lock = asyncio.Lock()
        self._task: asyncio.Task | None = None
        self._gyro_task: asyncio.Task | None = None
        self._gyro_snapshot: _GyroSnapshot = _GYRO_EMPTY

    # --- subscriptions ---

    def subscribe(self) -> asyncio.Queue[SensorReading]:
        q: asyncio.Queue[SensorReading] = asyncio.Queue(maxsize=1)
        self._subscribers.append(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[SensorReading]) -> None:
        try:
            self._subscribers.remove(q)
        except ValueError:
            pass

    # --- calibration ---

    async def set_reference(self, reference_mm: int | None = None) -> int:
        async with self._lock:
            if reference_mm is None:
                if self._latest is None:
                    raise RuntimeError("Ještě není žádné měření")
                reference_mm = self._latest.distance_mm
            self._reference_mm = reference_mm
        await self._persist_calibration(reference_mm)
        return reference_mm

    async def get_reference(self) -> int | None:
        return self._reference_mm

    async def load_calibration(self) -> None:
        try:
            data = json.loads(Path(self._settings.calibration_file).read_text())
            self._reference_mm = int(data["reference_mm"])
        except (FileNotFoundError, KeyError, ValueError):
            self._reference_mm = None

    async def _persist_calibration(self, reference_mm: int) -> None:
        path = Path(self._settings.calibration_file)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"reference_mm": reference_mm}))

    # --- lifecycle ---

    async def start(self) -> None:
        await self._sensor.start()
        if self._gyro:
            await self._gyro.start()
        await self.load_calibration()
        self._read_count = 0
        self._task = asyncio.create_task(self._sampling_loop(), name="sensor_sampling")
        if self._gyro:
            self._gyro_task = asyncio.create_task(self._gyro_loop(), name="gyro_sampling")
        log.info("Sampling loop spuštěn")

    async def stop(self) -> None:
        for task in (self._task, self._gyro_task):
            if task:
                task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        await self._sensor.stop()
        if self._gyro:
            await self._gyro.stop()

    # --- sampling loop ---

    async def _sampling_loop(self) -> None:
        interval = 1.0 / self._settings.sample_rate_hz
        loop = asyncio.get_running_loop()
        while True:
            t0 = loop.time()
            try:
                dist = await self._sensor.read_distance_mm()
                ok = self._sensor.is_ok
            except Exception as e:
                log.error("Chyba čtení senzoru: %s", e, exc_info=True)
                dist = self._latest.distance_mm if self._latest else 0
                ok = False

            self._read_count += 1
            gyro = self._gyro_snapshot  # atomické přečtení celého snapshotu
            if self._read_count % 10 == 0:
                log.info("Laser: %d mm | gyro ok: %s | čtení #%d | subscribers: %d",
                         dist, gyro.ok, self._read_count, len(self._subscribers))

            ref = self._reference_mm
            depth = max(0, ref - dist) if ref is not None else 0

            reading = SensorReading(
                ts=time.time(),
                distance_mm=dist,
                depth_mm=depth,
                reference_mm=ref,
                calibrated=ref is not None,
                sensor_ok=ok,
                pitch_deg=gyro.pitch_deg,
                roll_deg=gyro.roll_deg,
                accel_mag=gyro.accel_mag,
                gyro_ok=gyro.ok,
            )
            self._latest = reading
            await self._broadcast(reading)

            elapsed = loop.time() - t0
            await asyncio.sleep(max(0.0, interval - elapsed))

    async def _gyro_loop(self) -> None:
        """Gyro čte na 5 Hz — nezávislé na laserové smyčce."""
        while True:
            try:
                gr = await self._gyro.read()
                self._gyro_snapshot = _GyroSnapshot(
                    pitch_deg=gr.pitch_deg,
                    roll_deg=gr.roll_deg,
                    accel_mag=round(math.sqrt(gr.accel_x**2 + gr.accel_y**2 + gr.accel_z**2), 2),
                    ok=self._gyro.is_ok,
                )
            except Exception as e:
                self._gyro_snapshot = _GyroSnapshot(
                    pitch_deg=self._gyro_snapshot.pitch_deg,
                    roll_deg=self._gyro_snapshot.roll_deg,
                    accel_mag=self._gyro_snapshot.accel_mag,
                    ok=False,
                )
                log.warning("Chyba čtení gyra: %s", e)
            await asyncio.sleep(0.2)  # 5 Hz

    async def _broadcast(self, reading: SensorReading) -> None:
        for q in list(self._subscribers):
            try:
                q.put_nowait(reading)
            except asyncio.QueueFull:
                try:
                    q.get_nowait()  # zahoď staré čtení
                except asyncio.QueueEmpty:
                    pass
                q.put_nowait(reading)

    @property
    def latest(self) -> SensorReading | None:
        return self._latest
