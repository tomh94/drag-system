from pathlib import Path
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    i2c_bus: int = 1
    i2c_address: int = 0x29
    gyro_address: int = 0x68
    sample_rate_hz: float = 10.0
    server_port: int = 8080
    mock_sensor: bool = False
    calibration_file: Path = Path("config/calibration.json")
    trig_pin: int = 23
    echo_pin: int = 24

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")


settings = Settings()
