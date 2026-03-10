import asyncio
import logging
import math
import random
import time
from dataclasses import dataclass
from typing import Protocol, runtime_checkable

from config.settings import Settings

log = logging.getLogger(__name__)


@dataclass
class GyroReading:
    accel_x: float  # m/s²
    accel_y: float
    accel_z: float
    gyro_x: float   # °/s
    gyro_y: float
    gyro_z: float
    temperature: float  # °C
    pitch_deg: float    # náklon dopředu/dozadu
    roll_deg: float     # náklon doleva/doprava

    def to_dict(self) -> dict:
        return {
            "accel": {"x": self.accel_x, "y": self.accel_y, "z": self.accel_z},
            "gyro":  {"x": self.gyro_x,  "y": self.gyro_y,  "z": self.gyro_z},
            "temperature": self.temperature,
            "pitch_deg": self.pitch_deg,
            "roll_deg":  self.roll_deg,
        }


@runtime_checkable
class GyroSensorProtocol(Protocol):
    async def start(self) -> None: ...
    async def read(self) -> GyroReading: ...
    async def stop(self) -> None: ...

    @property
    def is_ok(self) -> bool: ...


class RealGyroSensor:
    """MPU6050 driver přes smbus2 — funguje i s klonovými čipy."""

    # Registry MPU6050
    _PWR_MGMT_1  = 0x6B
    _ACCEL_XOUT_H = 0x3B  # 14 bajtů: accel XYZ, temp, gyro XYZ

    _ACCEL_SCALE = 16384.0  # LSB/g při ±2g → vydělíme a násobíme 9.81
    _GYRO_SCALE  = 131.0    # LSB/°/s při ±250°/s

    def __init__(self, bus: int, address: int) -> None:
        self._bus_num = bus
        self._address = address
        self._bus = None
        self._ok = False
        self._consecutive_errors: int = 0
        self._reinit_count: int = 0

    async def start(self) -> None:
        await asyncio.to_thread(self._init_blocking)

    def _init_blocking(self) -> None:
        try:
            import smbus2
            self._bus = smbus2.SMBus(self._bus_num)
            # Probuď čip (vymaž sleep bit)
            self._bus.write_byte_data(self._address, self._PWR_MGMT_1, 0x00)
            time.sleep(0.1)
            self._ok = True
            log.info("MPU6050 inicializován přes smbus2 (adresa 0x%02x)", self._address)
        except Exception as e:
            self._ok = False
            log.warning("MPU6050 nenalezen, pokračuji bez gyra: %s", e)

    async def read(self) -> GyroReading:
        return await asyncio.to_thread(self._read_blocking)

    def _read_blocking(self) -> GyroReading:
        try:
            if self._bus is None:
                raise RuntimeError("MPU6050 není inicializován")

            raw = self._bus.read_i2c_block_data(self._address, self._ACCEL_XOUT_H, 14)

            def s16(hi, lo):
                v = (hi << 8) | lo
                return v - 65536 if v > 32767 else v

            ax = s16(raw[0],  raw[1])  / self._ACCEL_SCALE * 9.81
            ay = s16(raw[2],  raw[3])  / self._ACCEL_SCALE * 9.81
            az = s16(raw[4],  raw[5])  / self._ACCEL_SCALE * 9.81
            temp = s16(raw[6], raw[7]) / 340.0 + 36.53
            gx = s16(raw[8],  raw[9])  / self._GYRO_SCALE
            gy = s16(raw[10], raw[11]) / self._GYRO_SCALE
            gz = s16(raw[12], raw[13]) / self._GYRO_SCALE

            pitch = math.degrees(math.atan2(ax, math.sqrt(ay ** 2 + az ** 2)))
            roll  = math.degrees(math.atan2(ay, math.sqrt(ax ** 2 + az ** 2)))

            self._consecutive_errors = 0
            return GyroReading(
                accel_x=round(ax, 3),
                accel_y=round(ay, 3),
                accel_z=round(az, 3),
                gyro_x=round(gx, 2),
                gyro_y=round(gy, 2),
                gyro_z=round(gz, 2),
                temperature=round(temp, 1),
                pitch_deg=round(pitch, 1),
                roll_deg=round(roll, 1),
            )
        except Exception as e:
            self._consecutive_errors += 1
            if self._consecutive_errors >= 3:
                log.warning("Reinicializuji gyro (chyba #%d: %s)", self._consecutive_errors, e)
                self._reinit()
            raise

    def _reinit(self) -> None:
        self._reinit_count += 1
        self._consecutive_errors = 0  # reset vždy — i při selhání, aby se nespamovalo
        try:
            if self._bus:
                self._bus.close()
        except Exception:
            pass
        self._bus = None
        self._ok = False
        # Exponential backoff: 0.5s, 1s, 2s, max 4s
        delay = min(0.5 * (2 ** (self._reinit_count - 1)), 4.0)
        time.sleep(delay)
        self._init_blocking()
        if self._ok:
            self._reinit_count = 0
            log.info("Gyro obnoveno")

    async def stop(self) -> None:
        if self._bus:
            try:
                self._bus.close()
            except Exception:
                pass
        self._ok = False

    @property
    def is_ok(self) -> bool:
        return self._ok


class MockGyroSensor:
    """Simulovaný gyroskop pro vývoj na Macu (MOCK_SENSOR=1)."""

    def __init__(self) -> None:
        self._ok = True
        self._t0 = time.monotonic()

    async def start(self) -> None:
        await asyncio.sleep(0.02)

    async def read(self) -> GyroReading:
        t = time.monotonic() - self._t0
        pitch = 5 * math.sin(2 * math.pi * t / 30)
        roll  = 3 * math.cos(2 * math.pi * t / 45)
        return GyroReading(
            accel_x=round(random.gauss(0, 0.05), 3),
            accel_y=round(random.gauss(0, 0.05), 3),
            accel_z=round(9.81 + random.gauss(0, 0.05), 3),
            gyro_x=round(random.gauss(0, 0.1), 2),
            gyro_y=round(random.gauss(0, 0.1), 2),
            gyro_z=round(random.gauss(0, 0.1), 2),
            temperature=round(25.0 + random.gauss(0, 0.2), 1),
            pitch_deg=round(pitch, 1),
            roll_deg=round(roll, 1),
        )

    async def stop(self) -> None:
        self._ok = False

    @property
    def is_ok(self) -> bool:
        return self._ok


def create_gyro_sensor(s: Settings) -> GyroSensorProtocol:
    if s.mock_sensor:
        return MockGyroSensor()
    return RealGyroSensor(s.i2c_bus, s.gyro_address)
