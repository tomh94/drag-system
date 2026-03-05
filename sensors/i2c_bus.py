import logging
import threading

log = logging.getLogger(__name__)

_i2c = None
_lock = threading.Lock()


def get_i2c():
    """Sdílená I2C sběrnice — vytvoří se jednou, pak se recykluje."""
    global _i2c
    if _i2c is not None:
        return _i2c
    with _lock:
        if _i2c is None:
            import busio
            import board
            _i2c = busio.I2C(board.SCL, board.SDA)
            log.info("I2C sběrnice inicializována")
    return _i2c
